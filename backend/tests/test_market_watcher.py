from __future__ import annotations

import json
import math
from pathlib import Path

import httpx
from sqlalchemy import select

from app.db.models import ProductSKU, RivalProductSnapshot, RivalStore, Workspace
from app.services.market_watcher import (
    fetch_shopify_products,
    match_variants_to_skus,
    normalize_sku_code,
    normalize_store_url,
    parse_shopify_products,
    sync_workspace_rivals,
)

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"


def test_normalize_store_url_preserves_loopback_http_and_defaults_https() -> None:
    assert normalize_store_url("http://127.0.0.1:4123/") == "http://127.0.0.1:4123"
    assert normalize_store_url("127.0.0.1:8080") == "http://127.0.0.1:8080"
    assert normalize_store_url("localhost:3999/products.json") == "http://localhost:3999"
    assert normalize_store_url("http://[::1]:5000/") == "http://[::1]:5000"
    assert normalize_store_url("titanfuellabs.example.com/") == "https://titanfuellabs.example.com"
    assert normalize_store_url("https://peakform.example.com/products.json") == "https://peakform.example.com"


def test_parse_shopify_products_lexical_trap_compare_at_and_bad_variants() -> None:
    fixture = json.loads((FIXTURES_DIR / "shopify_valid.json").read_text(encoding="utf-8"))
    products = list(fixture["products"])
    products.append(
        {
            "id": 9104,
            "title": "Edge Variants",
            "handle": "edge-variants",
            "variants": [
                {"id": 910401, "title": "Bad", "price": "N/A", "sku": "BAD-1", "available": True},
                {"id": 910402, "title": "Neg", "price": "-5.00", "sku": "BAD-2", "available": True},
                {
                    "id": 910403,
                    "title": "Zero Compare",
                    "price": "40.00",
                    "compare_at_price": "0.00",
                    "sku": "GOOD-ZERO-CMP",
                    "available": True,
                },
                {
                    "id": 910404,
                    "title": "Lower Compare",
                    "price": "40.00",
                    "compare_at_price": "30.00",
                    "sku": "GOOD-LOW-CMP",
                    "available": False,
                },
            ],
        }
    )

    parsed = parse_shopify_products(products)
    by_sku = {normalize_sku_code(v.external_sku): v for v in parsed if v.external_sku}

    # "98.00" vs "135.00" lexical trap -> numeric 27.41% discount
    whey = by_sku["AV-WHEY-2LB"]
    assert whey.price == 98.0
    assert whey.compare_at_price == 135.0
    assert whey.discount_pct == 27.41

    # Zero or lower compare_at_price must yield 0.0 discount (never negative)
    assert by_sku["GOOD-ZERO-CMP"].compare_at_price is None
    assert by_sku["GOOD-ZERO-CMP"].discount_pct == 0.0
    assert by_sku["GOOD-LOW-CMP"].discount_pct == 0.0
    assert by_sku["GOOD-LOW-CMP"].available is False

    # Bad variants skipped without failing valid siblings
    assert "BAD-1" not in by_sku
    assert "BAD-2" not in by_sku

    # Stockout fixture without inventory_quantity relies on available == False
    oos_fixture = json.loads((FIXTURES_DIR / "shopify_stockout.json").read_text(encoding="utf-8"))
    oos_parsed = parse_shopify_products(oos_fixture["products"])
    assert len(oos_parsed) == 1
    assert oos_parsed[0].available is False


def test_fetch_shopify_products_paginates_under_250_and_stops_on_duplicate_or_empty() -> None:
    requested_pages: list[str] = []

    def handler_under_250(request: httpx.Request) -> httpx.Response:
        page = request.url.params.get("page", "1")
        requested_pages.append(page)
        if page == "1":
            return httpx.Response(
                200,
                json={
                    "products": [
                        {
                            "id": i,
                            "title": f"Filler {i}",
                            "handle": f"filler-{i}",
                            "variants": [{"id": i * 10, "title": "Default", "price": "20.00", "sku": f"FIL-{i}"}],
                        }
                        for i in range(1, 6)
                    ]
                },
            )
        if page == "2":
            return httpx.Response(
                200,
                json={
                    "products": [
                        {
                            "id": 999,
                            "title": "Page 2 Target",
                            "handle": "page-2-target",
                            "variants": [{"id": 9990, "title": "Default", "price": "41.00", "sku": ""}],
                        }
                    ]
                },
            )
        return httpx.Response(200, json={"products": []})

    res = fetch_shopify_products(
        "http://127.0.0.1:4555",
        transport=httpx.MockTransport(handler_under_250),
    )
    assert res.status == "ok"
    assert requested_pages == ["1", "2", "3"]
    assert len(res.variants) == 6
    assert res.variants[-1].product_title == "Page 2 Target"

    # Static server ignoring ?page= stops on page 2 via seen_keys deduplication (including variantless products)
    static_pages: list[str] = []

    def handler_static(request: httpx.Request) -> httpx.Response:
        static_pages.append(request.url.params.get("page", "1"))
        return httpx.Response(
            200,
            json={
                "products": [
                    {
                        "id": 101,
                        "title": "Static Product",
                        "handle": "static-product",
                        "variants": [{"id": 1011, "title": "Default", "price": "25.00", "sku": "STAT-1"}],
                    },
                    {"id": 102, "title": "Variantless", "handle": "variantless", "variants": []},
                ]
            },
        )

    static_res = fetch_shopify_products(
        "http://localhost:4556",
        transport=httpx.MockTransport(handler_static),
        max_pages=10,
    )
    assert static_res.status == "ok"
    assert static_pages == ["1", "2"]
    assert len(static_res.variants) == 1


def test_fetch_shopify_products_429_retries_and_errors() -> None:
    # 2x 429 with Retry-After: 0 followed by 200 succeeds on 3rd attempt
    attempts = {"count": 0, "page1": 0, "page2": 0}

    def handler_recover(request: httpx.Request) -> httpx.Response:
        attempts["count"] += 1
        page = request.url.params.get("page")
        if page == "1":
            attempts["page1"] += 1
            if attempts["page1"] <= 2:
                return httpx.Response(429, headers={"Retry-After": "0"}, text="Rate limited")
            return httpx.Response(
                200,
                json={
                    "products": [
                        {
                            "id": 1,
                            "title": "Recovered",
                            "handle": "recovered",
                            "variants": [{"id": 11, "title": "Default", "price": "33.00", "sku": "REC-1"}],
                        }
                    ]
                },
            )
        attempts["page2"] += 1
        return httpx.Response(200, json={"products": []})

    rec_res = fetch_shopify_products(
        "http://127.0.0.1:4557",
        transport=httpx.MockTransport(handler_recover),
    )
    assert rec_res.status == "ok"
    assert attempts["page1"] == 3
    assert attempts["page2"] == 1
    assert attempts["count"] == 4
    assert len(rec_res.variants) == 1

    # Permanent 429 exhausts 2 retries (3 total attempts)
    perm_attempts = {"count": 0}

    def handler_perm_429(request: httpx.Request) -> httpx.Response:
        perm_attempts["count"] += 1
        return httpx.Response(429, headers={"Retry-After": "0"}, text="Too Many Requests")

    perm_res = fetch_shopify_products(
        "http://127.0.0.1:4558",
        transport=httpx.MockTransport(handler_perm_429),
    )
    assert perm_res.status == "rate_limited"
    assert perm_attempts["count"] == 3

    # 403 WAF HTML and malformed JSON fail gracefully
    waf_res = fetch_shopify_products(
        "http://127.0.0.1:4559",
        transport=httpx.MockTransport(
            lambda _req: httpx.Response(403, text="<html>Just a moment</html>")
        ),
    )
    assert waf_res.status == "error"
    assert "403" in (waf_res.error or "")

    bad_json_res = fetch_shopify_products(
        "http://127.0.0.1:4560",
        transport=httpx.MockTransport(lambda _req: httpx.Response(200, text="{broken")),
    )
    assert bad_json_res.status == "error"

    def raise_timeout(_req: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out")

    timeout_res = fetch_shopify_products(
        "http://127.0.0.1:4561",
        transport=httpx.MockTransport(raise_timeout),
    )
    assert timeout_res.status == "error"
    assert "timed out" in (timeout_res.error or "").lower()


def test_matching_pass1_and_pass2_unit_disjointness_and_no_blank_collapse(db_session) -> None:
    ws = Workspace(slug="match-ws", name="Match WS", vertical="Supplements")
    db_session.add(ws)
    db_session.flush()

    skus = [
        ProductSKU(
            workspace_id=ws.id,
            sku="CRE-300",
            title="Creatine Monohydrate",
            variant_title="300g",
            price=35.0,
            cogs=10.0,
        ),
        ProductSKU(
            workspace_id=ws.id,
            sku="BLK-A",
            title="Blank Alpha Protein",
            variant_title="5lb",
            price=60.0,
            cogs=25.0,
        ),
        ProductSKU(
            workspace_id=ws.id,
            sku="BLK-B",
            title="Blank Beta Collagen",
            variant_title="Default",
            price=45.0,
            cogs=15.0,
        ),
    ]
    db_session.add_all(skus)
    db_session.flush()

    parsed = parse_shopify_products(
        [
            {
                "id": 1,
                "title": "Creatine Monohydrate",
                "handle": "creatine-monohydrate",
                "variants": [
                    {"id": 101, "title": "300g", "price": "31.00", "sku": "  cre-300 "},
                ],
            },
            {
                "id": 2,
                "title": "Blank Alpha Protein",
                "handle": "blank-alpha-protein",
                "variants": [
                    {"id": 201, "title": "1lb", "price": "24.00", "sku": ""},
                    {"id": 202, "title": "5lb", "price": "58.00", "sku": ""},
                ],
            },
            {
                "id": 3,
                "title": "Blank Beta Collagen",
                "handle": "blank-beta-collagen",
                "variants": [
                    {"id": 301, "title": "Default Title", "price": "42.00", "sku": None},
                ],
            },
        ]
    )

    matched = match_variants_to_skus(parsed, skus)
    assert matched[skus[0].id].price == 31.0
    # Must match 5lb (not 1lb!) even though product_title == sku.title
    assert matched[skus[1].id].price == 58.0
    assert matched[skus[2].id].price == 42.0


def test_sync_workspace_rivals_preserves_snapshots_on_error_and_updates_beliefs(db_session) -> None:
    ws = Workspace(slug="sync-ws", name="Sync WS", vertical="Supplements")
    db_session.add(ws)
    db_session.flush()

    sku = ProductSKU(
        workspace_id=ws.id,
        sku="AV-CREATINE-300",
        title="Creatine Monohydrate",
        variant_title="300g Unflavored",
        price=35.0,
        cogs=11.0,
    )
    rival = RivalStore(
        workspace_id=ws.id,
        name="TitanFuel",
        store_url="http://127.0.0.1:4999",
        profile_type="steady_premium",
        belief_weights_json={
            "aggressive_undercutter": 0.0,
            "tit_for_tat": 0.1,
            "steady_premium": 0.9,
        },
    )
    db_session.add_all([sku, rival])
    db_session.flush()

    # Initial healthy sync at $35.00
    def handler_step1(req: httpx.Request) -> httpx.Response:
        if req.url.params.get("page") != "1":
            return httpx.Response(200, json={"products": []})
        return httpx.Response(
            200,
            json={
                "products": [
                    {
                        "id": 10,
                        "title": "Creatine Monohydrate",
                        "handle": "creatine-monohydrate",
                        "variants": [
                            {"id": 101, "title": "300g Unflavored", "price": "35.00", "sku": "AV-CREATINE-300", "available": True}
                        ],
                    }
                ]
            },
        )

    diags1 = sync_workspace_rivals(
        db_session,
        ws,
        transport=httpx.MockTransport(handler_step1),
    )
    db_session.commit()
    assert diags1[0].status == "ok"
    assert diags1[0].snapshots_matched == 1
    prior_agg_weight = rival.belief_weights_json["aggressive_undercutter"]

    # Step 2: -20% flash promo ($28.00 vs compare_at $35.00) -> Bayesian update lifts aggressive_undercutter even from 0.0 prior
    def handler_step2(req: httpx.Request) -> httpx.Response:
        if req.url.params.get("page") != "1":
            return httpx.Response(200, json={"products": []})
        return httpx.Response(
            200,
            json={
                "products": [
                    {
                        "id": 10,
                        "title": "Creatine Monohydrate",
                        "handle": "creatine-monohydrate",
                        "variants": [
                            {
                                "id": 101,
                                "title": "300g Unflavored",
                                "price": "28.00",
                                "compare_at_price": "35.00",
                                "sku": "AV-CREATINE-300",
                                "available": True,
                            }
                        ],
                    }
                ]
            },
        )

    diags2 = sync_workspace_rivals(
        db_session,
        ws,
        transport=httpx.MockTransport(handler_step2),
    )
    db_session.commit()
    db_session.expire_all()
    refreshed_rival = db_session.get(RivalStore, rival.id)
    assert refreshed_rival is not None
    assert diags2[0].promos_detected == 1
    assert refreshed_rival.belief_weights_json["aggressive_undercutter"] > prior_agg_weight
    assert math.isclose(sum(refreshed_rival.belief_weights_json.values()), 1.0, abs_tol=1e-6)

    # Step 3: 403 error preserves existing snapshots and reports fallback status
    snaps_before = list(
        db_session.scalars(
            select(RivalProductSnapshot).where(RivalProductSnapshot.rival_store_id == rival.id)
        ).all()
    )
    diags3 = sync_workspace_rivals(
        db_session,
        ws,
        transport=httpx.MockTransport(lambda _req: httpx.Response(403, text="WAF")),
    )
    db_session.commit()
    snaps_after = list(
        db_session.scalars(
            select(RivalProductSnapshot).where(RivalProductSnapshot.rival_store_id == rival.id)
        ).all()
    )
    assert diags3[0].status == "fallback"
    assert len(snaps_after) == len(snaps_before) == 2

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.db.models import ProductSKU
from app.engine.profit_guard import (
    compute_cent_min_price,
    compute_gross_margin,
    compute_min_price,
)
from app.engine.strategist import simulate_sku_equilibrium
from app.engine.types import (
    AGGRESSIVE_UNDERCUTTER,
    STEADY_PREMIUM,
    TIT_FOR_TAT,
    RivalSimInput,
    SkuSimInput,
)
from app.main import create_app
from app.services.market_watcher import (
    ParsedVariant,
    fetch_shopify_products,
    match_variants_to_skus,
    normalize_store_url,
)


def test_gap01_compute_cent_min_price_and_boundary_cases() -> None:
    # 10.0 / 0.65 = 15.384615... -> 15.38 fails 35% margin; cent-ceiling gives 15.39
    c1 = compute_cent_min_price(cogs=10.0, min_margin_floor=0.35)
    assert c1 == 15.39
    assert compute_gross_margin(c1, 10.0) >= 0.35 - 1e-12
    assert compute_gross_margin(15.38, 10.0) < 0.35

    # Exact integer boundary (25.0 / (1 - 0.80) = 125.0) must not falsely bump to 125.01
    c2 = compute_cent_min_price(cogs=25.0, min_margin_floor=0.80)
    assert c2 == 125.0
    assert compute_gross_margin(c2, 25.0) >= 0.80 - 1e-12

    # Bundle incremental cost included: (10 + 10) / 0.65 = 30.7692... -> 30.77
    c3 = compute_cent_min_price(cogs=10.0, min_margin_floor=0.35, incremental_cost=10.0)
    assert c3 == 30.77
    assert compute_gross_margin(c3, 10.0, 10.0) >= 0.35 - 1e-12

    # Sub-dollar precision edge (GAP-07): 0.065000000001 / 0.65 -> 0.11
    c4 = compute_cent_min_price(cogs=0.065000000001, min_margin_floor=0.35)
    assert c4 == 0.11
    assert compute_gross_margin(c4, 0.065000000001) >= 0.35 - 1e-12

    # Zero COGS -> 0.0
    assert compute_cent_min_price(cogs=0.0, min_margin_floor=0.35) == 0.0


def test_gap01_approve_and_stale_reset_enforce_cent_ceiling_and_bundle_cost(
    client: TestClient,
) -> None:
    ws = client.post(
        "/api/workspaces",
        json={
            "name": "Gap01 Guard Brand",
            "vertical": "Supplements",
            "skus": [
                {
                    "sku": "G1-CENT",
                    "title": "Cent Ceiling SKU",
                    "price": 15.385,
                    "cogs": 10.0,
                    "min_margin_floor": 0.35,
                    "bundle_name": "Bonus Scoop",
                    "bundle_cost": 10.0,
                    "bundle_perceived_value": 15.0,
                }
            ],
            "rivals": [],
        },
    ).json()
    ws_id = ws["workspace"]["id"]
    sku = ws["skus"][0]
    sku_id = sku["id"]

    # Derived min_safe_price uses cent-ceiling (15.39, not 15.38)
    assert sku["min_safe_price"] == 15.39

    # List summary parity: price=15.385 < 15.39 -> underpriced in both summary & detail
    summaries = client.get("/api/workspaces").json()
    summary = next(w for w in summaries if w["id"] == ws_id)
    assert summary["kpis"] == ws["kpis"]
    assert summary["kpis"]["underpriced_skus_count"] == ws["kpis"]["underpriced_skus_count"]

    # Reject $15.38 (actual GM 34.98% < 35%), accept $15.39 for hold_price
    bad_hold = client.post(
        f"/api/skus/{sku_id}/approve",
        json={
            "status": "approved",
            "approved_price": 15.38,
            "approved_strategy": "hold_price",
        },
    )
    assert bad_hold.status_code == 422

    ok_hold = client.post(
        f"/api/skus/{sku_id}/approve",
        json={
            "status": "approved",
            "approved_price": 15.39,
            "approved_strategy": "hold_price",
        },
    )
    assert ok_hold.status_code == 200

    # Reject hold_plus_bundle below (10 + 10) / 0.65 = 30.77
    bad_bundle = client.post(
        f"/api/skus/{sku_id}/approve",
        json={
            "status": "approved",
            "approved_price": 18.00,
            "approved_strategy": "hold_plus_bundle",
        },
    )
    assert bad_bundle.status_code == 422

    bad_bundle_edge = client.post(
        f"/api/skus/{sku_id}/approve",
        json={
            "status": "approved",
            "approved_price": 30.76,
            "approved_strategy": "hold_plus_bundle",
        },
    )
    assert bad_bundle_edge.status_code == 422

    # Approve hold_plus_bundle at 32.00 (>= 30.77)
    ok_bundle = client.post(
        f"/api/skus/{sku_id}/approve",
        json={
            "status": "approved",
            "approved_price": 32.00,
            "approved_strategy": "hold_plus_bundle",
        },
    )
    assert ok_bundle.status_code == 200

    # Raising bundle_cost via PATCH to 50.0 (true floor = (10+50)/0.65 = 92.31) resets stale approval
    patched = client.patch(f"/api/skus/{sku_id}", json={"bundle_cost": 50.0})
    assert patched.status_code == 200
    patched_body = patched.json()
    assert patched_body["approval_status"] == "pending"
    assert patched_body["approved_price"] is None
    assert patched_body["approved_strategy"] is None

    # Lower bundle_cost back to 2.0, approve hold_plus_bundle at 32.00, then raise bundle_cost via import
    assert client.patch(f"/api/skus/{sku_id}", json={"bundle_cost": 2.0}).status_code == 200
    assert (
        client.post(
            f"/api/skus/{sku_id}/approve",
            json={
                "status": "approved",
                "approved_price": 32.00,
                "approved_strategy": "hold_plus_bundle",
            },
        ).status_code
        == 200
    )

    imp = client.post(
        f"/api/workspaces/{ws_id}/skus/import",
        json={
            "format": "json",
            "items": [
                {
                    "sku": "G1-CENT",
                    "title": "Cent Ceiling SKU",
                    "price": 35.0,
                    "cogs": 10.0,
                    "min_margin_floor": 0.35,
                    "bundle_name": "Bonus Scoop",
                    "bundle_cost": 50.0,
                    "bundle_perceived_value": 15.0,
                }
            ],
        },
    )
    assert imp.status_code == 200
    imp_sku = imp.json()["workspace"]["skus"][0]
    assert imp_sku["approval_status"] == "pending"
    assert imp_sku["approved_price"] is None
    assert imp_sku["approved_strategy"] is None


def test_gap05_numeric_workspace_name_and_explicit_numeric_slug_consistency(
    client: TestClient,
) -> None:
    # Auto-generated slug for name="1" must not shadow ID 1 (apex-vitality-supplements)
    res_auto = client.post(
        "/api/workspaces",
        json={"name": "1", "vertical": "Supplements", "skus": [], "rivals": []},
    )
    assert res_auto.status_code == 201
    ws_auto = res_auto.json()["workspace"]
    assert ws_auto["slug"] == "ws-1"

    ws_id1 = client.get("/api/workspaces/1")
    assert ws_id1.status_code == 200
    assert ws_id1.json()["workspace"]["slug"] == "apex-vitality-supplements"

    ws_ws1 = client.get("/api/workspaces/ws-1")
    prev_ws1 = client.get("/api/preview/ws-1")
    assert ws_ws1.status_code == 200
    assert prev_ws1.status_code == 200
    assert ws_ws1.json()["workspace"]["id"] == ws_auto["id"]
    assert prev_ws1.json()["workspace"]["id"] == ws_auto["id"]

    # Explicit numeric slug="2" must resolve identically in both /workspaces/{slug} and /preview/{slug}
    res_explicit = client.post(
        "/api/workspaces",
        json={
            "name": "Numeric Explicit Slug",
            "slug": "2",
            "vertical": "Coffee",
            "skus": [],
            "rivals": [],
        },
    )
    assert res_explicit.status_code == 201
    ws_explicit = res_explicit.json()["workspace"]
    assert ws_explicit["slug"] == "2"

    by_ws = client.get("/api/workspaces/2")
    by_prev = client.get("/api/preview/2")
    assert by_ws.status_code == 200
    assert by_prev.status_code == 200
    assert by_ws.json()["workspace"]["id"] == ws_explicit["id"]
    assert by_prev.json()["workspace"]["id"] == ws_explicit["id"]
    assert by_ws.json()["workspace"]["slug"] == "2"


def test_gap06_utf8_bom_json_upload_and_boolean_coercion_rejection(
    client: TestClient,
) -> None:
    ws = client.post(
        "/api/workspaces",
        json={
            "name": "Gap06 BOM & Bool Brand",
            "vertical": "Skincare",
            "skus": [
                {
                    "sku": "G6-BASE",
                    "title": "Base Serum",
                    "price": 50.0,
                    "cogs": 15.0,
                    "min_margin_floor": 0.35,
                }
            ],
            "rivals": [],
        },
    ).json()
    ws_id = ws["workspace"]["id"]
    sku_id = ws["skus"][0]["id"]

    # UTF-8 BOM JSON uploaded with .txt extension must be detected as JSON and succeed
    bom_payload = '\ufeff[{"sku":"BOM-1","title":"BOM Serum","price":44.0,"cogs":14.0,"min_margin_floor":0.35}]'
    upload_res = client.post(
        f"/api/workspaces/{ws_id}/skus/import",
        files={"file": ("catalog.txt", bom_payload.encode("utf-8"), "text/plain")},
    )
    assert upload_res.status_code == 200
    assert upload_res.json()["imported_count"] == 1
    assert any(s["sku"] == "BOM-1" for s in upload_res.json()["workspace"]["skus"])

    # Boolean coercion must be rejected with 422 across create, import, patch, and approve
    bool_import = client.post(
        f"/api/workspaces/{ws_id}/skus/import",
        json={
            "format": "json",
            "items": [
                {
                    "sku": "BOOL-1",
                    "title": "Bool Item",
                    "price": True,
                    "cogs": False,
                }
            ],
        },
    )
    assert bool_import.status_code == 422

    bool_create = client.post(
        "/api/workspaces",
        json={
            "name": "Bool Create Brand",
            "vertical": "Coffee",
            "skus": [
                {
                    "sku": "BOOL-2",
                    "title": "Bool Create",
                    "price": 25.0,
                    "cogs": True,
                }
            ],
            "rivals": [],
        },
    )
    assert bool_create.status_code == 422

    assert client.patch(f"/api/skus/{sku_id}", json={"cogs": False}).status_code == 422
    assert client.patch(f"/api/skus/{sku_id}", json={"bundle_cost": True}).status_code == 422
    assert (
        client.post(
            f"/api/skus/{sku_id}/approve",
            json={"status": "approved", "approved_price": True},
        ).status_code
        == 422
    )


def test_gap07_subdollar_cent_ceil_margin_floor_precision() -> None:
    sku_in = SkuSimInput(
        sku="SMALL-1",
        title="Small Subdollar Item",
        price=0.10,
        cogs=0.065000000001,
        min_margin_floor=0.35,
        monthly_baseline_units=500,
        bundle_cost=0.0,
        bundle_perceived_value=0.0,
    )
    rivals = [
        RivalSimInput(
            rival_id=1,
            name="Cheap Rival",
            current_price=0.08,
            profile_type=AGGRESSIVE_UNDERCUTTER,
        )
    ]
    res = simulate_sku_equilibrium(sku_in, rivals, rounds=50, what_if_discount_pct=-20.0)
    assert res.min_safe_price >= 0.11
    assert res.recommended_price >= 0.11
    assert compute_gross_margin(res.recommended_price, sku_in.cogs) >= 0.35 - 1e-12
    for pt in res.trajectories["rounds"]:
        for strat in (
            "blind_match_discount",
            "hold_price",
            "hold_plus_bundle",
            "stockout_price_uplift",
        ):
            p = pt[strat]["client_price"]
            assert compute_gross_margin(p, sku_in.cogs) >= 0.35 - 1e-12


def test_gap08_extreme_engine_boundaries_all_oos_and_high_floor() -> None:
    sku_in = SkuSimInput(
        sku="EXTREME-99",
        title="Extreme 99% Floor & High Bundle Cost",
        price=25.0,
        cogs=1.0,
        min_margin_floor=0.99,
        monthly_baseline_units=100,
        bundle_name="Expensive Gift",
        bundle_cost=50.0,  # > price
        bundle_perceived_value=60.0,
    )
    all_oos_rivals = [
        RivalSimInput(
            rival_id=1,
            name="Rival OOS 1",
            current_price=20.0,
            profile_type=AGGRESSIVE_UNDERCUTTER,
            available=False,
        ),
        RivalSimInput(
            rival_id=2,
            name="Rival OOS 2",
            current_price=30.0,
            profile_type=STEADY_PREMIUM,
            available=False,
        ),
    ]
    for what_if in (-60.0, 0.0, 60.0):
        res = simulate_sku_equilibrium(
            sku_in, all_oos_rivals, rounds=50, what_if_discount_pct=what_if
        )
        assert 0.0 <= res.price_war_risk_score <= 100.0
        assert res.min_safe_price == compute_cent_min_price(1.0, 0.99, 0.0)
        inc = 50.0 if res.equilibrium_strategy == "hold_plus_bundle" else 0.0
        assert (
            compute_gross_margin(res.recommended_price, sku_in.cogs, inc)
            >= sku_in.min_margin_floor - 1e-12
        )
        for strat, payoff in res.payoff_matrix["all_strategies"].items():
            s_inc = 50.0 if strat == "hold_plus_bundle" else 0.0
            assert (
                compute_gross_margin(payoff["recommended_price"], sku_in.cogs, s_inc)
                >= sku_in.min_margin_floor - 1e-12
            )


def test_gap08_market_watcher_null_id_pagination_and_malformed_urls() -> None:
    for bad_url in ("", "   ", "http://", "https://", "://invalid"):
        with pytest.raises(ValueError):
            normalize_store_url(bad_url)
        res = fetch_shopify_products(bad_url)
        assert res.status == "error"
        assert res.variants == []

    calls = 0

    def _handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(
            200,
            json={
                "products": [
                    {
                        "id": None,
                        "title": "Null ID Product",
                        "handle": "null-id-product",
                        "variants": [
                            {
                                "id": None,
                                "sku": "NID-1",
                                "price": "19.99",
                                "available": True,
                            }
                        ],
                    }
                ]
            },
        )

    transport = httpx.MockTransport(_handler)
    feed = fetch_shopify_products(
        "https://null-id-shop.example.com",
        transport=transport,
        max_pages=10,
    )
    assert feed.status == "ok"
    assert calls <= 10
    assert len(feed.variants) >= 1
    assert feed.variants[0].external_sku == "NID-1"


def test_gap08_sqlite_wal_multithreaded_concurrency(tmp_path: Path) -> None:
    db_path = tmp_path / "wal_concurrency.db"
    app = create_app(database_url=f"sqlite:///{db_path.as_posix()}")

    with TestClient(app) as client:
        ws = client.post(
            "/api/workspaces",
            json={
                "name": "WAL Concurrency Brand",
                "vertical": "Supplements",
                "skus": [
                    {
                        "sku": "WAL-1",
                        "title": "WAL Creatine",
                        "price": 45.0,
                        "cogs": 15.0,
                        "min_margin_floor": 0.35,
                    }
                ],
                "rivals": [],
            },
        ).json()
        ws_id = ws["workspace"]["id"]
        sku_id = ws["skus"][0]["id"]

        def _worker(idx: int) -> list[int]:
            statuses: list[int] = []
            # Each thread exercises what-if, PATCH calibration, and GET workspace detail
            r1 = client.post(
                f"/api/skus/{sku_id}/what-if",
                json={"what_if_discount_pct": -float((idx % 4 + 1) * 5)},
            )
            statuses.append(r1.status_code)

            r2 = client.patch(
                f"/api/skus/{sku_id}",
                json={"cogs": 14.0 + (idx % 3) * 0.5},
            )
            statuses.append(r2.status_code)

            r3 = client.get(f"/api/workspaces/{ws_id}")
            statuses.append(r3.status_code)
            return statuses

        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(_worker, range(16)))

        flat_statuses = [code for batch in results for code in batch]
        assert len(flat_statuses) == 48
        assert all(code == 200 for code in flat_statuses), f"Unexpected statuses: {flat_statuses}"


def test_gap09_malformed_rival_urls_never_crash_500(client: TestClient) -> None:
    bad_urls = (
        "javascript:alert(1)",
        "shop.com:badport",
        "mailto:test@example.com",
        "data:text/html,<script>alert(1)</script>",
        "https://shop.com:99999",
        "http://shop.com:0",
        "127.0.0.1:badport",
    )
    for bad_url in bad_urls:
        with pytest.raises(ValueError):
            normalize_store_url(bad_url)
        res = fetch_shopify_products(bad_url)
        assert res.status == "error"
        assert res.variants == []
        assert res.error

    # Valid host:port URLs must remain accepted
    assert normalize_store_url("127.0.0.1:8080") == "http://127.0.0.1:8080"
    assert normalize_store_url("localhost:9000/products.json") == "http://localhost:9000"
    assert normalize_store_url("shop.example.com:443") == "https://shop.example.com:443"

    # Defensive catch if httpx.InvalidURL is raised inside transport/redirects
    def _raise_invalid_url(request: httpx.Request) -> httpx.Response:
        raise httpx.InvalidURL("Injected InvalidURL")

    invalid_transport = httpx.MockTransport(_raise_invalid_url)
    transport_res = fetch_shopify_products(
        "https://redirect-target.example.com",
        transport=invalid_transport,
    )
    assert transport_res.status == "error"
    assert transport_res.variants == []
    assert transport_res.error is not None
    assert "Invalid store URL" in transport_res.error

    # API POST /api/workspaces and POST /rivals/sync must return 201/200 with error diagnostic (never 500)
    create_res = client.post(
        "/api/workspaces",
        json={
            "name": "Gap09 Malformed Rival Brand",
            "vertical": "Accessories",
            "skus": [
                {
                    "sku": "G9-SKU",
                    "title": "Test Item",
                    "price": 39.0,
                    "cogs": 12.0,
                    "min_margin_floor": 0.35,
                }
            ],
            "rivals": [
                {
                    "name": "XSS Rival",
                    "store_url": "javascript:alert(1)",
                    "profile_type": "tit_for_tat",
                },
                {
                    "name": "BadPort Rival",
                    "store_url": "shop.com:badport",
                    "profile_type": "steady_premium",
                },
            ],
        },
    )
    assert create_res.status_code == 201
    ws_body = create_res.json()
    ws_id = ws_body["workspace"]["id"]
    assert len(ws_body["rivals"]) == 2
    assert all(r["last_sync_status"] == "error" for r in ws_body["rivals"])

    sync_res = client.post(f"/api/workspaces/{ws_id}/rivals/sync", json={})
    assert sync_res.status_code == 200
    diags = sync_res.json()["sync_diagnostics"]
    assert len(diags) == 2
    assert all(d["status"] == "error" for d in diags)


def test_gap10_seeded_simulations_align_with_cent_min_price(client: TestClient) -> None:
    summaries = client.get("/api/workspaces").json()
    seeded_slugs = {
        "apex-vitality-supplements",
        "roastcraft-coffee-co",
        "luma-botanicals-skincare",
        "pawpure-pet-nutrition",
    }
    assert seeded_slugs.issubset({w["slug"] for w in summaries})

    total_seeded_skus = 0
    espresso_checked = False
    for slug in sorted(seeded_slugs):
        detail = client.get(f"/api/workspaces/{slug}").json()
        for sku in detail["skus"]:
            total_seeded_skus += 1
            expected_min = compute_cent_min_price(sku["cogs"], sku["min_margin_floor"])
            assert sku["min_safe_price"] == expected_min
            sim = sku["latest_simulation"]
            assert sim is not None
            assert sim["min_safe_price"] == expected_min
            assert sim["recommended_price"] >= expected_min - 1e-12
            if sku["cogs"] > 0:
                assert (
                    compute_gross_margin(sim["min_safe_price"], sku["cogs"])
                    >= sku["min_margin_floor"] - 1e-12
                )
            if sku["sku"] == "RC-ESPRESSO-2LB":
                espresso_checked = True
                assert expected_min == 26.62
                assert sim["min_safe_price"] == 26.62

    assert total_seeded_skus == 17
    assert espresso_checked


def test_gap12_boolean_rejection_and_market_watcher_pack_duration_dup_sku(
    client: TestClient,
) -> None:
    # 1. Schema boolean coercion rejection across WorkspaceCreate, WhatIfRequest, WorkspaceSimulateRequest, RivalSyncRequest
    assert (
        client.post(
            "/api/workspaces",
            json={
                "name": "Bool Share Brand",
                "vertical": "Coffee",
                "price_sensitive_share": True,
                "skus": [],
                "rivals": [],
            },
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/workspaces",
            json={
                "name": "Bool Volume Brand",
                "vertical": "Coffee",
                "monthly_market_volume": True,
                "skus": [],
                "rivals": [],
            },
        ).status_code
        == 422
    )

    ws = client.post(
        "/api/workspaces",
        json={
            "name": "Gap12 Bool Brand",
            "vertical": "Pet Care",
            "skus": [
                {
                    "sku": "G12-SKU",
                    "title": "Enzymatic Dental Sticks",
                    "variant_title": "30-Day Pack",
                    "price": 32.0,
                    "cogs": 10.0,
                    "min_margin_floor": 0.40,
                }
            ],
            "rivals": [],
        },
    ).json()
    ws_id = ws["workspace"]["id"]
    sku_id = ws["skus"][0]["id"]

    assert (
        client.post(
            f"/api/skus/{sku_id}/what-if",
            json={"what_if_discount_pct": True},
        ).status_code
        == 422
    )
    assert (
        client.post(
            f"/api/skus/{sku_id}/what-if",
            json={"rounds": True},
        ).status_code
        == 422
    )
    assert (
        client.post(
            f"/api/workspaces/{ws_id}/simulate",
            json={"what_if_discount_pct": True},
        ).status_code
        == 422
    )
    assert (
        client.post(
            f"/api/workspaces/{ws_id}/simulate",
            json={"rounds": False},
        ).status_code
        == 422
    )
    assert (
        client.post(
            f"/api/workspaces/{ws_id}/rivals/sync",
            json={"what_if_discount_pct": True},
        ).status_code
        == 422
    )

    # 2. _UNIT_TOKEN_RE pack-duration guard: 30-Day Pack must NOT match 90-Day Pack, but must match 30 Days
    sku_30 = ProductSKU(
        id=1,
        workspace_id=1,
        sku="DENTAL-30",
        title="Enzymatic Dental Sticks",
        variant_title="30-Day Pack",
        price=32.0,
        cogs=10.0,
        min_margin_floor=0.40,
    )
    var_90_day = ParsedVariant(
        external_product_id="p90",
        external_variant_id="v90",
        external_sku=None,
        product_title="Enzymatic Dental Sticks",
        variant_title="90-Day Pack",
        product_handle="enzymatic-dental-sticks",
        price=64.0,
        compare_at_price=None,
        discount_pct=0.0,
        available=True,
    )
    assert match_variants_to_skus([var_90_day], [sku_30]) == {}

    var_30_days = ParsedVariant(
        external_product_id="p30",
        external_variant_id="v30",
        external_sku=None,
        product_title="Enzymatic Dental Sticks",
        variant_title="30 Days",
        product_handle="enzymatic-dental-sticks",
        price=30.0,
        compare_at_price=None,
        discount_pct=0.0,
        available=True,
    )
    assert match_variants_to_skus([var_30_days], [sku_30]) == {1: var_30_days}

    # 3. Duplicate external_sku deterministic preference: available=True over False, lower price on tie
    sku_dup = ProductSKU(
        id=2,
        workspace_id=1,
        sku="DUP-1",
        title="Duplicate SKU Product",
        variant_title="Default",
        price=35.0,
        cogs=10.0,
        min_margin_floor=0.35,
    )
    v_avail_high = ParsedVariant(
        external_product_id="pd1",
        external_variant_id="301",
        external_sku="DUP-1",
        product_title="Duplicate SKU Product",
        variant_title="A",
        product_handle="dup",
        price=29.99,
        compare_at_price=None,
        discount_pct=0.0,
        available=True,
    )
    v_oos_low = ParsedVariant(
        external_product_id="pd1",
        external_variant_id="302",
        external_sku="DUP-1",
        product_title="Duplicate SKU Product",
        variant_title="B",
        product_handle="dup",
        price=19.99,
        compare_at_price=None,
        discount_pct=0.0,
        available=False,
    )
    v_avail_low = ParsedVariant(
        external_product_id="pd1",
        external_variant_id="303",
        external_sku="DUP-1",
        product_title="Duplicate SKU Product",
        variant_title="C",
        product_handle="dup",
        price=24.99,
        compare_at_price=None,
        discount_pct=0.0,
        available=True,
    )
    assert match_variants_to_skus([v_avail_high, v_oos_low], [sku_dup])[2] == v_avail_high
    assert match_variants_to_skus([v_oos_low, v_avail_high], [sku_dup])[2] == v_avail_high
    assert match_variants_to_skus([v_avail_high, v_avail_low], [sku_dup])[2] == v_avail_low

from __future__ import annotations

import csv
import io
import json
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import event

from app.db.models import (
    ProductSKU,
    RivalProductSnapshot,
    RivalStore,
    SimulationRun,
    Workspace,
)
from app.main import create_app

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"


def test_seeded_workspaces_ordered_and_preview_plus_cors(client: TestClient) -> None:
    health = client.get("/api/health")
    assert health.status_code == 200
    assert health.json() == {"status": "ok", "database": "ok"}

    res = client.get("/api/workspaces")
    assert res.status_code == 200
    workspaces = res.json()
    assert len(workspaces) == 4
    assert workspaces[0]["slug"] == "apex-vitality-supplements"
    assert [w["id"] for w in workspaces] == sorted(w["id"] for w in workspaces)

    detail_slug = client.get("/api/workspaces/apex-vitality-supplements")
    assert detail_slug.status_code == 200
    d1 = detail_slug.json()
    detail_id = client.get(f"/api/workspaces/{d1['workspace']['id']}")
    assert detail_id.status_code == 200
    assert detail_id.json()["workspace"]["slug"] == "apex-vitality-supplements"

    # Seeded Apex Vitality has 1 out-of-stock rival offer -> KPI active_stockout_alerts_count >= 1
    assert d1["kpis"]["active_stockout_alerts_count"] >= 1
    assert d1["kpis"]["total_skus_count"] == 5

    # Preview route
    prev = client.get("/api/preview/apex-vitality-supplements")
    assert prev.status_code == 200
    assert prev.json()["preview_mode"] is True
    assert client.get("/api/preview/missing-slug-999").status_code == 404

    # CORS preflight
    preflight = client.options(
        "/api/health",
        headers={
            "Origin": "http://127.0.0.1:3000",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert preflight.status_code in (200, 204)
    assert preflight.headers.get("access-control-allow-origin") == "http://127.0.0.1:3000"


def test_create_workspace_slug_disambiguation_profile_default_and_atomicity(
    client: TestClient,
) -> None:
    payload = {
        "name": "Nova Supplements",
        "vertical": "Supplements",
        "store_url": "  ",
        "skus": [
            {
                "sku": "NOVA-01",
                "title": "Nova Creatine",
                "price": 45.0,
                "cogs": 15.0,
                "min_margin_floor": 0.35,
            }
        ],
        "rivals": [
            {
                "name": "Auto Profile Rival",
                "store_url": "https://nonexistent-test-domain.invalid",
                "profile_type": None,
            }
        ],
    }
    res1 = client.post("/api/workspaces", json=payload)
    assert res1.status_code == 201
    ws1 = res1.json()
    assert ws1["workspace"]["slug"] == "nova-supplements"
    assert ws1["workspace"]["store_url"] is None
    assert ws1["rivals"][0]["profile_type"] == "tit_for_tat"
    assert ws1["rivals"][0]["last_sync_status"] in ("error", "fallback")
    assert len(ws1["skus"][0]["latest_simulation"]["trajectories"]["rounds"]) >= 50

    # Duplicate name auto-disambiguates slug
    res2 = client.post("/api/workspaces", json=payload)
    assert res2.status_code == 201
    assert res2.json()["workspace"]["slug"] == "nova-supplements-2"

    # Invalid SKU rejects 422 atomically without creating orphan workspace
    bad_payload = {
        "name": "Orphan Guard Brand",
        "vertical": "Coffee",
        "skus": [
            {"sku": "BAD-1", "title": "Bad", "price": 30.0, "cogs": -1.0},
        ],
        "rivals": [],
    }
    bad_res = client.post("/api/workspaces", json=bad_payload)
    assert bad_res.status_code == 422
    all_names = [w["name"] for w in client.get("/api/workspaces").json()]
    assert "Orphan Guard Brand" not in all_names


def test_sku_patch_dual_shape_stale_approval_reset_and_approve_bounds(
    client: TestClient,
) -> None:
    ws = client.post(
        "/api/workspaces",
        json={
            "name": "Guard Test Brand",
            "vertical": "Supplements",
            "skus": [
                {
                    "sku": "GT-100",
                    "title": "Guard Whey",
                    "price": 60.0,
                    "cogs": 20.0,
                    "min_margin_floor": 0.5,
                }
            ],
            "rivals": [],
        },
    ).json()
    sku = ws["skus"][0]
    sku_id = sku["id"]
    assert sku["min_safe_price"] == 40.0

    # Reject explicit null on non-nullable field (must be 422, never 500)
    assert client.patch(f"/api/skus/{sku_id}", json={"cogs": None}).status_code == 422
    assert client.patch(f"/api/skus/{sku_id}", json={"cogs": -2.0}).status_code == 422
    assert client.patch(f"/api/skus/{sku_id}", json={"min_margin_floor": 1.0}).status_code == 422

    # Reject $0.01 below floor, accept exact floor
    below_res = client.post(
        f"/api/skus/{sku_id}/approve",
        json={"status": "approved", "approved_price": 39.99, "approved_strategy": "hold_price"},
    )
    assert below_res.status_code == 422

    exact_res = client.post(
        f"/api/skus/{sku_id}/approve",
        json={"status": "approved", "approved_price": 40.0, "approved_strategy": "hold_price"},
    )
    assert exact_res.status_code == 200
    approved = exact_res.json()
    # Dual-shape verification: nested {sku, kpis} AND top-level SKUOut fields
    assert approved["sku"]["approval_status"] == "approved"
    assert approved["kpis"]["approved_skus_count"] == 1
    assert approved["approval_status"] == "approved"
    assert approved["approved_price"] == 40.0
    assert approved["min_safe_price"] == 40.0

    # Raising COGS raises min_safe_price above approved_price (40.0 < 66.67) -> resets stale approval to pending
    patched_res = client.patch(
        f"/api/skus/{sku_id}",
        json={"cogs": 40.0, "min_margin_floor": 0.4},
    )
    assert patched_res.status_code == 200
    patched = patched_res.json()
    assert patched["min_safe_price"] == 66.67
    assert patched["sku"]["min_safe_price"] == 66.67
    assert patched["approval_status"] == "pending"
    assert patched["approved_price"] is None
    assert patched["approved_strategy"] is None
    assert patched["kpis"]["approved_skus_count"] == 0
    assert patched["latest_simulation"]["recommended_price"] >= 66.67


def test_import_csv_json_aliases_validation_and_playbook_export(
    client: TestClient,
) -> None:
    ws = client.post(
        "/api/workspaces",
        json={
            "name": "Import Export Brand",
            "vertical": "Supplements",
            "skus": [],
            "rivals": [],
        },
    ).json()
    ws_id = ws["workspace"]["id"]

    # Empty CSV -> 422
    empty_res = client.post(
        f"/api/workspaces/{ws_id}/skus/import",
        files={"file": ("empty.csv", b"", "text/csv")},
    )
    assert empty_res.status_code == 422

    # Missing required columns -> 422
    missing_res = client.post(
        f"/api/workspaces/{ws_id}/skus/import",
        files={"file": ("bad.csv", b"title,notes\nFoo,Bar\n", "text/csv")},
    )
    assert missing_res.status_code == 422

    # Malformed JSON -> 422
    malformed_res = client.post(
        f"/api/workspaces/{ws_id}/skus/import",
        json={"format": "json", "content": "{not_valid_json"},
    )
    assert malformed_res.status_code == 422

    # All-invalid CSV -> 422 with zero partial writes
    invalid_csv = (FIXTURES_DIR / "catalog_invalid.csv").read_bytes()
    inv_res = client.post(
        f"/api/workspaces/{ws_id}/skus/import",
        files={"file": ("catalog_invalid.csv", invalid_csv, "text/csv")},
    )
    assert inv_res.status_code == 422
    assert len(client.get(f"/api/workspaces/{ws_id}").json()["skus"]) == 0

    # Valid CSV multipart import
    valid_csv = (FIXTURES_DIR / "catalog_valid.csv").read_bytes()
    csv_imp = client.post(
        f"/api/workspaces/{ws_id}/skus/import",
        files={"file": ("catalog_valid.csv", valid_csv, "text/csv")},
    )
    assert csv_imp.status_code == 200
    assert csv_imp.json()["created_count"] == 4

    # Valid JSON import + header-aliased CSV upsert
    valid_json = json.loads((FIXTURES_DIR / "catalog_valid.json").read_text(encoding="utf-8"))
    json_imp = client.post(
        f"/api/workspaces/{ws_id}/skus/import",
        json={"format": "json", "items": valid_json},
    )
    assert json_imp.status_code == 200
    assert json_imp.json()["created_count"] == 2

    alias_csv = (
        'SKU Code,Product Title,Selling Price,Unit Cost\n'
        'EQ-TEST-CRE,"Creatine, ""Pure"" Edition",42.00,13.00\n'
    )
    alias_imp = client.post(
        f"/api/workspaces/{ws_id}/skus/import",
        json={"format": "csv", "content": alias_csv},
    )
    assert alias_imp.status_code == 200
    assert alias_imp.json()["updated_count"] == 1

    # Playbook scope=approved before approving any SKU -> header-only 200 CSV
    empty_pb = client.get(f"/api/workspaces/{ws_id}/playbook?format=csv&scope=approved")
    assert empty_pb.status_code == 200
    rows_empty = list(csv.reader(io.StringIO(empty_pb.text)))
    assert len(rows_empty) == 1  # Header row only

    # Approve 1 SKU with commas & quotes in title -> verify RFC-4180 CSV & JSON exports
    cre_sku = next(
        s for s in client.get(f"/api/workspaces/{ws_id}").json()["skus"] if s["sku"] == "EQ-TEST-CRE"
    )
    client.post(
        f"/api/skus/{cre_sku['id']}/approve",
        json={
            "status": "approved",
            "approved_price": cre_sku["latest_simulation"]["recommended_price"],
            "approved_strategy": cre_sku["latest_simulation"]["equilibrium_strategy"],
        },
    )

    pb_csv = client.get(f"/api/workspaces/{ws_id}/playbook?format=csv&scope=approved")
    assert pb_csv.status_code == 200
    assert "attachment;" in pb_csv.headers.get("content-disposition", "")
    parsed_pb = list(csv.DictReader(io.StringIO(pb_csv.text)))
    assert len(parsed_pb) == 1
    assert parsed_pb[0]["sku"] == "EQ-TEST-CRE"
    assert parsed_pb[0]["title"] == 'Creatine, "Pure" Edition'

    pb_json = client.get(f"/api/workspaces/{ws_id}/playbook?format=json&scope=approved")
    assert pb_json.status_code == 200
    assert len(pb_json.json()["items"]) == 1

    # Invalid format/scope -> 422
    assert client.get(f"/api/workspaces/{ws_id}/playbook?format=xml").status_code == 422
    assert client.get(f"/api/workspaces/{ws_id}/playbook?scope=bad").status_code == 422


def test_rivals_sync_fixtures_what_if_and_two_app_restart_persistence(
    tmp_path: Path,
) -> None:
    db_url = f"sqlite:///{(tmp_path / 'restart_persist.db').as_posix()}"

    stockout_fixture = json.loads(
        (FIXTURES_DIR / "shopify_stockout.json").read_text(encoding="utf-8")
    )
    # Also include creatine promo in fixture
    stockout_fixture["products"].append(
        {
            "id": 9202,
            "title": "Creatine Monohydrate",
            "handle": "creatine-monohydrate",
            "variants": [
                {
                    "id": 920201,
                    "title": "300g",
                    "price": "28.00",
                    "compare_at_price": "35.00",
                    "sku": "PERS-CRE",
                    "available": True,
                }
            ],
        }
    )

    with TestClient(create_app(database_url=db_url)) as client1:
        ws = client1.post(
            "/api/workspaces",
            json={
                "name": "Restart Persist Brand",
                "vertical": "Supplements",
                "skus": [
                    {
                        "sku": "AV-WHEY-2LB",
                        "title": "Grass-Fed Whey Isolate",
                        "price": 58.0,
                        "cogs": 24.0,
                        "min_margin_floor": 0.38,
                    },
                    {
                        "sku": "PERS-CRE",
                        "title": "Creatine Monohydrate",
                        "price": 35.0,
                        "cogs": 11.0,
                        "min_margin_floor": 0.40,
                    },
                ],
                "rivals": [
                    {
                        "name": "Fixture Rival",
                        "store_url": "https://fixture-rival.example.com",
                        "profile_type": "steady_premium",
                    }
                ],
            },
        ).json()
        ws_id = ws["workspace"]["id"]
        whey_id = next(s["id"] for s in ws["skus"] if s["sku"] == "AV-WHEY-2LB")

        # Sync using offline_fixtures alias
        sync_res = client1.post(
            f"/api/workspaces/{ws_id}/rivals/sync",
            json={"offline_fixtures": {"Fixture Rival": stockout_fixture}},
        )
        assert sync_res.status_code == 200
        sync_body = sync_res.json()
        assert sync_body["sync_diagnostics"][0]["status"] == "ok"
        assert sync_body["workspace"]["kpis"]["active_stockout_alerts_count"] == 1

        # Transient what-if (persist=False) vs persisted simulate
        wi_res = client1.post(
            f"/api/skus/{whey_id}/what-if",
            json={"what_if_discount_pct": -20.0, "rounds": 50, "persist": False},
        )
        assert wi_res.status_code == 200
        assert wi_res.json()["what_if_discount_pct"] == -20.0
        assert len(wi_res.json()["trajectories"]["rounds"]) == 50

        # Patch & approve SKU
        patched = client1.patch(f"/api/skus/{whey_id}", json={"cogs": 26.0}).json()
        rec_price = patched["latest_simulation"]["recommended_price"]
        rec_strat = patched["latest_simulation"]["equilibrium_strategy"]
        client1.post(
            f"/api/skus/{whey_id}/approve",
            json={"status": "approved", "approved_price": rec_price, "approved_strategy": rec_strat},
        )

    # Fresh second FastAPI app instance against same SQLite WAL DB
    with TestClient(create_app(database_url=db_url)) as client2:
        reloaded = client2.get("/api/workspaces/restart-persist-brand")
        assert reloaded.status_code == 200
        body = reloaded.json()
        assert body["kpis"]["approved_skus_count"] == 1
        assert body["kpis"]["active_stockout_alerts_count"] == 1
        whey = next(s for s in body["skus"] if s["sku"] == "AV-WHEY-2LB")
        assert whey["cogs"] == 26.0
        assert whey["approval_status"] == "approved"
        assert whey["approved_price"] == rec_price
        assert whey["rival_offers"][0]["available"] is False


def _sample_sim_json_blobs() -> tuple[dict, dict]:
    strategy_names = (
        "blind_match_discount",
        "hold_price",
        "hold_plus_bundle",
        "stockout_price_uplift",
    )
    all_strategies = {
        s: {
            "strategy": s,
            "label": s.replace("_", " ").title(),
            "recommended_price": 50.0,
            "rival_avg_response_price": 48.0,
            "expected_monthly_units": 120.0,
            "projected_30d_revenue": 6000.0,
            "projected_30d_profit": 2500.0,
            "profit_vs_baseline_usd": 150.0,
            "profit_vs_baseline_pct": 6.4,
            "gross_margin_pct": 41.7,
            "was_floor_clamped": False,
            "is_equilibrium": s == "hold_price",
            "summary": "Synthetic test payoff",
        }
        for s in strategy_names
    }
    payoff_matrix_json = {
        "match_discount": all_strategies["blind_match_discount"],
        "hold": all_strategies["hold_price"],
        "agent_equilibrium": all_strategies["hold_price"],
        "all_strategies": all_strategies,
    }
    rounds = [
        {
            "round": r,
            "blind_match_discount": {
                "client_price": 46.0,
                "rival_avg_price": 45.0,
                "client_30d_profit": 2100.0,
            },
            "hold_price": {
                "client_price": 50.0,
                "rival_avg_price": 48.0,
                "client_30d_profit": 2500.0,
            },
            "hold_plus_bundle": {
                "client_price": 50.0,
                "rival_avg_price": 48.0,
                "client_30d_profit": 2450.0,
            },
            "stockout_price_uplift": {
                "client_price": 52.0,
                "rival_avg_price": 49.0,
                "client_30d_profit": 2400.0,
            },
        }
        for r in range(1, 51)
    ]
    trajectories_json = {
        "total_rounds": 50,
        "converged_round": 18,
        "rounds": rounds,
    }
    return payoff_matrix_json, trajectories_json


def test_list_workspaces_summary_bulk_parity_and_query_bounds(
    client: TestClient,
) -> None:
    payoff_blob, traj_blob = _sample_sim_json_blobs()
    SessionFactory = client.app.state.session_factory  # type: ignore[attr-defined]
    engine = client.app.state.engine  # type: ignore[attr-defined]
    base_time = datetime(2026, 11, 22, 12, 0, 0, tzinfo=timezone.utc)

    with SessionFactory() as db:
        # 1. Empty workspace (0 SKUs, 0 rivals)
        ws_empty = Workspace(
            slug="empty-parity-ws",
            name="Empty Parity WS",
            vertical="Coffee",
            currency="USD",
        )
        db.add(ws_empty)

        # 2. Unsimulated workspace (1 SKU below min_safe_price, 1 SKU above)
        ws_unsim = Workspace(
            slug="unsim-parity-ws",
            name="Unsimulated Parity WS",
            vertical="Skincare",
            currency="USD",
        )
        db.add(ws_unsim)
        db.flush()
        db.add_all(
            [
                ProductSKU(
                    workspace_id=ws_unsim.id,
                    sku="UNSIM-LOW",
                    title="Below Floor",
                    price=24.0,
                    cogs=15.0,
                    min_margin_floor=0.5,  # min_safe=30.0 -> underpriced
                ),
                ProductSKU(
                    workspace_id=ws_unsim.id,
                    sku="UNSIM-OK",
                    title="Above Floor",
                    price=45.0,
                    cogs=15.0,
                    min_margin_floor=0.5,  # min_safe=30.0
                    approval_status="approved",
                    approved_price=45.0,
                    approved_strategy="hold_price",
                ),
            ]
        )

        # 3. Multi-sim + multi-rival stockout/recovery workspace
        ws_edge = Workspace(
            slug="edge-multi-parity-ws",
            name="Edge Multi Parity WS",
            vertical="Supplements",
            currency="USD",
        )
        db.add(ws_edge)
        db.flush()
        sku_a = ProductSKU(
            workspace_id=ws_edge.id,
            sku="EDGE-A",
            title="Edge Alpha",
            price=50.0,
            cogs=20.0,
            min_margin_floor=0.4,  # min_safe=33.33
            approval_status="approved",
            approved_price=52.0,
            approved_strategy="hold_price",
        )
        sku_b = ProductSKU(
            workspace_id=ws_edge.id,
            sku="EDGE-B",
            title="Edge Beta",
            price=40.0,
            cogs=15.0,
            min_margin_floor=0.4,  # min_safe=25.0
        )
        sku_c = ProductSKU(
            workspace_id=ws_edge.id,
            sku="EDGE-C",
            title="Edge Gamma",
            price=28.0,
            cogs=18.0,
            min_margin_floor=0.4,  # min_safe=30.0 -> underpriced by floor
        )
        db.add_all([sku_a, sku_b, sku_c])
        db.flush()

        # Multiple simulations for sku_a: older must be ignored, latest must win
        db.add_all(
            [
                SimulationRun(
                    workspace_id=ws_edge.id,
                    sku_id=sku_a.id,
                    what_if_discount_pct=0.0,
                    equilibrium_strategy="hold_price",
                    recommended_price=99.0,
                    min_safe_price=33.33,
                    projected_30d_profit=3000.0,
                    baseline_30d_profit=2000.0,
                    projected_30d_upside=999.0,
                    price_war_risk_score=95.0,
                    payoff_matrix_json=payoff_blob,
                    trajectories_json=traj_blob,
                    why_behind_move="Old stale simulation",
                    created_at=base_time,
                ),
                SimulationRun(
                    workspace_id=ws_edge.id,
                    sku_id=sku_a.id,
                    what_if_discount_pct=0.0,
                    equilibrium_strategy="hold_price",
                    recommended_price=52.0,  # > 50.0 + 0.01 -> underpriced
                    min_safe_price=33.33,
                    projected_30d_profit=2620.5,
                    baseline_30d_profit=2500.0,
                    projected_30d_upside=120.5,
                    price_war_risk_score=32.0,
                    payoff_matrix_json=payoff_blob,
                    trajectories_json=traj_blob,
                    why_behind_move="Latest authoritative simulation",
                    created_at=base_time + timedelta(minutes=5),
                ),
                SimulationRun(
                    workspace_id=ws_edge.id,
                    sku_id=sku_b.id,
                    what_if_discount_pct=0.0,
                    equilibrium_strategy="hold_price",
                    recommended_price=40.0,
                    min_safe_price=25.0,
                    projected_30d_profit=2050.25,
                    baseline_30d_profit=2000.0,
                    projected_30d_upside=50.25,
                    price_war_risk_score=44.0,
                    payoff_matrix_json=payoff_blob,
                    trajectories_json=traj_blob,
                    why_behind_move="Beta simulation",
                    created_at=base_time,
                ),
            ]
        )

        # Rivals & snapshots: 2 stocked out on sku_a, 1 recovered on sku_b, 1 unmatched OOS
        r1 = RivalStore(
            workspace_id=ws_edge.id,
            name="Rival One",
            store_url="https://r1.example.com",
            profile_type="aggressive_undercutter",
        )
        r2 = RivalStore(
            workspace_id=ws_edge.id,
            name="Rival Two",
            store_url="https://r2.example.com",
            profile_type="tit_for_tat",
        )
        r3 = RivalStore(
            workspace_id=ws_edge.id,
            name="Rival Three",
            store_url="https://r3.example.com",
            profile_type="steady_premium",
        )
        db.add_all([r1, r2, r3])
        db.flush()

        db.add_all(
            [
                # r1 -> sku_a: OOS (counts 1)
                RivalProductSnapshot(
                    rival_store_id=r1.id,
                    matched_sku_id=sku_a.id,
                    external_product_id="p1",
                    external_variant_id="v1",
                    title="R1 Alpha",
                    price=48.0,
                    available=False,
                    captured_at=base_time,
                ),
                # r2 -> sku_a: in stock then OOS (counts 1)
                RivalProductSnapshot(
                    rival_store_id=r2.id,
                    matched_sku_id=sku_a.id,
                    external_product_id="p2",
                    external_variant_id="v2",
                    title="R2 Alpha",
                    price=49.0,
                    available=True,
                    captured_at=base_time,
                ),
                RivalProductSnapshot(
                    rival_store_id=r2.id,
                    matched_sku_id=sku_a.id,
                    external_product_id="p2",
                    external_variant_id="v2",
                    title="R2 Alpha",
                    price=49.0,
                    available=False,
                    captured_at=base_time + timedelta(minutes=2),
                ),
                # r3 -> sku_b: OOS then recovered True (counts 0)
                RivalProductSnapshot(
                    rival_store_id=r3.id,
                    matched_sku_id=sku_b.id,
                    external_product_id="p3",
                    external_variant_id="v3",
                    title="R3 Beta",
                    price=42.0,
                    available=False,
                    captured_at=base_time,
                ),
                RivalProductSnapshot(
                    rival_store_id=r3.id,
                    matched_sku_id=sku_b.id,
                    external_product_id="p3",
                    external_variant_id="v3",
                    title="R3 Beta",
                    price=42.0,
                    available=True,
                    captured_at=base_time + timedelta(minutes=2),
                ),
                # r3 -> unmatched OOS (counts 0)
                RivalProductSnapshot(
                    rival_store_id=r3.id,
                    matched_sku_id=None,
                    external_product_id="p4",
                    external_variant_id="v4",
                    title="R3 Unmatched",
                    price=35.0,
                    available=False,
                    captured_at=base_time + timedelta(minutes=2),
                ),
            ]
        )

        # 4. 50 extra workspaces to prove SQL query count stays O(1)
        for idx in range(50):
            w = Workspace(
                slug=f"scale-parity-{idx}",
                name=f"Scale Parity {idx}",
                vertical="Pet Care",
                currency="USD",
            )
            db.add(w)
            db.flush()
            s = ProductSKU(
                workspace_id=w.id,
                sku=f"SP-{idx}",
                title=f"Scale SKU {idx}",
                price=42.0,
                cogs=14.0,
                min_margin_floor=0.35,
            )
            db.add(s)
            db.flush()
            db.add(
                SimulationRun(
                    workspace_id=w.id,
                    sku_id=s.id,
                    what_if_discount_pct=0.0,
                    equilibrium_strategy="hold_price",
                    recommended_price=44.0,
                    min_safe_price=21.54,
                    projected_30d_profit=2200.0,
                    baseline_30d_profit=2100.0,
                    projected_30d_upside=100.0 + idx,
                    price_war_risk_score=25.0,
                    payoff_matrix_json=payoff_blob,
                    trajectories_json=traj_blob,
                    why_behind_move="Scale parity sim",
                    created_at=base_time,
                )
            )
        db.commit()

    executed_sql: list[str] = []

    def _capture_sql(conn, cursor, statement, parameters, context, executemany):
        executed_sql.append(statement)

    event.listen(engine, "before_cursor_execute", _capture_sql)
    try:
        res = client.get("/api/workspaces")
    finally:
        event.remove(engine, "before_cursor_execute", _capture_sql)

    assert res.status_code == 200
    summaries = res.json()
    assert len(summaries) == 57  # 4 seeded + 3 edge + 50 scale
    assert len(executed_sql) <= 5
    for stmt in executed_sql:
        assert "payoff_matrix_json" not in stmt
        assert "trajectories_json" not in stmt

    assert [w["id"] for w in summaries] == sorted(w["id"] for w in summaries)
    assert summaries[0]["slug"] == "apex-vitality-supplements"

    # Spot-check expected edge KPI values directly
    by_slug = {w["slug"]: w for w in summaries}
    assert by_slug["empty-parity-ws"]["kpis"] == {
        "projected_30d_margin_upside": 0.0,
        "underpriced_skus_count": 0,
        "active_stockout_alerts_count": 0,
        "price_war_risk_score": 0.0,
        "approved_skus_count": 0,
        "total_skus_count": 0,
    }
    assert by_slug["edge-multi-parity-ws"]["kpis"] == {
        "projected_30d_margin_upside": 170.75,
        "underpriced_skus_count": 2,
        "active_stockout_alerts_count": 2,
        "price_war_risk_score": 38.0,
        "approved_skus_count": 1,
        "total_skus_count": 3,
    }

    # Exact parity against build_workspace_detail for EVERY workspace
    for summary in summaries:
        detail_res = client.get(f"/api/workspaces/{summary['slug']}")
        assert detail_res.status_code == 200
        detail = detail_res.json()
        assert summary["sku_count"] == len(detail["skus"])
        assert summary["rival_count"] == len(detail["rivals"])
        assert summary["kpis"] == detail["kpis"]


def test_list_workspaces_summary_performance_over_100_workspaces(
    client: TestClient,
) -> None:
    payoff_blob, traj_blob = _sample_sim_json_blobs()
    SessionFactory = client.app.state.session_factory  # type: ignore[attr-defined]
    base_time = datetime(2026, 11, 22, 12, 0, 0, tzinfo=timezone.utc)

    with SessionFactory() as db:
        for idx in range(120):
            ws = Workspace(
                slug=f"perf-ws-{idx}",
                name=f"Perf Workspace {idx}",
                vertical="Supplements",
                currency="USD",
            )
            db.add(ws)
            db.flush()
            sku = ProductSKU(
                workspace_id=ws.id,
                sku=f"PERF-{idx}",
                title=f"Perf SKU {idx}",
                price=48.0,
                cogs=18.0,
                min_margin_floor=0.35,
            )
            rival = RivalStore(
                workspace_id=ws.id,
                name=f"Perf Rival {idx}",
                store_url=f"https://perf-rival-{idx}.example.com",
                profile_type="tit_for_tat",
            )
            db.add_all([sku, rival])
            db.flush()
            db.add(
                RivalProductSnapshot(
                    rival_store_id=rival.id,
                    matched_sku_id=sku.id,
                    external_product_id=f"ep-{idx}",
                    external_variant_id=f"ev-{idx}",
                    title=f"Perf Rival SKU {idx}",
                    price=46.0,
                    available=(idx % 3 != 0),
                    captured_at=base_time,
                )
            )
            db.add(
                SimulationRun(
                    workspace_id=ws.id,
                    sku_id=sku.id,
                    what_if_discount_pct=0.0,
                    equilibrium_strategy="hold_price",
                    recommended_price=50.0,
                    min_safe_price=27.69,
                    projected_30d_profit=2400.0,
                    baseline_30d_profit=2250.0,
                    projected_30d_upside=150.0,
                    price_war_risk_score=30.0,
                    payoff_matrix_json=payoff_blob,
                    trajectories_json=traj_blob,
                    why_behind_move="Perf test sim",
                    created_at=base_time,
                )
            )
        db.commit()

    start = time.perf_counter()
    res = client.get("/api/workspaces")
    elapsed = time.perf_counter() - start

    assert res.status_code == 200
    data = res.json()
    assert len(data) == 124
    assert elapsed < 1.0, f"GET /api/workspaces took {elapsed:.3f}s at 124 workspaces"
    assert [w["id"] for w in data] == sorted(w["id"] for w in data)
    assert data[0]["slug"] == "apex-vitality-supplements"

    sampled = next(w for w in data if w["slug"] == "perf-ws-60")
    sampled_detail = client.get("/api/workspaces/perf-ws-60").json()
    assert sampled["sku_count"] == len(sampled_detail["skus"])
    assert sampled["rival_count"] == len(sampled_detail["rivals"])
    assert sampled["kpis"] == sampled_detail["kpis"]

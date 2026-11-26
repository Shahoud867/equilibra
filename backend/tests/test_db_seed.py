from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db.models import (
    ProductSKU,
    RivalProductSnapshot,
    RivalStore,
    SimulationRun,
    Workspace,
)
from app.db.seed import seed_database
from app.main import create_app
from app.schemas import (
    PayoffMatrixPayload,
    RivalCreate,
    RivalOut,
    RivalSnapshotOut,
    SKUApproveRequest,
    SKUCreate,
    SKUOut,
    SKUUpdate,
    SimulationOut,
    StrategyPayoff,
    StrategyRoundMetrics,
    TrajectoriesPayload,
    TrajectoryPoint,
    WhatIfRequest,
    WorkspaceCreate,
    WorkspaceOut,
)


def test_sqlite_wal_and_foreign_keys_enabled(db_session: Session) -> None:
    journal_mode = db_session.execute(text("PRAGMA journal_mode;")).scalar_one()
    foreign_keys = db_session.execute(text("PRAGMA foreign_keys;")).scalar_one()
    assert str(journal_mode).lower() == "wal"
    assert int(foreign_keys) == 1


def test_foreign_key_enforcement_and_cascades(seeded_db_session: Session) -> None:
    # 1. Invalid FK insert must fail when foreign_keys=ON
    orphan_sku = ProductSKU(
        workspace_id=999999,
        sku="ORPHAN-1",
        title="Orphan SKU",
        price=25.0,
        cogs=10.0,
        min_margin_floor=0.35,
    )
    seeded_db_session.add(orphan_sku)
    with pytest.raises(IntegrityError):
        seeded_db_session.flush()
    seeded_db_session.rollback()

    # 2. Check constraints reject invalid economics / enums at DB level
    ws = seeded_db_session.scalar(
        select(Workspace).where(Workspace.slug == "apex-vitality-supplements")
    )
    assert ws is not None

    bad_floor_sku = ProductSKU(
        workspace_id=ws.id,
        sku="BAD-FLOOR",
        title="Bad Floor",
        price=25.0,
        cogs=10.0,
        min_margin_floor=1.0,
    )
    seeded_db_session.add(bad_floor_sku)
    with pytest.raises(IntegrityError):
        seeded_db_session.flush()
    seeded_db_session.rollback()

    bad_price_sku = ProductSKU(
        workspace_id=ws.id,
        sku="BAD-PRICE",
        title="Bad Price",
        price=-5.0,
        cogs=2.0,
        min_margin_floor=0.35,
    )
    seeded_db_session.add(bad_price_sku)
    with pytest.raises(IntegrityError):
        seeded_db_session.flush()
    seeded_db_session.rollback()

    bad_status_sku = ProductSKU(
        workspace_id=ws.id,
        sku="BAD-STATUS",
        title="Bad Status",
        price=25.0,
        cogs=10.0,
        min_margin_floor=0.35,
        approval_status="invalid_status",
    )
    seeded_db_session.add(bad_status_sku)
    with pytest.raises(IntegrityError):
        seeded_db_session.flush()
    seeded_db_session.rollback()

    # 3. Deleting a ProductSKU sets RivalProductSnapshot.matched_sku_id -> NULL and cascades SimulationRun
    sku = seeded_db_session.scalar(
        select(ProductSKU).where(ProductSKU.workspace_id == ws.id).limit(1)
    )
    assert sku is not None
    sku_id = sku.id

    snap_ids = list(
        seeded_db_session.scalars(
            select(RivalProductSnapshot.id).where(
                RivalProductSnapshot.matched_sku_id == sku_id
            )
        ).all()
    )
    assert len(snap_ids) > 0

    seeded_db_session.delete(sku)
    seeded_db_session.commit()

    assert (
        seeded_db_session.scalar(
            select(func.count(SimulationRun.id)).where(SimulationRun.sku_id == sku_id)
        )
        == 0
    )
    remaining_snaps = seeded_db_session.scalars(
        select(RivalProductSnapshot).where(RivalProductSnapshot.id.in_(snap_ids))
    ).all()
    assert len(remaining_snaps) == len(snap_ids)
    assert all(snap.matched_sku_id is None for snap in remaining_snaps)

    # 4. Deleting a Workspace cascades to SKUs, Rivals, Snapshots, and SimulationRuns
    ws_id = ws.id
    rival_ids = list(
        seeded_db_session.scalars(
            select(RivalStore.id).where(RivalStore.workspace_id == ws_id)
        ).all()
    )
    assert len(rival_ids) > 0

    seeded_db_session.delete(ws)
    seeded_db_session.commit()

    assert (
        seeded_db_session.scalar(
            select(func.count(ProductSKU.id)).where(ProductSKU.workspace_id == ws_id)
        )
        == 0
    )
    assert (
        seeded_db_session.scalar(
            select(func.count(RivalStore.id)).where(RivalStore.workspace_id == ws_id)
        )
        == 0
    )
    assert (
        seeded_db_session.scalar(
            select(func.count(RivalProductSnapshot.id)).where(
                RivalProductSnapshot.rival_store_id.in_(rival_ids)
            )
        )
        == 0
    )
    assert (
        seeded_db_session.scalar(
            select(func.count(SimulationRun.id)).where(
                SimulationRun.workspace_id == ws_id
            )
        )
        == 0
    )


def test_schema_validators_enforce_economics_and_enums(
    seeded_db_session: Session,
) -> None:
    valid = SKUCreate(
        sku="TEST-1",
        title="Test Product",
        price=29.99,
        cogs=0.0,
        min_margin_floor=0.0,
    )
    assert valid.cogs == 0.0

    with pytest.raises(ValidationError):
        SKUCreate(sku="T", title="T", price=10.0, cogs=4.0, min_margin_floor=-0.01)
    with pytest.raises(ValidationError):
        SKUCreate(sku="T", title="T", price=10.0, cogs=4.0, min_margin_floor=1.0)
    with pytest.raises(ValidationError):
        SKUUpdate(min_margin_floor=1.05)

    with pytest.raises(ValidationError):
        SKUCreate(sku="T", title="T", price=10.0, cogs=-0.5, min_margin_floor=0.3)
    with pytest.raises(ValidationError):
        SKUCreate(sku="T", title="T", price=0.0, cogs=2.0, min_margin_floor=0.3)
    with pytest.raises(ValidationError):
        SKUUpdate(price=-10.0)

    with pytest.raises(ValidationError):
        SKUApproveRequest(status="unknown_status")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        SKUApproveRequest(status="approved", approved_strategy="bad_strategy")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        RivalCreate(name="R", store_url="https://r.example.com", profile_type="chaos")  # type: ignore[arg-type]

    orm_sku = seeded_db_session.scalar(select(ProductSKU).limit(1))
    assert orm_sku is not None
    orm_sim = seeded_db_session.scalar(
        select(SimulationRun).where(SimulationRun.sku_id == orm_sku.id)
    )
    assert orm_sim is not None
    sku_out = SKUOut.model_validate(orm_sku)
    sim_out = SimulationOut.model_validate(orm_sim)
    assert sku_out.min_safe_price == pytest.approx(
        orm_sku.cogs / (1.0 - orm_sku.min_margin_floor), abs=0.01
    )
    assert len(sim_out.trajectories.rounds) >= 50


def test_seed_creates_four_workspaces_and_realistic_baselines(
    seeded_db_session: Session,
) -> None:
    workspaces = seeded_db_session.scalars(select(Workspace)).all()
    slugs = {w.slug: w for w in workspaces}
    assert set(slugs.keys()) == {
        "apex-vitality-supplements",
        "roastcraft-coffee-co",
        "luma-botanicals-skincare",
        "pawpure-pet-nutrition",
    }

    expected_counts = {
        "apex-vitality-supplements": (5, 4),
        "roastcraft-coffee-co": (4, 3),
        "luma-botanicals-skincare": (4, 4),
        "pawpure-pet-nutrition": (4, 3),
    }

    all_profiles_seen: set[str] = set()
    promo_sku_count = 0
    stockout_sku_count = 0

    for slug, (exp_skus, exp_rivals) in expected_counts.items():
        ws = slugs[slug]
        skus = seeded_db_session.scalars(
            select(ProductSKU).where(ProductSKU.workspace_id == ws.id)
        ).all()
        rivals = seeded_db_session.scalars(
            select(RivalStore).where(RivalStore.workspace_id == ws.id)
        ).all()
        assert len(skus) == exp_skus
        assert len(rivals) == exp_rivals

        profiles = {r.profile_type for r in rivals}
        all_profiles_seen |= profiles
        assert "aggressive_undercutter" in profiles
        assert "tit_for_tat" in profiles

        snaps = seeded_db_session.scalars(
            select(RivalProductSnapshot).where(
                RivalProductSnapshot.rival_store_id.in_([r.id for r in rivals])
            )
        ).all()
        assert any(not s.available for s in snaps), f"{slug} missing stockout snapshot"
        assert any(s.discount_pct >= 15.0 for s in snaps), f"{slug} missing >=15% promo"

        for sku in skus:
            sim = seeded_db_session.scalar(
                select(SimulationRun).where(SimulationRun.sku_id == sku.id)
            )
            assert sim is not None
            expected_floor = round(sku.cogs / (1.0 - sku.min_margin_floor), 2)
            assert sim.min_safe_price == pytest.approx(expected_floor, abs=0.02)
            assert sim.recommended_price >= sim.min_safe_price
            assert 0.0 <= sim.price_war_risk_score <= 100.0
            assert len(sim.trajectories_json["rounds"]) >= 50
            assert {"match_discount", "hold", "agent_equilibrium", "all_strategies"} <= set(
                sim.payoff_matrix_json.keys()
            )
            assert sim.why_behind_move.strip()

            sku_snaps = [s for s in snaps if s.matched_sku_id == sku.id]
            all_strats = sim.payoff_matrix_json["all_strategies"]
            has_promo = any(s.available and s.discount_pct >= 15.0 for s in sku_snaps)
            has_stockout = any(not s.available for s in sku_snaps)

            if has_promo:
                promo_sku_count += 1
                assert (
                    all_strats["blind_match_discount"]["projected_30d_profit"]
                    < all_strats["hold_plus_bundle"]["projected_30d_profit"]
                ), f"{sku.sku} blind_match_discount should underperform hold_plus_bundle"

            if has_stockout:
                stockout_sku_count += 1
                assert (
                    all_strats["stockout_price_uplift"]["profit_vs_baseline_usd"] > 0.0
                ), f"{sku.sku} stockout_price_uplift should deliver positive uplift"
                assert sim.equilibrium_strategy == "stockout_price_uplift"

    assert all_profiles_seen == {
        "aggressive_undercutter",
        "tit_for_tat",
        "steady_premium",
    }
    assert promo_sku_count >= 4
    assert stockout_sku_count == 4


def test_seed_is_idempotent_and_preserves_edits(db_session: Session) -> None:
    inserted_first = seed_database(db_session)
    assert inserted_first is True

    sku = db_session.scalar(
        select(ProductSKU).where(ProductSKU.sku == "AV-CREATINE-300")
    )
    assert sku is not None
    sku.cogs = 19.99
    sku.approval_status = "approved"
    sku.approved_price = 36.50
    sku.approved_strategy = "hold_plus_bundle"
    sku.approved_at = datetime.now(timezone.utc)
    db_session.commit()

    inserted_second = seed_database(db_session)
    assert inserted_second is False

    assert db_session.scalar(select(func.count(Workspace.id))) == 4
    assert db_session.scalar(select(func.count(ProductSKU.id))) == 17

    reloaded = db_session.scalar(
        select(ProductSKU).where(ProductSKU.sku == "AV-CREATINE-300")
    )
    assert reloaded is not None
    assert reloaded.cogs == pytest.approx(19.99)
    assert reloaded.approval_status == "approved"
    assert reloaded.approved_price == pytest.approx(36.50)
    assert reloaded.approved_strategy == "hold_plus_bundle"


def test_recreating_app_preserves_edits_and_never_reseeds(tmp_path: Path) -> None:
    db_path = tmp_path / "restart_persist.db"
    db_url = f"sqlite:///{db_path.as_posix()}"

    app_first = create_app(database_url=db_url)
    with TestClient(app_first) as c1:
        resp = c1.get("/api/health")
        assert resp.status_code == 200
        assert resp.json() == {"status": "ok", "database": "ok"}

    # Modify a SKU directly in the isolated test DB between app restarts
    session1 = app_first.state.session_factory()
    try:
        sku = session1.scalar(
            select(ProductSKU).where(ProductSKU.sku == "AV-CREATINE-300")
        )
        assert sku is not None
        sku.cogs = 18.25
        sku.approval_status = "approved"
        sku.approved_price = 35.99
        sku.approved_strategy = "hold_plus_bundle"
        sku.approved_at = datetime.now(timezone.utc)
        session1.commit()
    finally:
        session1.close()

    # Recreate FastAPI app against the exact same DB (simulating server restart)
    app_second = create_app(database_url=db_url)
    with TestClient(app_second) as c2:
        resp2 = c2.get("/api/health")
        assert resp2.status_code == 200
        assert resp2.json() == {"status": "ok", "database": "ok"}

        session2 = app_second.state.session_factory()
        try:
            assert session2.scalar(select(func.count(Workspace.id))) == 4
            assert session2.scalar(select(func.count(ProductSKU.id))) == 17
            assert session2.scalar(select(func.count(SimulationRun.id))) == 17

            reloaded = session2.scalar(
                select(ProductSKU).where(ProductSKU.sku == "AV-CREATINE-300")
            )
            assert reloaded is not None
            assert reloaded.cogs == pytest.approx(18.25)
            assert reloaded.approval_status == "approved"
            assert reloaded.approved_price == pytest.approx(35.99)
            assert reloaded.approved_strategy == "hold_plus_bundle"
        finally:
            session2.close()


def test_health_endpoint(client: TestClient) -> None:
    resp = client.get("/api/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "database": "ok"}


def test_zero_cogs_and_zero_rival_price_schemas() -> None:
    now = datetime.now(timezone.utc)
    sku_out = SKUOut(
        id=1,
        workspace_id=1,
        sku="ZERO-COGS",
        title="Digital Guide",
        variant_title="PDF",
        price=20.0,
        cogs=0.0,
        min_margin_floor=0.0,
        monthly_baseline_units=100,
        bundle_cost=0.0,
        bundle_perceived_value=0.0,
        updated_at=now,
    )
    assert sku_out.min_safe_price == 0.0
    assert sku_out.current_gross_margin_pct == 100.0

    def _payoff(strategy: str, is_eq: bool = False) -> StrategyPayoff:
        return StrategyPayoff(
            strategy=strategy,  # type: ignore[arg-type]
            label=strategy,
            recommended_price=20.0,
            rival_avg_response_price=0.0,
            expected_monthly_units=100.0,
            projected_30d_revenue=2000.0,
            projected_30d_profit=2000.0,
            profit_vs_baseline_usd=0.0,
            profit_vs_baseline_pct=0.0,
            gross_margin_pct=100.0,
            is_equilibrium=is_eq,
            summary="Zero-COGS & $0 rival edge case.",
        )

    payoffs = PayoffMatrixPayload(
        match_discount=_payoff("blind_match_discount"),
        hold=_payoff("hold_price"),
        agent_equilibrium=_payoff("hold_plus_bundle", is_eq=True),
        all_strategies={
            "blind_match_discount": _payoff("blind_match_discount"),
            "hold_price": _payoff("hold_price"),
            "hold_plus_bundle": _payoff("hold_plus_bundle", is_eq=True),
            "stockout_price_uplift": _payoff("stockout_price_uplift"),
        },
    )
    round_metric = StrategyRoundMetrics(
        client_price=20.0, rival_avg_price=0.0, client_30d_profit=2000.0
    )
    trajectories = TrajectoriesPayload(
        total_rounds=50,
        converged_round=1,
        rounds=[
            TrajectoryPoint(
                round=r,
                blind_match_discount=round_metric,
                hold_price=round_metric,
                hold_plus_bundle=round_metric,
                stockout_price_uplift=round_metric,
            )
            for r in range(1, 51)
        ],
    )
    sim_out = SimulationOut(
        id=1,
        workspace_id=1,
        sku_id=1,
        what_if_discount_pct=0.0,
        equilibrium_strategy="hold_plus_bundle",
        recommended_price=20.0,
        min_safe_price=sku_out.min_safe_price,
        projected_30d_profit=2000.0,
        baseline_30d_profit=2000.0,
        projected_30d_upside=0.0,
        price_war_risk_score=10.0,
        payoff_matrix=payoffs,
        trajectories=trajectories,
        why_behind_move="Zero-COGS SKU serializes cleanly.",
        created_at=now,
    )
    assert sim_out.min_safe_price == 0.0

    snap_out = RivalSnapshotOut(
        id=1,
        rival_store_id=1,
        external_product_id="p1",
        external_variant_id="v1",
        title="Free Sample",
        price=0.0,
        available=False,
        captured_at=now,
    )
    assert snap_out.price == 0.0


def test_whitespace_and_inf_nan_rejected_across_schemas() -> None:
    with pytest.raises(ValidationError):
        SKUUpdate(title="   ")
    with pytest.raises(ValidationError):
        SKUUpdate(variant_title="   ")
    with pytest.raises(ValidationError):
        WorkspaceCreate(name="B", vertical="C", slug="   ")
    with pytest.raises(ValidationError):
        WorkspaceCreate(name="B", vertical="C", currency="   ")

    sku_upd = SKUUpdate(title="  Clean Title  ", variant_title="  30 Pack  ", bundle_name="   ")
    assert sku_upd.title == "Clean Title"
    assert sku_upd.variant_title == "30 Pack"
    assert sku_upd.bundle_name is None

    ws_create = WorkspaceCreate(
        name="  Brand X  ",
        vertical="  Supplements  ",
        slug="  brand-x  ",
        currency="  USD  ",
    )
    assert ws_create.name == "Brand X"
    assert ws_create.vertical == "Supplements"
    assert ws_create.slug == "brand-x"
    assert ws_create.currency == "USD"

    for bad_float in (float("inf"), float("-inf"), float("nan")):
        with pytest.raises(ValidationError):
            SKUCreate(sku="S", title="T", price=bad_float, cogs=1.0)
        with pytest.raises(ValidationError):
            SKUCreate(sku="S", title="T", price=10.0, cogs=bad_float)
        with pytest.raises(ValidationError):
            SKUUpdate(price=bad_float)
        with pytest.raises(ValidationError):
            SKUUpdate(cogs=bad_float)
        with pytest.raises(ValidationError):
            WhatIfRequest(what_if_discount_pct=bad_float)


def test_all_seeded_rows_hydrate_into_output_schemas(
    seeded_db_session: Session,
) -> None:
    workspaces = seeded_db_session.scalars(select(Workspace)).all()
    skus = seeded_db_session.scalars(select(ProductSKU)).all()
    rivals = seeded_db_session.scalars(select(RivalStore)).all()
    snapshots = seeded_db_session.scalars(select(RivalProductSnapshot)).all()
    simulations = seeded_db_session.scalars(select(SimulationRun)).all()

    assert len(workspaces) == 4
    assert len(skus) == 17
    assert len(rivals) == 14
    assert len(snapshots) == 60
    assert len(simulations) == 17

    for ws in workspaces:
        WorkspaceOut.model_validate(ws)
    for sku in skus:
        SKUOut.model_validate(sku)
    for rival in rivals:
        RivalOut.model_validate(rival)
    for snap in snapshots:
        RivalSnapshotOut.model_validate(snap)
    for sim in simulations:
        SimulationOut.model_validate(sim)

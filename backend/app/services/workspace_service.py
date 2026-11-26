from __future__ import annotations

import math
import re
from typing import Sequence

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.models import (
    ProductSKU,
    RivalProductSnapshot,
    RivalStore,
    SimulationRun,
    Workspace,
    utc_now,
)
from app.db.session import begin_sqlite_write
from app.engine.profit_guard import (
    compute_cent_min_price,
    compute_gross_margin,
    compute_min_price,
)
from app.engine.strategist import simulate_sku_equilibrium
from app.engine.types import (
    RIVAL_PROFILES,
    RivalSimInput,
    SimulationResult,
    SkuSimInput,
)
from app.schemas.rival import (
    BeliefWeights,
    RivalOut,
    RivalSnapshotOut,
    RivalSyncDiagnostic,
)
from app.schemas.simulation import SimulationOut
from app.schemas.sku import SKUApproveRequest, SKUOut, SKUUpdate
from app.schemas.workspace import (
    WorkspaceCreate,
    WorkspaceDetailResponse,
    WorkspaceKPIs,
    WorkspaceOut,
    WorkspaceSummary,
)
from app.services.market_watcher import normalize_store_url, sync_workspace_rivals

_NON_NULLABLE_SKU_UPDATE_FIELDS = (
    "title",
    "variant_title",
    "price",
    "cogs",
    "min_margin_floor",
    "monthly_baseline_units",
    "bundle_cost",
    "bundle_perceived_value",
)


def resolve_workspace(db: Session, id_or_slug: int | str) -> Workspace:
    """Resolve a Workspace by numeric ID or string slug; raise 404 if missing."""
    ws: Workspace | None = None
    if isinstance(id_or_slug, int):
        ws = db.get(Workspace, id_or_slug)
    else:
        raw = str(id_or_slug).strip()
        if raw:
            ws = db.scalar(select(Workspace).where(Workspace.slug == raw))
        if ws is None and raw.isdigit():
            ws = db.get(Workspace, int(raw))

    if ws is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Workspace '{id_or_slug}' not found.",
        )
    return ws


def generate_unique_slug(
    db: Session,
    name: str,
    requested_slug: str | None = None,
) -> str:
    """Generate a unique URL-safe slug, auto-disambiguating collisions with -2, -3, ..."""
    source = (requested_slug or name or "").strip().lower()
    base = re.sub(r"[^a-z0-9]+", "-", source).strip("-")
    if not base:
        base = "workspace"
    if requested_slug is None and base.isdigit():
        base = f"ws-{base}"
    base = base[:100].rstrip("-") or "workspace"

    existing_slugs = set(
        db.scalars(
            select(Workspace.slug).where(Workspace.slug.like(f"{base}%"))
        ).all()
    )
    if base not in existing_slugs:
        return base

    suffix = 2
    while True:
        candidate = f"{base[:100]}-{suffix}"
        if candidate not in existing_slugs:
            return candidate
        suffix += 1


def _safe_belief_dict(raw_weights: dict[str, float] | None) -> dict[str, float] | None:
    if not isinstance(raw_weights, dict) or not raw_weights:
        return None
    cleaned: dict[str, float] = {}
    for profile in RIVAL_PROFILES:
        val = raw_weights.get(profile, 0.0)
        try:
            fval = float(val)
            if not math.isfinite(fval) or fval < 0.0:
                return None
            cleaned[profile] = fval
        except (TypeError, ValueError):
            return None
    if sum(cleaned.values()) <= 0.0:
        return None
    return cleaned


def _latest_matched_snapshots_for_sku(
    db: Session,
    workspace_id: int,
    sku_id: int,
) -> list[tuple[RivalProductSnapshot, RivalStore]]:
    rows = db.execute(
        select(RivalProductSnapshot, RivalStore)
        .join(RivalStore, RivalProductSnapshot.rival_store_id == RivalStore.id)
        .where(
            RivalStore.workspace_id == workspace_id,
            RivalProductSnapshot.matched_sku_id == sku_id,
        )
        .order_by(
            RivalProductSnapshot.captured_at.desc(),
            RivalProductSnapshot.id.desc(),
        )
    ).all()

    seen_rivals: set[int] = set()
    latest: list[tuple[RivalProductSnapshot, RivalStore]] = []
    for snap, rival in rows:
        if rival.id in seen_rivals:
            continue
        seen_rivals.add(rival.id)
        latest.append((snap, rival))
    latest.sort(key=lambda pair: pair[1].id)
    return latest


def simulate_single_sku(
    db: Session,
    ws: Workspace,
    sku: ProductSKU,
    *,
    rounds: int = 50,
    what_if_discount_pct: float = 0.0,
    simulate_rival_stockout: bool = False,
    persist: bool = True,
) -> tuple[SimulationResult, SimulationRun | None]:
    """Run Agents 2-5 equilibrium simulation for a single SKU (always calibrating via market_volume=None)."""
    latest_offers = _latest_matched_snapshots_for_sku(db, ws.id, sku.id)

    rival_inputs: list[RivalSimInput] = []
    for snap, rival in latest_offers:
        rival_inputs.append(
            RivalSimInput(
                rival_id=rival.id,
                name=rival.name,
                current_price=snap.price,
                belief_weights=_safe_belief_dict(rival.belief_weights_json),
                profile_type=rival.profile_type,  # type: ignore[arg-type]
                compare_at_price=snap.compare_at_price,
                previous_price=snap.previous_price,
                discount_pct=snap.discount_pct,
                available=snap.available,
            )
        )

    sku_input = SkuSimInput(
        sku=sku.sku,
        title=sku.title,
        price=sku.price,
        cogs=sku.cogs,
        min_margin_floor=sku.min_margin_floor,
        monthly_baseline_units=sku.monthly_baseline_units,
        bundle_name=sku.bundle_name,
        bundle_cost=sku.bundle_cost,
        bundle_perceived_value=sku.bundle_perceived_value,
        price_sensitive_share=ws.price_sensitive_share,
        market_volume=None,
        sku_id=sku.id,
        workspace_id=ws.id,
    )

    sim_result = simulate_sku_equilibrium(
        sku_input=sku_input,
        rivals=rival_inputs,
        rounds=rounds,
        what_if_discount_pct=what_if_discount_pct,
        simulate_rival_stockout=simulate_rival_stockout,
    )

    sim_row: SimulationRun | None = None
    if persist:
        sim_row = SimulationRun(**sim_result.to_db_dict(ws.id, sku.id))
        db.add(sim_row)
        db.flush()

    return sim_result, sim_row


def simulate_workspace_skus(
    db: Session,
    ws: Workspace,
    *,
    skus: Sequence[ProductSKU] | None = None,
    rounds: int = 50,
    what_if_discount_pct: float = 0.0,
) -> list[SimulationRun]:
    """Run and persist simulations for all (or specified) SKUs in a workspace."""
    target_skus = (
        list(skus)
        if skus is not None
        else list(
            db.scalars(
                select(ProductSKU)
                .where(ProductSKU.workspace_id == ws.id)
                .order_by(ProductSKU.id.asc())
            ).all()
        )
    )
    created_runs: list[SimulationRun] = []
    for sku in target_skus:
        _res, run_row = simulate_single_sku(
            db,
            ws,
            sku,
            rounds=rounds,
            what_if_discount_pct=what_if_discount_pct,
            persist=True,
        )
        if run_row is not None:
            created_runs.append(run_row)
    return created_runs


def compute_workspace_kpis(sku_outs: Sequence[SKUOut]) -> WorkspaceKPIs:
    """Compute Executive KPI Bar metrics from hydrated SKUOut objects."""
    total_skus = len(sku_outs)
    approved_skus = sum(1 for s in sku_outs if s.approval_status == "approved")
    stockout_alerts = sum(
        1 for s in sku_outs for o in s.rival_offers if not o.available
    )
    upside = round(
        sum(
            s.latest_simulation.projected_30d_upside
            for s in sku_outs
            if s.latest_simulation is not None
        ),
        2,
    )
    underpriced = sum(
        1
        for s in sku_outs
        if (s.price + 1e-6 < (s.min_safe_price or 0.0))
        or (
            s.latest_simulation is not None
            and s.latest_simulation.recommended_price > s.price + 0.01
        )
    )
    risk_scores = [
        s.latest_simulation.price_war_risk_score
        for s in sku_outs
        if s.latest_simulation is not None
    ]
    avg_risk = round(sum(risk_scores) / len(risk_scores), 1) if risk_scores else 0.0
    avg_risk = max(0.0, min(100.0, avg_risk))

    return WorkspaceKPIs(
        projected_30d_margin_upside=upside,
        underpriced_skus_count=underpriced,
        active_stockout_alerts_count=stockout_alerts,
        price_war_risk_score=avg_risk,
        approved_skus_count=approved_skus,
        total_skus_count=total_skus,
    )


def build_workspace_detail(
    db: Session,
    ws: Workspace,
    sync_diagnostics: Sequence[RivalSyncDiagnostic] | None = None,
) -> WorkspaceDetailResponse:
    """Hydrate complete WorkspaceDetailResponse from DB rows."""
    skus = list(
        db.scalars(
            select(ProductSKU)
            .where(ProductSKU.workspace_id == ws.id)
            .order_by(ProductSKU.id.asc())
        ).all()
    )
    rivals = list(
        db.scalars(
            select(RivalStore)
            .where(RivalStore.workspace_id == ws.id)
            .order_by(RivalStore.id.asc())
        ).all()
    )
    rival_map = {r.id: r for r in rivals}

    # Latest simulation per SKU (bounded to rn == 1 in SQL to prevent history bloat)
    ranked_sims = (
        select(
            SimulationRun.id.label("sim_id"),
            func.row_number()
            .over(
                partition_by=(SimulationRun.workspace_id, SimulationRun.sku_id),
                order_by=(SimulationRun.created_at.desc(), SimulationRun.id.desc()),
            )
            .label("rn"),
        )
        .where(SimulationRun.workspace_id == ws.id)
        .subquery()
    )
    sim_rows = list(
        db.scalars(
            select(SimulationRun)
            .join(ranked_sims, SimulationRun.id == ranked_sims.c.sim_id)
            .where(ranked_sims.c.rn == 1)
        ).all()
    )
    latest_sim_by_sku: dict[int, SimulationRun] = {
        sim_row.sku_id: sim_row for sim_row in sim_rows
    }

    # Latest matched snapshot per (rival_store_id, matched_sku_id) (bounded to rn == 1 in SQL)
    rival_ids = [r.id for r in rivals]
    latest_snap_map: dict[tuple[int, int], RivalProductSnapshot] = {}
    if rival_ids:
        ranked_snaps = (
            select(
                RivalProductSnapshot.id.label("snap_id"),
                func.row_number()
                .over(
                    partition_by=(
                        RivalProductSnapshot.rival_store_id,
                        RivalProductSnapshot.matched_sku_id,
                    ),
                    order_by=(
                        RivalProductSnapshot.captured_at.desc(),
                        RivalProductSnapshot.id.desc(),
                    ),
                )
                .label("rn"),
            )
            .where(
                RivalProductSnapshot.rival_store_id.in_(rival_ids),
                RivalProductSnapshot.matched_sku_id.is_not(None),
            )
            .subquery()
        )
        snap_rows = list(
            db.scalars(
                select(RivalProductSnapshot)
                .join(ranked_snaps, RivalProductSnapshot.id == ranked_snaps.c.snap_id)
                .where(ranked_snaps.c.rn == 1)
            ).all()
        )
        for snap in snap_rows:
            if snap.matched_sku_id is None:
                continue
            key = (snap.rival_store_id, snap.matched_sku_id)
            latest_snap_map[key] = snap

    snaps_by_sku: dict[int, list[RivalSnapshotOut]] = {}
    snaps_by_rival: dict[int, list[RivalProductSnapshot]] = {r.id: [] for r in rivals}
    for (rival_id, sku_id), snap in sorted(
        latest_snap_map.items(), key=lambda item: (item[0][1], item[0][0])
    ):
        rival_obj = rival_map.get(rival_id)
        if rival_obj is None:
            continue
        snaps_by_rival[rival_id].append(snap)
        snap_out = RivalSnapshotOut(
            id=snap.id,
            rival_store_id=snap.rival_store_id,
            rival_name=rival_obj.name,
            rival_profile_type=rival_obj.profile_type,  # type: ignore[arg-type]
            matched_sku_id=snap.matched_sku_id,
            external_product_id=snap.external_product_id,
            external_variant_id=snap.external_variant_id,
            external_sku=snap.external_sku,
            title=snap.title,
            price=snap.price,
            compare_at_price=snap.compare_at_price,
            discount_pct=snap.discount_pct,
            previous_price=snap.previous_price,
            price_drop_detected=snap.price_drop_detected,
            available=snap.available,
            captured_at=snap.captured_at,
        )
        snaps_by_sku.setdefault(sku_id, []).append(snap_out)

    rival_outs: list[RivalOut] = []
    for rival in rivals:
        r_snaps = snaps_by_rival.get(rival.id, [])
        safe_weights = _safe_belief_dict(rival.belief_weights_json) or {
            "aggressive_undercutter": 0.33,
            "tit_for_tat": 0.34,
            "steady_premium": 0.33,
        }
        rival_outs.append(
            RivalOut(
                id=rival.id,
                workspace_id=rival.workspace_id,
                name=rival.name,
                store_url=rival.store_url,
                profile_type=rival.profile_type,  # type: ignore[arg-type]
                belief_weights=BeliefWeights.model_validate(safe_weights),
                last_sync_at=rival.last_sync_at,
                last_sync_status=rival.last_sync_status,  # type: ignore[arg-type]
                last_sync_error=rival.last_sync_error,
                matched_snapshot_count=len(r_snaps),
                active_promo_count=sum(
                    1 for s in r_snaps if s.discount_pct > 0.0 or s.price_drop_detected
                ),
                stockout_count=sum(1 for s in r_snaps if not s.available),
            )
        )

    sku_outs: list[SKUOut] = []
    for sku in skus:
        sim_row = latest_sim_by_sku.get(sku.id)
        sim_out = (
            SimulationOut.model_validate(sim_row) if sim_row is not None else None
        )
        sku_outs.append(
            SKUOut(
                id=sku.id,
                workspace_id=sku.workspace_id,
                sku=sku.sku,
                title=sku.title,
                variant_title=sku.variant_title,
                price=sku.price,
                compare_at_price=sku.compare_at_price,
                cogs=sku.cogs,
                min_margin_floor=sku.min_margin_floor,
                monthly_baseline_units=sku.monthly_baseline_units,
                bundle_name=sku.bundle_name,
                bundle_cost=sku.bundle_cost,
                bundle_perceived_value=sku.bundle_perceived_value,
                approval_status=sku.approval_status,  # type: ignore[arg-type]
                approved_price=sku.approved_price,
                approved_strategy=sku.approved_strategy,  # type: ignore[arg-type]
                approved_at=sku.approved_at,
                updated_at=sku.updated_at,
                rival_offers=snaps_by_sku.get(sku.id, []),
                latest_simulation=sim_out,
            )
        )

    kpis = compute_workspace_kpis(sku_outs)
    return WorkspaceDetailResponse(
        workspace=WorkspaceOut.model_validate(ws),
        kpis=kpis,
        rivals=rival_outs,
        skus=sku_outs,
        sync_diagnostics=list(sync_diagnostics) if sync_diagnostics else [],
    )


def list_workspaces_summary(db: Session) -> list[WorkspaceSummary]:
    """Return all workspaces ordered by Workspace.id ASC with O(1) bulk-computed KPIs."""
    workspaces = list(
        db.scalars(select(Workspace).order_by(Workspace.id.asc())).all()
    )
    if not workspaces:
        return []

    # 1. Scalar SKU fields in id ASC order (preserves exact Python float summation order)
    sku_rows = db.execute(
        select(
            ProductSKU.id,
            ProductSKU.workspace_id,
            ProductSKU.price,
            ProductSKU.cogs,
            ProductSKU.min_margin_floor,
            ProductSKU.approval_status,
        ).order_by(ProductSKU.id.asc())
    ).all()

    skus_by_ws: dict[int, list[tuple[int, float, float, float, str]]] = {}
    sku_ws_map: dict[int, int] = {}
    for sku_id, ws_id, price, cogs, min_margin_floor, approval_status in sku_rows:
        skus_by_ws.setdefault(ws_id, []).append(
            (sku_id, price, cogs, min_margin_floor, approval_status)
        )
        sku_ws_map[sku_id] = ws_id

    # 2. Rival counts per workspace
    rival_count_by_ws: dict[int, int] = {
        ws_id: int(cnt)
        for ws_id, cnt in db.execute(
            select(RivalStore.workspace_id, func.count(RivalStore.id)).group_by(
                RivalStore.workspace_id
            )
        ).all()
    }

    # 3. Latest SimulationRun scalar fields per (workspace_id, sku_id) — NO JSON blobs
    ranked_sims = (
        select(
            SimulationRun.workspace_id.label("workspace_id"),
            SimulationRun.sku_id.label("sku_id"),
            SimulationRun.recommended_price.label("recommended_price"),
            SimulationRun.projected_30d_upside.label("projected_30d_upside"),
            SimulationRun.price_war_risk_score.label("price_war_risk_score"),
            func.row_number()
            .over(
                partition_by=(SimulationRun.workspace_id, SimulationRun.sku_id),
                order_by=(SimulationRun.created_at.desc(), SimulationRun.id.desc()),
            )
            .label("rn"),
        ).subquery()
    )
    latest_sim_by_ws_sku: dict[tuple[int, int], tuple[float, float, float]] = {
        (ws_id, sku_id): (rec_price, upside, risk)
        for ws_id, sku_id, rec_price, upside, risk in db.execute(
            select(
                ranked_sims.c.workspace_id,
                ranked_sims.c.sku_id,
                ranked_sims.c.recommended_price,
                ranked_sims.c.projected_30d_upside,
                ranked_sims.c.price_war_risk_score,
            ).where(ranked_sims.c.rn == 1)
        ).all()
    }

    # 4. Latest matched snapshot stockouts per (rival_store_id, matched_sku_id)
    ranked_snaps = (
        select(
            RivalStore.workspace_id.label("workspace_id"),
            RivalProductSnapshot.matched_sku_id.label("matched_sku_id"),
            RivalProductSnapshot.available.label("available"),
            func.row_number()
            .over(
                partition_by=(
                    RivalProductSnapshot.rival_store_id,
                    RivalProductSnapshot.matched_sku_id,
                ),
                order_by=(
                    RivalProductSnapshot.captured_at.desc(),
                    RivalProductSnapshot.id.desc(),
                ),
            )
            .label("rn"),
        )
        .join(RivalStore, RivalProductSnapshot.rival_store_id == RivalStore.id)
        .where(RivalProductSnapshot.matched_sku_id.is_not(None))
        .subquery()
    )
    stockout_count_by_ws: dict[int, int] = {}
    for ws_id, matched_sku_id in db.execute(
        select(ranked_snaps.c.workspace_id, ranked_snaps.c.matched_sku_id).where(
            ranked_snaps.c.rn == 1,
            ranked_snaps.c.available.is_(False),
        )
    ).all():
        if sku_ws_map.get(matched_sku_id) == ws_id:
            stockout_count_by_ws[ws_id] = stockout_count_by_ws.get(ws_id, 0) + 1

    # 5. Assemble WorkspaceSummary in Workspace.id ASC order
    summaries: list[WorkspaceSummary] = []
    for ws in workspaces:
        ws_skus = skus_by_ws.get(ws.id, [])
        total_skus = len(ws_skus)
        approved_skus = 0
        upside_values: list[float] = []
        underpriced = 0
        risk_scores: list[float] = []

        for sku_id, price, cogs, min_margin_floor, approval_status in ws_skus:
            if approval_status == "approved":
                approved_skus += 1
            min_safe_price = compute_cent_min_price(cogs, min_margin_floor)
            sim = latest_sim_by_ws_sku.get((ws.id, sku_id))
            is_underpriced = price + 1e-6 < (min_safe_price or 0.0)
            if sim is not None:
                rec_price, upside, risk = sim
                upside_values.append(upside)
                risk_scores.append(risk)
                if rec_price > price + 0.01:
                    is_underpriced = True
            if is_underpriced:
                underpriced += 1

        total_upside = round(sum(upside_values), 2)
        avg_risk = round(sum(risk_scores) / len(risk_scores), 1) if risk_scores else 0.0
        avg_risk = max(0.0, min(100.0, avg_risk))

        kpis = WorkspaceKPIs(
            projected_30d_margin_upside=total_upside,
            underpriced_skus_count=underpriced,
            active_stockout_alerts_count=stockout_count_by_ws.get(ws.id, 0),
            price_war_risk_score=avg_risk,
            approved_skus_count=approved_skus,
            total_skus_count=total_skus,
        )
        summaries.append(
            WorkspaceSummary(
                id=ws.id,
                slug=ws.slug,
                name=ws.name,
                vertical=ws.vertical,
                store_url=ws.store_url,
                currency=ws.currency,
                sku_count=total_skus,
                rival_count=rival_count_by_ws.get(ws.id, 0),
                kpis=kpis,
                created_at=ws.created_at,
                updated_at=ws.updated_at,
            )
        )
    return summaries


def create_workspace(db: Session, payload: WorkspaceCreate) -> WorkspaceDetailResponse:
    """Create a new workspace atomically with SKUs, rivals, initial Market Watcher sync, and 50-round simulations."""
    begin_sqlite_write(db)
    seen_sku_codes: set[str] = set()
    for sku_item in payload.skus:
        code = sku_item.sku.strip()
        if code in seen_sku_codes:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Duplicate SKU code in onboarding payload: '{code}'",
            )
        seen_sku_codes.add(code)

    slug = generate_unique_slug(db, payload.name, payload.slug)
    clean_store_url = (
        payload.store_url.strip()
        if payload.store_url and payload.store_url.strip()
        else None
    )
    now = utc_now()

    ws = Workspace(
        slug=slug,
        name=payload.name,
        vertical=payload.vertical,
        store_url=clean_store_url,
        currency=payload.currency.upper(),
        monthly_market_volume=payload.monthly_market_volume,
        price_sensitive_share=payload.price_sensitive_share,
        created_at=now,
        updated_at=now,
    )
    db.add(ws)
    db.flush()

    for sku_item in payload.skus:
        db.add(
            ProductSKU(
                workspace_id=ws.id,
                sku=sku_item.sku,
                title=sku_item.title,
                variant_title=sku_item.variant_title,
                price=sku_item.price,
                compare_at_price=sku_item.compare_at_price,
                cogs=sku_item.cogs,
                min_margin_floor=sku_item.min_margin_floor,
                monthly_baseline_units=sku_item.monthly_baseline_units,
                bundle_name=sku_item.bundle_name,
                bundle_cost=sku_item.bundle_cost,
                bundle_perceived_value=sku_item.bundle_perceived_value,
                approval_status="pending",
                updated_at=now,
            )
        )

    for rival_item in payload.rivals:
        if rival_item.profile_type is not None:
            profile_type = rival_item.profile_type
            weights = {
                p: (0.80 if p == profile_type else 0.10)
                for p in RIVAL_PROFILES
            }
        else:
            profile_type = "tit_for_tat"
            weights = {
                "aggressive_undercutter": 0.33,
                "tit_for_tat": 0.34,
                "steady_premium": 0.33,
            }

        try:
            norm_url = normalize_store_url(rival_item.store_url)
        except ValueError:
            norm_url = rival_item.store_url.strip()

        db.add(
            RivalStore(
                workspace_id=ws.id,
                name=rival_item.name,
                store_url=norm_url,
                profile_type=profile_type,
                belief_weights_json=weights,
                last_sync_status="seeded",
            )
        )

    db.flush()

    diags = sync_workspace_rivals(db, ws) if payload.rivals else []
    simulate_workspace_skus(db, ws)
    db.commit()
    db.refresh(ws)
    return build_workspace_detail(db, ws, sync_diagnostics=diags)


def update_sku_and_resimulate(
    db: Session,
    sku_id: int,
    payload: SKUUpdate,
) -> tuple[SKUOut, WorkspaceKPIs]:
    """Update SKU economics/calibration, reset stale approvals if floor breached, and re-simulate."""
    begin_sqlite_write(db)
    sku = db.get(ProductSKU, sku_id)
    if sku is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"SKU {sku_id} not found.",
        )

    updates = payload.model_dump(exclude_unset=True)
    for field in _NON_NULLABLE_SKU_UPDATE_FIELDS:
        if field in updates and updates[field] is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Field '{field}' cannot be null.",
            )

    for field, value in updates.items():
        setattr(sku, field, value)
    sku.updated_at = utc_now()

    inc_cost = (
        sku.bundle_cost if sku.approved_strategy == "hold_plus_bundle" else 0.0
    )
    new_min_safe = compute_cent_min_price(sku.cogs, sku.min_margin_floor, inc_cost)
    if sku.approval_status == "approved" and (
        sku.approved_price is None or sku.approved_price + 1e-6 < new_min_safe
    ):
        sku.approval_status = "pending"
        sku.approved_price = None
        sku.approved_strategy = None
        sku.approved_at = None

    db.flush()

    ws = db.get(Workspace, sku.workspace_id)
    if ws is None:  # pragma: no cover - guarded by FK
        raise HTTPException(status_code=404, detail="Parent workspace not found.")

    simulate_single_sku(db, ws, sku, persist=True)
    db.commit()

    detail = build_workspace_detail(db, ws)
    updated_sku = next(s for s in detail.skus if s.id == sku_id)
    return updated_sku, detail.kpis


def approve_sku(
    db: Session,
    sku_id: int,
    payload: SKUApproveRequest,
) -> tuple[SKUOut, WorkspaceKPIs]:
    """Approve, dismiss, or reset a SKU recommendation with strict Profit Guard enforcement."""
    begin_sqlite_write(db)
    sku = db.get(ProductSKU, sku_id)
    if sku is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"SKU {sku_id} not found.",
        )

    now = utc_now()

    if payload.status == "approved":
        latest_sim = db.scalar(
            select(SimulationRun)
            .where(SimulationRun.sku_id == sku.id)
            .order_by(SimulationRun.created_at.desc(), SimulationRun.id.desc())
            .limit(1)
        )
        target_strategy = (
            payload.approved_strategy
            if payload.approved_strategy is not None
            else (
                latest_sim.equilibrium_strategy
                if latest_sim is not None
                else "hold_price"
            )
        )
        inc_cost = sku.bundle_cost if target_strategy == "hold_plus_bundle" else 0.0
        min_safe = compute_cent_min_price(sku.cogs, sku.min_margin_floor, inc_cost)
        raw_min_safe = compute_min_price(sku.cogs, sku.min_margin_floor, inc_cost)
        target_price = (
            payload.approved_price
            if payload.approved_price is not None
            else (latest_sim.recommended_price if latest_sim is not None else None)
        )
        if target_price is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="approved_price is required when no simulation exists for this SKU.",
            )
        rounded_target = round(target_price, 2)
        if (
            target_price + 1e-9 < raw_min_safe
            or rounded_target + 1e-9 < min_safe
            or (
                rounded_target > 0.0
                and compute_gross_margin(rounded_target, sku.cogs, inc_cost) + 1e-12
                < sku.min_margin_floor
            )
        ):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=(
                    f"Profit Guard blocked approval: ${target_price:.2f} is below "
                    f"minimum safe price ${min_safe:.2f} "
                    f"(COGS=${sku.cogs:.2f}, inc=${inc_cost:.2f}, floor={sku.min_margin_floor * 100:.1f}%)."
                ),
            )
        sku.approval_status = "approved"
        sku.approved_price = rounded_target
        sku.approved_strategy = target_strategy
        sku.approved_at = now
    else:
        sku.approval_status = payload.status
        sku.approved_price = None
        sku.approved_strategy = None
        sku.approved_at = None

    sku.updated_at = now
    db.commit()

    ws = db.get(Workspace, sku.workspace_id)
    if ws is None:  # pragma: no cover - guarded by FK
        raise HTTPException(status_code=404, detail="Parent workspace not found.")

    detail = build_workspace_detail(db, ws)
    updated_sku = next(s for s in detail.skus if s.id == sku_id)
    return updated_sku, detail.kpis

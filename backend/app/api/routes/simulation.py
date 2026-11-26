from __future__ import annotations

from fastapi import APIRouter, Body, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.db.models import ProductSKU, Workspace
from app.db.session import begin_sqlite_write, get_db
from app.schemas.simulation import (
    SimulationOut,
    WhatIfRequest,
    WorkspaceSimulateRequest,
)
from app.schemas.workspace import WorkspaceDetailResponse
from app.services.workspace_service import (
    build_workspace_detail,
    resolve_workspace,
    simulate_single_sku,
    simulate_workspace_skus,
)

router = APIRouter(tags=["simulation"])


@router.post(
    "/workspaces/{workspace_id}/simulate",
    response_model=WorkspaceDetailResponse,
)
def post_simulate_workspace(
    workspace_id: str,
    payload: WorkspaceSimulateRequest = Body(default_factory=WorkspaceSimulateRequest),
    db: Session = Depends(get_db),
) -> WorkspaceDetailResponse:
    begin_sqlite_write(db)
    ws = resolve_workspace(db, workspace_id)
    simulate_workspace_skus(
        db,
        ws,
        rounds=payload.rounds,
        what_if_discount_pct=payload.what_if_discount_pct,
    )
    db.commit()
    return build_workspace_detail(db, ws)


@router.post("/skus/{sku_id}/what-if", response_model=SimulationOut)
def post_sku_what_if(
    sku_id: int,
    payload: WhatIfRequest,
    db: Session = Depends(get_db),
) -> SimulationOut:
    if payload.persist:
        begin_sqlite_write(db)
    sku = db.get(ProductSKU, sku_id)
    if sku is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"SKU {sku_id} not found.",
        )
    ws = db.get(Workspace, sku.workspace_id)
    if ws is None:  # pragma: no cover - guarded by FK
        raise HTTPException(status_code=404, detail="Workspace not found.")

    sim_result, sim_row = simulate_single_sku(
        db,
        ws,
        sku,
        rounds=payload.rounds,
        what_if_discount_pct=payload.what_if_discount_pct,
        simulate_rival_stockout=payload.simulate_rival_stockout,
        persist=payload.persist,
    )
    if payload.persist and sim_row is not None:
        db.commit()
        return SimulationOut.model_validate(sim_row)

    return sim_result.to_simulation_out(ws.id, sku.id)

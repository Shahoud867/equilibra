from __future__ import annotations

from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends
from pydantic import ConfigDict, Field
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.rival import RivalSnapshotOut
from app.schemas.simulation import EquilibriumStrategy, SimulationOut
from app.schemas.sku import ApprovalStatus, SKUApproveRequest, SKUOut, SKUUpdate
from app.schemas.workspace import SKUActionResponse, WorkspaceKPIs
from app.services.workspace_service import approve_sku, update_sku_and_resimulate

router = APIRouter(tags=["skus"])


class SKUActionCompatResponse(SKUActionResponse):
    """Dual-shape response exposing both {sku, kpis} (frontend) and top-level SKUOut fields (e2e_suite)."""

    model_config = ConfigDict(allow_inf_nan=False)

    id: int
    workspace_id: int
    title: str
    variant_title: str
    price: float
    compare_at_price: Optional[float] = None
    cogs: float
    min_margin_floor: float
    monthly_baseline_units: int
    bundle_name: Optional[str] = None
    bundle_cost: float
    bundle_perceived_value: float
    approval_status: ApprovalStatus = "pending"
    approved_price: Optional[float] = None
    approved_strategy: Optional[EquilibriumStrategy] = None
    approved_at: Optional[datetime] = None
    updated_at: datetime
    min_safe_price: Optional[float] = None
    current_gross_margin_pct: Optional[float] = None
    rival_offers: list[RivalSnapshotOut] = Field(default_factory=list)
    latest_simulation: Optional[SimulationOut] = None


def _to_compat_response(
    sku_out: SKUOut,
    kpis: WorkspaceKPIs,
) -> SKUActionCompatResponse:
    flat = sku_out.model_dump()
    flat.pop("sku", None)
    return SKUActionCompatResponse(sku=sku_out, kpis=kpis, **flat)


@router.patch("/skus/{sku_id}", response_model=SKUActionCompatResponse)
def patch_sku(
    sku_id: int,
    payload: SKUUpdate,
    db: Session = Depends(get_db),
) -> SKUActionCompatResponse:
    sku_out, kpis = update_sku_and_resimulate(db, sku_id, payload)
    return _to_compat_response(sku_out, kpis)


@router.post("/skus/{sku_id}/approve", response_model=SKUActionCompatResponse)
def post_approve_sku(
    sku_id: int,
    payload: SKUApproveRequest,
    db: Session = Depends(get_db),
) -> SKUActionCompatResponse:
    sku_out, kpis = approve_sku(db, sku_id, payload)
    return _to_compat_response(sku_out, kpis)

from __future__ import annotations

from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .rival import RivalCreate, RivalOut, RivalSyncDiagnostic
from .simulation import EquilibriumStrategy
from .sku import SKUCreate, SKUImportError, SKUOut


def _reject_boolean(v: object) -> object:
    if isinstance(v, bool):
        raise ValueError("Numeric field cannot be a boolean")
    return v


class HealthResponse(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    status: Literal["ok", "degraded", "error"]
    database: str


class WorkspaceKPIs(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    projected_30d_margin_upside: float
    underpriced_skus_count: int = Field(ge=0)
    active_stockout_alerts_count: int = Field(ge=0)
    price_war_risk_score: float = Field(ge=0.0, le=100.0)
    approved_skus_count: int = Field(ge=0)
    total_skus_count: int = Field(ge=0)


class WorkspaceCreate(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    name: str = Field(min_length=1, max_length=200)
    slug: Optional[str] = Field(default=None, min_length=1, max_length=120)
    vertical: str = Field(min_length=1, max_length=80)
    store_url: Optional[str] = Field(default=None, max_length=300)
    currency: str = Field(default="USD", min_length=1, max_length=8)
    monthly_market_volume: int = Field(default=2500, gt=0)
    price_sensitive_share: float = Field(default=0.62, ge=0.0, le=1.0)
    skus: list[SKUCreate] = Field(default_factory=list)
    rivals: list[RivalCreate] = Field(default_factory=list)

    @field_validator("monthly_market_volume", "price_sensitive_share", mode="before")
    @classmethod
    def reject_bool_numbers(cls, v: object) -> object:
        return _reject_boolean(v)

    @field_validator("name", "slug", "vertical", "currency", mode="before")
    @classmethod
    def strip_required(cls, v: object) -> object:
        if v is None:
            return None
        if isinstance(v, str):
            v = v.strip()
            if not v:
                raise ValueError("Field cannot be blank")
        return v


class WorkspaceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True, allow_inf_nan=False)

    id: int
    slug: str
    name: str
    vertical: str
    store_url: Optional[str] = None
    currency: str
    monthly_market_volume: int
    price_sensitive_share: float
    created_at: datetime
    updated_at: datetime


class WorkspaceSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True, allow_inf_nan=False)

    id: int
    slug: str
    name: str
    vertical: str
    store_url: Optional[str] = None
    currency: str
    sku_count: int = Field(ge=0)
    rival_count: int = Field(ge=0)
    kpis: WorkspaceKPIs
    created_at: datetime
    updated_at: datetime


class WorkspaceDetailResponse(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    workspace: WorkspaceOut
    kpis: WorkspaceKPIs
    rivals: list[RivalOut]
    skus: list[SKUOut]
    sync_diagnostics: list[RivalSyncDiagnostic] = Field(default_factory=list)


class RivalSyncResponse(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    sync_diagnostics: list[RivalSyncDiagnostic]
    workspace: WorkspaceDetailResponse


class SKUImportResponse(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    imported_count: int = Field(ge=0)
    created_count: int = Field(ge=0)
    updated_count: int = Field(ge=0)
    errors: list[SKUImportError] = Field(default_factory=list)
    workspace: WorkspaceDetailResponse


class SKUActionResponse(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    sku: SKUOut
    kpis: WorkspaceKPIs


class PlaybookSKUItem(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    sku: str
    title: str
    variant_title: str
    current_price: float
    cogs: float
    min_margin_floor: float
    min_safe_price: float
    recommended_price: float
    approved_price: Optional[float] = None
    effective_price: float
    equilibrium_strategy: EquilibriumStrategy
    approval_status: str
    projected_30d_profit: float
    projected_30d_upside: float
    rival_lowest_price: Optional[float] = None
    rival_stockout_count: int = Field(ge=0)
    why_behind_move: str


class PlaybookJSONResponse(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    workspace_slug: str
    workspace_name: str
    currency: str
    exported_at: datetime
    scope: Literal["all", "approved"]
    kpis: WorkspaceKPIs
    items: list[PlaybookSKUItem]


class PreviewResponse(WorkspaceDetailResponse):
    model_config = ConfigDict(allow_inf_nan=False)

    preview_mode: bool = True
    generated_at: datetime

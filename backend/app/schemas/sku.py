from __future__ import annotations

from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.engine.profit_guard import compute_cent_min_price

from .rival import RivalSnapshotOut
from .simulation import EquilibriumStrategy, SimulationOut

ApprovalStatus = Literal["pending", "approved", "dismissed"]


def _reject_boolean(v: object) -> object:
    if isinstance(v, bool):
        raise ValueError("Numeric field cannot be a boolean")
    return v


class SKUCreate(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    sku: str = Field(min_length=1, max_length=120)
    title: str = Field(min_length=1, max_length=255)
    variant_title: str = Field(default="Default", min_length=1, max_length=255)
    price: float = Field(gt=0.0)
    compare_at_price: Optional[float] = Field(default=None, gt=0.0)
    cogs: float = Field(ge=0.0)
    min_margin_floor: float = Field(default=0.35, ge=0.0, lt=1.0)
    monthly_baseline_units: int = Field(default=180, ge=0)
    bundle_name: Optional[str] = Field(default=None, max_length=255)
    bundle_cost: float = Field(default=0.0, ge=0.0)
    bundle_perceived_value: float = Field(default=0.0, ge=0.0)

    @field_validator(
        "price",
        "compare_at_price",
        "cogs",
        "min_margin_floor",
        "monthly_baseline_units",
        "bundle_cost",
        "bundle_perceived_value",
        mode="before",
    )
    @classmethod
    def reject_bool_numbers(cls, v: object) -> object:
        return _reject_boolean(v)

    @field_validator("sku", "title", "variant_title", mode="before")
    @classmethod
    def strip_non_empty(cls, v: object) -> object:
        if isinstance(v, str):
            v = v.strip()
            if not v:
                raise ValueError("Field cannot be blank")
        return v

    @field_validator("bundle_name", mode="before")
    @classmethod
    def strip_optional_bundle_name(cls, v: object) -> object:
        if v is None:
            return None
        if isinstance(v, str):
            v = v.strip()
            if not v:
                return None
        return v


class SKUUpdate(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    title: Optional[str] = Field(default=None, min_length=1, max_length=255)
    variant_title: Optional[str] = Field(default=None, min_length=1, max_length=255)
    price: Optional[float] = Field(default=None, gt=0.0)
    compare_at_price: Optional[float] = Field(default=None, gt=0.0)
    cogs: Optional[float] = Field(default=None, ge=0.0)
    min_margin_floor: Optional[float] = Field(default=None, ge=0.0, lt=1.0)
    monthly_baseline_units: Optional[int] = Field(default=None, ge=0)
    bundle_name: Optional[str] = Field(default=None, max_length=255)
    bundle_cost: Optional[float] = Field(default=None, ge=0.0)
    bundle_perceived_value: Optional[float] = Field(default=None, ge=0.0)

    @field_validator(
        "price",
        "compare_at_price",
        "cogs",
        "min_margin_floor",
        "monthly_baseline_units",
        "bundle_cost",
        "bundle_perceived_value",
        mode="before",
    )
    @classmethod
    def reject_bool_numbers(cls, v: object) -> object:
        return _reject_boolean(v)

    @field_validator("title", "variant_title", mode="before")
    @classmethod
    def strip_non_empty(cls, v: object) -> object:
        if v is None:
            return None
        if isinstance(v, str):
            v = v.strip()
            if not v:
                raise ValueError("Field cannot be blank")
        return v

    @field_validator("bundle_name", mode="before")
    @classmethod
    def strip_optional_bundle_name(cls, v: object) -> object:
        if v is None:
            return None
        if isinstance(v, str):
            v = v.strip()
            if not v:
                return None
        return v


class SKUApproveRequest(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    status: ApprovalStatus
    approved_price: Optional[float] = Field(default=None, gt=0.0)
    approved_strategy: Optional[EquilibriumStrategy] = None

    @field_validator("approved_price", mode="before")
    @classmethod
    def reject_bool_price(cls, v: object) -> object:
        return _reject_boolean(v)


class SKUOut(BaseModel):
    model_config = ConfigDict(from_attributes=True, allow_inf_nan=False)

    id: int
    workspace_id: int
    sku: str
    title: str
    variant_title: str
    price: float = Field(gt=0.0)
    compare_at_price: Optional[float] = None
    cogs: float = Field(ge=0.0)
    min_margin_floor: float = Field(ge=0.0, lt=1.0)
    monthly_baseline_units: int = Field(ge=0)
    bundle_name: Optional[str] = None
    bundle_cost: float = Field(ge=0.0)
    bundle_perceived_value: float = Field(ge=0.0)
    approval_status: ApprovalStatus = "pending"
    approved_price: Optional[float] = None
    approved_strategy: Optional[EquilibriumStrategy] = None
    approved_at: Optional[datetime] = None
    updated_at: datetime

    # Derived & joined fields (auto-computed if constructed directly from ORM ProductSKU)
    min_safe_price: Optional[float] = None
    current_gross_margin_pct: Optional[float] = None
    rival_offers: list[RivalSnapshotOut] = Field(default_factory=list)
    latest_simulation: Optional[SimulationOut] = None

    @model_validator(mode="after")
    def populate_derived_economics(self) -> SKUOut:
        if self.min_safe_price is None:
            self.min_safe_price = compute_cent_min_price(
                self.cogs, self.min_margin_floor
            )
        if self.current_gross_margin_pct is None:
            self.current_gross_margin_pct = round(
                ((self.price - self.cogs) / self.price) * 100.0, 2
            )
        return self


class SKUImportError(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    row_index: int = Field(ge=0)
    sku: Optional[str] = None
    message: str


class SKUImportRequest(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    format: Literal["csv", "json"] = "json"
    content: Optional[str] = None
    items: Optional[list[SKUCreate]] = None

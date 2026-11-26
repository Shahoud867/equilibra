from __future__ import annotations

from datetime import datetime
from typing import Literal, Optional

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator, model_validator

ProfileType = Literal["aggressive_undercutter", "tit_for_tat", "steady_premium"]
SyncStatus = Literal["seeded", "ok", "fallback", "rate_limited", "error"]


def _reject_boolean(v: object) -> object:
    if isinstance(v, bool):
        raise ValueError("Numeric field cannot be a boolean")
    return v


class BeliefWeights(BaseModel):
    model_config = ConfigDict(from_attributes=True, allow_inf_nan=False)

    aggressive_undercutter: float = Field(default=0.33, ge=0.0, le=1.0)
    tit_for_tat: float = Field(default=0.34, ge=0.0, le=1.0)
    steady_premium: float = Field(default=0.33, ge=0.0, le=1.0)

    @model_validator(mode="after")
    def validate_simplex(self) -> BeliefWeights:
        total = (
            self.aggressive_undercutter
            + self.tit_for_tat
            + self.steady_premium
        )
        if abs(total - 1.0) > 1e-3:
            raise ValueError(
                f"belief_weights must sum to 1.0 (got {total:.4f})"
            )
        return self


class RivalCreate(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    name: str = Field(min_length=1, max_length=200)
    store_url: str = Field(min_length=1, max_length=300)
    profile_type: Optional[ProfileType] = None

    @field_validator("name", "store_url", mode="before")
    @classmethod
    def strip_required(cls, v: object) -> object:
        if isinstance(v, str):
            v = v.strip()
            if not v:
                raise ValueError("Field cannot be blank")
        return v


class RivalSnapshotOut(BaseModel):
    model_config = ConfigDict(from_attributes=True, allow_inf_nan=False)

    id: int
    rival_store_id: int
    rival_name: Optional[str] = None
    rival_profile_type: Optional[ProfileType] = None
    matched_sku_id: Optional[int] = None
    external_product_id: str
    external_variant_id: str
    external_sku: Optional[str] = None
    title: str
    price: float = Field(ge=0.0)
    compare_at_price: Optional[float] = Field(default=None, ge=0.0)
    discount_pct: float = Field(default=0.0, ge=0.0, le=100.0)
    previous_price: Optional[float] = Field(default=None, ge=0.0)
    price_drop_detected: bool = False
    available: bool = True
    captured_at: datetime


class RivalOut(BaseModel):
    model_config = ConfigDict(
        from_attributes=True, populate_by_name=True, allow_inf_nan=False
    )

    id: int
    workspace_id: int
    name: str
    store_url: str
    profile_type: ProfileType
    belief_weights: BeliefWeights = Field(
        validation_alias=AliasChoices("belief_weights", "belief_weights_json")
    )
    last_sync_at: Optional[datetime] = None
    last_sync_status: SyncStatus = "seeded"
    last_sync_error: Optional[str] = None
    matched_snapshot_count: int = Field(default=0, ge=0)
    active_promo_count: int = Field(default=0, ge=0)
    stockout_count: int = Field(default=0, ge=0)


class RivalSyncDiagnostic(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    rival_id: int
    rival_name: str
    store_url: str
    status: SyncStatus
    products_fetched: int = Field(default=0, ge=0)
    snapshots_matched: int = Field(default=0, ge=0)
    promos_detected: int = Field(default=0, ge=0)
    stockouts_detected: int = Field(default=0, ge=0)
    error: Optional[str] = None


class RivalSyncRequest(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    fixtures: Optional[dict[str, dict]] = None
    what_if_discount_pct: float = Field(default=0.0, ge=-60.0, le=60.0)

    @field_validator("what_if_discount_pct", mode="before")
    @classmethod
    def reject_bool_numbers(cls, v: object) -> object:
        return _reject_boolean(v)

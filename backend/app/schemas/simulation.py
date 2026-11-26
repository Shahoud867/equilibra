from __future__ import annotations

from datetime import datetime
from typing import Literal, Optional

from pydantic import (
    AliasChoices,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)


def _reject_boolean(v: object) -> object:
    if isinstance(v, bool):
        raise ValueError("Numeric field cannot be a boolean")
    return v

EquilibriumStrategy = Literal[
    "blind_match_discount",
    "hold_price",
    "hold_plus_bundle",
    "stockout_price_uplift",
]


class StrategyPayoff(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    strategy: EquilibriumStrategy
    label: str
    recommended_price: float = Field(gt=0.0)
    rival_avg_response_price: float = Field(ge=0.0)
    expected_monthly_units: float = Field(ge=0.0)
    projected_30d_revenue: float = Field(ge=0.0)
    projected_30d_profit: float
    profit_vs_baseline_usd: float
    profit_vs_baseline_pct: float
    gross_margin_pct: float
    was_floor_clamped: bool = False
    is_equilibrium: bool = False
    summary: str


class PayoffMatrixPayload(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    match_discount: StrategyPayoff
    hold: StrategyPayoff
    agent_equilibrium: StrategyPayoff
    all_strategies: dict[EquilibriumStrategy, StrategyPayoff]


class StrategyRoundMetrics(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    client_price: float = Field(gt=0.0)
    rival_avg_price: float = Field(ge=0.0)
    client_30d_profit: float


class TrajectoryPoint(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    round: int = Field(ge=1)
    blind_match_discount: StrategyRoundMetrics
    hold_price: StrategyRoundMetrics
    hold_plus_bundle: StrategyRoundMetrics
    stockout_price_uplift: StrategyRoundMetrics
    prices: dict[EquilibriumStrategy, float] = Field(default_factory=dict)
    profits: dict[EquilibriumStrategy, float] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _populate_prices_and_profits(self) -> "TrajectoryPoint":
        if not self.prices:
            self.prices = {
                "blind_match_discount": self.blind_match_discount.client_price,
                "hold_price": self.hold_price.client_price,
                "hold_plus_bundle": self.hold_plus_bundle.client_price,
                "stockout_price_uplift": self.stockout_price_uplift.client_price,
            }
        if not self.profits:
            self.profits = {
                "blind_match_discount": self.blind_match_discount.client_30d_profit,
                "hold_price": self.hold_price.client_30d_profit,
                "hold_plus_bundle": self.hold_plus_bundle.client_30d_profit,
                "stockout_price_uplift": self.stockout_price_uplift.client_30d_profit,
            }
        return self


class TrajectoriesPayload(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    total_rounds: int = Field(ge=50)
    converged_round: int = Field(ge=1)
    rounds: list[TrajectoryPoint] = Field(min_length=50)


class SimulationOut(BaseModel):
    model_config = ConfigDict(
        from_attributes=True, populate_by_name=True, allow_inf_nan=False
    )

    id: Optional[int] = None
    workspace_id: int
    sku_id: int
    what_if_discount_pct: float = Field(default=0.0, ge=-60.0, le=60.0)
    equilibrium_strategy: EquilibriumStrategy
    recommended_price: float = Field(gt=0.0)
    min_safe_price: float = Field(ge=0.0)
    projected_30d_profit: float
    baseline_30d_profit: float
    projected_30d_upside: float
    price_war_risk_score: float = Field(ge=0.0, le=100.0)
    payoff_matrix: PayoffMatrixPayload = Field(
        validation_alias=AliasChoices("payoff_matrix", "payoff_matrix_json")
    )
    trajectories: TrajectoriesPayload = Field(
        validation_alias=AliasChoices("trajectories", "trajectories_json")
    )
    why_behind_move: str = Field(min_length=1)
    created_at: datetime


class WhatIfRequest(BaseModel):
    """Negative values (e.g. -15.0) model hypothetical rival price cuts."""

    model_config = ConfigDict(allow_inf_nan=False)

    what_if_discount_pct: float = Field(default=-15.0, ge=-60.0, le=60.0)
    rounds: int = Field(default=50, ge=50, le=250)
    simulate_rival_stockout: bool = False
    persist: bool = False

    @field_validator("what_if_discount_pct", "rounds", mode="before")
    @classmethod
    def reject_bool_numbers(cls, v: object) -> object:
        return _reject_boolean(v)


class WorkspaceSimulateRequest(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    what_if_discount_pct: float = Field(default=0.0, ge=-60.0, le=60.0)
    rounds: int = Field(default=50, ge=50, le=250)

    @field_validator("what_if_discount_pct", "rounds", mode="before")
    @classmethod
    def reject_bool_numbers(cls, v: object) -> object:
        return _reject_boolean(v)

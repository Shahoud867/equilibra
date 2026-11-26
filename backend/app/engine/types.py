from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Any, Literal, Optional

if TYPE_CHECKING:
    from app.schemas.simulation import SimulationOut

EquilibriumStrategyName = Literal[
    "blind_match_discount",
    "hold_price",
    "hold_plus_bundle",
    "stockout_price_uplift",
]

RivalProfileName = Literal[
    "aggressive_undercutter",
    "tit_for_tat",
    "steady_premium",
]

AGGRESSIVE_UNDERCUTTER: RivalProfileName = "aggressive_undercutter"
TIT_FOR_TAT: RivalProfileName = "tit_for_tat"
STEADY_PREMIUM: RivalProfileName = "steady_premium"

RIVAL_PROFILES: tuple[RivalProfileName, ...] = (
    AGGRESSIVE_UNDERCUTTER,
    TIT_FOR_TAT,
    STEADY_PREMIUM,
)

STRATEGY_ORDER: tuple[EquilibriumStrategyName, ...] = (
    "blind_match_discount",
    "hold_price",
    "hold_plus_bundle",
    "stockout_price_uplift",
)

STRATEGY_LABELS: dict[EquilibriumStrategyName, str] = {
    "blind_match_discount": "Match Discount",
    "hold_price": "Hold Price",
    "hold_plus_bundle": "Hold + Bundle (Nash Eq.)",
    "stockout_price_uplift": "Stockout Price Uplift",
}


@dataclass(frozen=True)
class GuardrailResult:
    guarded_price: float
    min_safe_price: float
    was_clamped: bool
    margin_pct: float
    is_feasible_unclamped: bool
    warning: Optional[str] = None


@dataclass(frozen=True)
class RivalOffer:
    rival_id: int | str = ""
    name: str = ""
    price: float = 0.0
    available: bool = True
    discount_pct: float = 0.0
    profile_type: RivalProfileName = TIT_FOR_TAT
    alpha_rival: float = 0.15


@dataclass(frozen=True)
class SegmentDemand:
    segment: str
    weight: float
    client_share: float
    rival_shares: dict[str, float]
    outside_share: float


@dataclass(frozen=True)
class DemandResult:
    client_share: float
    rival_shares: dict[str, float]
    outside_share: float
    client_units: float
    segment_breakdown: dict[str, SegmentDemand]
    in_stock_rival_count: int
    total_rival_count: int
    scarcity_factor: float

    @property
    def stockout_count(self) -> int:
        return self.total_rival_count - self.in_stock_rival_count

    @property
    def expected_units(self) -> float:
        return self.client_units

    @property
    def price_sensitive_share_component(self) -> float:
        seg = self.segment_breakdown.get("price_sensitive")
        return seg.client_share if seg is not None else 0.0

    @property
    def brand_loyal_share_component(self) -> float:
        seg = self.segment_breakdown.get("brand_loyal")
        return seg.client_share if seg is not None else 0.0


@dataclass(frozen=True)
class SkuSimInput:
    sku: str
    title: str
    price: float
    cogs: float
    min_margin_floor: float = 0.35
    monthly_baseline_units: int = 180
    bundle_name: Optional[str] = None
    bundle_cost: float = 0.0
    bundle_perceived_value: float = 0.0
    price_sensitive_share: float = 0.62
    market_volume: Optional[float] = None
    sku_id: Optional[int] = None
    workspace_id: Optional[int] = None

    @property
    def current_price(self) -> float:
        return self.price


@dataclass(frozen=True)
class RivalSimInput:
    rival_id: int | str
    name: str
    current_price: float
    belief_weights: Optional[dict[str, float]] = None
    profile_type: RivalProfileName = TIT_FOR_TAT
    compare_at_price: Optional[float] = None
    previous_price: Optional[float] = None
    discount_pct: float = 0.0
    available: bool = True
    floor_price: Optional[float] = None


@dataclass(frozen=True)
class StrategyPayoffResult:
    strategy: EquilibriumStrategyName
    label: str
    recommended_price: float
    rival_avg_response_price: float
    expected_monthly_units: float
    projected_30d_revenue: float
    projected_30d_profit: float
    profit_vs_baseline_usd: float
    profit_vs_baseline_pct: float
    gross_margin_pct: float
    was_floor_clamped: bool
    is_equilibrium: bool
    summary: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class StrategyRoundResult:
    client_price: float
    rival_avg_price: float
    client_30d_profit: float

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class TrajectoryPointResult:
    round: int
    blind_match_discount: StrategyRoundResult
    hold_price: StrategyRoundResult
    hold_plus_bundle: StrategyRoundResult
    stockout_price_uplift: StrategyRoundResult

    def to_dict(self) -> dict[str, Any]:
        return {
            "round": self.round,
            "blind_match_discount": self.blind_match_discount.to_dict(),
            "hold_price": self.hold_price.to_dict(),
            "hold_plus_bundle": self.hold_plus_bundle.to_dict(),
            "stockout_price_uplift": self.stockout_price_uplift.to_dict(),
            "prices": {
                "blind_match_discount": self.blind_match_discount.client_price,
                "hold_price": self.hold_price.client_price,
                "hold_plus_bundle": self.hold_plus_bundle.client_price,
                "stockout_price_uplift": self.stockout_price_uplift.client_price,
            },
            "profits": {
                "blind_match_discount": self.blind_match_discount.client_30d_profit,
                "hold_price": self.hold_price.client_30d_profit,
                "hold_plus_bundle": self.hold_plus_bundle.client_30d_profit,
                "stockout_price_uplift": self.stockout_price_uplift.client_30d_profit,
            },
        }


@dataclass(frozen=True)
class SimulationResult:
    what_if_discount_pct: float
    equilibrium_strategy: EquilibriumStrategyName
    recommended_price: float
    min_safe_price: float
    projected_30d_profit: float
    baseline_30d_profit: float
    projected_30d_upside: float
    price_war_risk_score: float
    converged_round: int
    total_rounds: int
    payoff_matrix: dict[str, Any]
    trajectories: dict[str, Any]
    why_behind_move: str
    sku_id: Optional[int] = None
    workspace_id: Optional[int] = None

    def to_db_dict(self, workspace_id: int, sku_id: int) -> dict[str, Any]:
        """Return kwargs matching ORM SimulationRun columns."""
        return {
            "workspace_id": workspace_id,
            "sku_id": sku_id,
            "what_if_discount_pct": self.what_if_discount_pct,
            "equilibrium_strategy": self.equilibrium_strategy,
            "recommended_price": self.recommended_price,
            "min_safe_price": self.min_safe_price,
            "projected_30d_profit": self.projected_30d_profit,
            "baseline_30d_profit": self.baseline_30d_profit,
            "projected_30d_upside": self.projected_30d_upside,
            "price_war_risk_score": self.price_war_risk_score,
            "payoff_matrix_json": self.payoff_matrix,
            "trajectories_json": self.trajectories,
            "why_behind_move": self.why_behind_move,
        }

    def to_simulation_out(
        self,
        workspace_id: int,
        sku_id: int,
        created_at: Optional[datetime] = None,
        sim_id: Optional[int] = None,
    ) -> "SimulationOut":
        """Hydrate a Pydantic SimulationOut payload directly (e.g. transient What-If)."""
        from app.schemas.simulation import SimulationOut

        ts = created_at if created_at is not None else datetime.now(timezone.utc)
        return SimulationOut.model_validate(
            {
                "id": sim_id,
                "workspace_id": workspace_id,
                "sku_id": sku_id,
                "what_if_discount_pct": self.what_if_discount_pct,
                "equilibrium_strategy": self.equilibrium_strategy,
                "recommended_price": self.recommended_price,
                "min_safe_price": self.min_safe_price,
                "projected_30d_profit": self.projected_30d_profit,
                "baseline_30d_profit": self.baseline_30d_profit,
                "projected_30d_upside": self.projected_30d_upside,
                "price_war_risk_score": self.price_war_risk_score,
                "payoff_matrix": self.payoff_matrix,
                "trajectories": self.trajectories,
                "why_behind_move": self.why_behind_move,
                "created_at": ts,
            }
        )

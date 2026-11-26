from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.session import Base


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _default_belief_weights() -> dict[str, float]:
    return {
        "aggressive_undercutter": 0.33,
        "tit_for_tat": 0.34,
        "steady_premium": 0.33,
    }


class Workspace(Base):
    __tablename__ = "workspaces"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    slug: Mapped[str] = mapped_column(String(120), unique=True, index=True, nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    vertical: Mapped[str] = mapped_column(String(80), nullable=False)
    store_url: Mapped[str | None] = mapped_column(String(300), nullable=True)
    currency: Mapped[str] = mapped_column(String(8), nullable=False, default="USD")
    monthly_market_volume: Mapped[int] = mapped_column(Integer, nullable=False, default=2500)
    price_sensitive_share: Mapped[float] = mapped_column(Float, nullable=False, default=0.62)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now
    )

    __table_args__ = (
        CheckConstraint("monthly_market_volume > 0", name="ck_workspaces_market_volume_pos"),
        CheckConstraint(
            "price_sensitive_share >= 0.0 AND price_sensitive_share <= 1.0",
            name="ck_workspaces_price_sensitive_share",
        ),
    )

    skus: Mapped[list["ProductSKU"]] = relationship(
        back_populates="workspace",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )
    rivals: Mapped[list["RivalStore"]] = relationship(
        back_populates="workspace",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )
    simulation_runs: Mapped[list["SimulationRun"]] = relationship(
        back_populates="workspace",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class ProductSKU(Base):
    __tablename__ = "product_skus"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    workspace_id: Mapped[int] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False, index=True
    )
    sku: Mapped[str] = mapped_column(String(120), index=True, nullable=False)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    variant_title: Mapped[str] = mapped_column(String(255), nullable=False, default="Default")
    price: Mapped[float] = mapped_column(Float, nullable=False)
    compare_at_price: Mapped[float | None] = mapped_column(Float, nullable=True)
    cogs: Mapped[float] = mapped_column(Float, nullable=False)
    min_margin_floor: Mapped[float] = mapped_column(Float, nullable=False, default=0.35)
    monthly_baseline_units: Mapped[int] = mapped_column(Integer, nullable=False, default=180)
    bundle_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    bundle_cost: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    bundle_perceived_value: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    approval_status: Mapped[str] = mapped_column(String(32), nullable=False, default="pending")
    approved_price: Mapped[float | None] = mapped_column(Float, nullable=True)
    approved_strategy: Mapped[str | None] = mapped_column(String(64), nullable=True)
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now
    )

    __table_args__ = (
        UniqueConstraint("workspace_id", "sku", name="uq_product_skus_workspace_sku"),
        CheckConstraint("price > 0", name="ck_product_skus_price_pos"),
        CheckConstraint("cogs >= 0", name="ck_product_skus_cogs_nonneg"),
        CheckConstraint(
            "min_margin_floor >= 0.0 AND min_margin_floor < 1.0",
            name="ck_product_skus_margin_floor_range",
        ),
        CheckConstraint("monthly_baseline_units >= 0", name="ck_product_skus_units_nonneg"),
        CheckConstraint("bundle_cost >= 0.0", name="ck_product_skus_bundle_cost_nonneg"),
        CheckConstraint(
            "bundle_perceived_value >= 0.0",
            name="ck_product_skus_bundle_value_nonneg",
        ),
        CheckConstraint(
            "approval_status IN ('pending', 'approved', 'dismissed')",
            name="ck_product_skus_approval_status",
        ),
    )

    workspace: Mapped["Workspace"] = relationship(back_populates="skus")
    rival_snapshots: Mapped[list["RivalProductSnapshot"]] = relationship(
        back_populates="matched_sku",
        passive_deletes=True,
    )
    simulation_runs: Mapped[list["SimulationRun"]] = relationship(
        back_populates="sku",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class RivalStore(Base):
    __tablename__ = "rival_stores"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    workspace_id: Mapped[int] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    store_url: Mapped[str] = mapped_column(String(300), nullable=False)
    profile_type: Mapped[str] = mapped_column(String(64), nullable=False, default="tit_for_tat")
    belief_weights_json: Mapped[dict[str, float]] = mapped_column(
        JSON, nullable=False, default=_default_belief_weights
    )
    last_sync_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_sync_status: Mapped[str] = mapped_column(String(64), nullable=False, default="seeded")
    last_sync_error: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        CheckConstraint(
            "profile_type IN ('aggressive_undercutter', 'tit_for_tat', 'steady_premium')",
            name="ck_rival_stores_profile_type",
        ),
        CheckConstraint(
            "last_sync_status IN ('seeded', 'ok', 'fallback', 'rate_limited', 'error')",
            name="ck_rival_stores_sync_status",
        ),
    )

    workspace: Mapped["Workspace"] = relationship(back_populates="rivals")
    snapshots: Mapped[list["RivalProductSnapshot"]] = relationship(
        back_populates="rival_store",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class RivalProductSnapshot(Base):
    __tablename__ = "rival_product_snapshots"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    rival_store_id: Mapped[int] = mapped_column(
        ForeignKey("rival_stores.id", ondelete="CASCADE"), nullable=False, index=True
    )
    matched_sku_id: Mapped[int | None] = mapped_column(
        ForeignKey("product_skus.id", ondelete="SET NULL"), nullable=True, index=True
    )
    external_product_id: Mapped[str] = mapped_column(String(128), nullable=False)
    external_variant_id: Mapped[str] = mapped_column(String(128), nullable=False)
    external_sku: Mapped[str | None] = mapped_column(String(128), nullable=True, index=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    price: Mapped[float] = mapped_column(Float, nullable=False)
    compare_at_price: Mapped[float | None] = mapped_column(Float, nullable=True)
    discount_pct: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    previous_price: Mapped[float | None] = mapped_column(Float, nullable=True)
    price_drop_detected: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    available: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    captured_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, index=True
    )

    __table_args__ = (
        CheckConstraint("price >= 0.0", name="ck_rival_snapshots_price_nonneg"),
        CheckConstraint(
            "discount_pct >= 0.0 AND discount_pct <= 100.0",
            name="ck_rival_snapshots_discount_range",
        ),
        Index(
            "ix_rival_snapshots_store_variant_captured",
            "rival_store_id",
            "external_variant_id",
            "captured_at",
        ),
    )

    rival_store: Mapped["RivalStore"] = relationship(back_populates="snapshots")
    matched_sku: Mapped["ProductSKU | None"] = relationship(back_populates="rival_snapshots")


class SimulationRun(Base):
    __tablename__ = "simulation_runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    workspace_id: Mapped[int] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False, index=True
    )
    sku_id: Mapped[int] = mapped_column(
        ForeignKey("product_skus.id", ondelete="CASCADE"), nullable=False, index=True
    )
    what_if_discount_pct: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    equilibrium_strategy: Mapped[str] = mapped_column(String(64), nullable=False)
    recommended_price: Mapped[float] = mapped_column(Float, nullable=False)
    min_safe_price: Mapped[float] = mapped_column(Float, nullable=False)
    projected_30d_profit: Mapped[float] = mapped_column(Float, nullable=False)
    baseline_30d_profit: Mapped[float] = mapped_column(Float, nullable=False)
    projected_30d_upside: Mapped[float] = mapped_column(Float, nullable=False)
    price_war_risk_score: Mapped[float] = mapped_column(Float, nullable=False)
    payoff_matrix_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    trajectories_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    why_behind_move: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, index=True
    )

    __table_args__ = (
        CheckConstraint(
            "equilibrium_strategy IN ('blind_match_discount', 'hold_price', 'hold_plus_bundle', 'stockout_price_uplift')",
            name="ck_simulation_runs_strategy",
        ),
        CheckConstraint(
            "price_war_risk_score >= 0.0 AND price_war_risk_score <= 100.0",
            name="ck_simulation_runs_risk_score",
        ),
        Index(
            "ix_simulation_runs_workspace_sku_created",
            "workspace_id",
            "sku_id",
            "created_at",
        ),
    )

    workspace: Mapped["Workspace"] = relationship(back_populates="simulation_runs")
    sku: Mapped["ProductSKU"] = relationship(back_populates="simulation_runs")

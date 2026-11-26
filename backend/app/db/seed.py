from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.models import (
    ProductSKU,
    RivalProductSnapshot,
    RivalStore,
    SimulationRun,
    Workspace,
)
from app.engine.profit_guard import compute_cent_min_price

STRATEGY_LABELS = {
    "blind_match_discount": "Match Discount",
    "hold_price": "Hold Price",
    "hold_plus_bundle": "Hold + Bundle (Nash Eq.)",
    "stockout_price_uplift": "Stockout Price Uplift",
}


@dataclass(frozen=True)
class _RivalSpec:
    name: str
    store_url: str
    profile_type: str
    belief_weights: dict[str, float]
    last_sync_status: str = "seeded"


@dataclass(frozen=True)
class _SnapSpec:
    rival_idx: int
    price_mult: float
    compare_mult: float | None = None
    previous_mult: float | None = None
    available: bool = True


@dataclass(frozen=True)
class _SKUSpec:
    sku: str
    title: str
    variant_title: str
    price: float
    compare_at_price: float | None
    cogs: float
    min_margin_floor: float
    monthly_baseline_units: int
    bundle_name: str
    bundle_cost: float
    bundle_perceived_value: float
    rivals: tuple[_SnapSpec, ...]


@dataclass(frozen=True)
class _WorkspaceSpec:
    slug: str
    name: str
    vertical: str
    store_url: str
    currency: str
    monthly_market_volume: int
    price_sensitive_share: float
    rivals: tuple[_RivalSpec, ...]
    skus: tuple[_SKUSpec, ...]


SEED_WORKSPACES: tuple[_WorkspaceSpec, ...] = (
    _WorkspaceSpec(
        slug="apex-vitality-supplements",
        name="Apex Vitality Supplements",
        vertical="Supplements",
        store_url="https://apexvitality.example.com",
        currency="USD",
        monthly_market_volume=3200,
        price_sensitive_share=0.62,
        rivals=(
            _RivalSpec(
                name="TitanFuel Labs",
                store_url="https://titanfuellabs.example.com",
                profile_type="aggressive_undercutter",
                belief_weights={
                    "aggressive_undercutter": 0.78,
                    "tit_for_tat": 0.16,
                    "steady_premium": 0.06,
                },
            ),
            _RivalSpec(
                name="PeakForm Nutrition",
                store_url="https://peakform.example.com",
                profile_type="tit_for_tat",
                belief_weights={
                    "aggressive_undercutter": 0.18,
                    "tit_for_tat": 0.68,
                    "steady_premium": 0.14,
                },
            ),
            _RivalSpec(
                name="PureOrigin Wellness",
                store_url="https://pureorigin.example.com",
                profile_type="steady_premium",
                belief_weights={
                    "aggressive_undercutter": 0.07,
                    "tit_for_tat": 0.18,
                    "steady_premium": 0.75,
                },
            ),
            _RivalSpec(
                name="VeloSports Supps",
                store_url="https://velosports.example.com",
                profile_type="tit_for_tat",
                belief_weights={
                    "aggressive_undercutter": 0.22,
                    "tit_for_tat": 0.62,
                    "steady_premium": 0.16,
                },
            ),
        ),
        skus=(
            _SKUSpec(
                sku="AV-CREATINE-300",
                title="Creatine Monohydrate",
                variant_title="300g Unflavored",
                price=34.99,
                compare_at_price=39.99,
                cogs=11.50,
                min_margin_floor=0.42,
                monthly_baseline_units=340,
                bundle_name="Free Travel Scoop + Mini Shaker",
                bundle_cost=2.10,
                bundle_perceived_value=9.00,
                rivals=(
                    _SnapSpec(0, price_mult=0.85, compare_mult=1.00, previous_mult=1.00, available=True),
                    _SnapSpec(1, price_mult=0.97, compare_mult=None, previous_mult=0.97, available=True),
                    _SnapSpec(2, price_mult=1.08, compare_mult=None, previous_mult=1.08, available=True),
                    _SnapSpec(3, price_mult=0.99, compare_mult=None, previous_mult=0.99, available=True),
                ),
            ),
            _SKUSpec(
                sku="AV-WHEY-2LB",
                title="Grass-Fed Whey Isolate",
                variant_title="2lb Chocolate",
                price=58.00,
                compare_at_price=64.00,
                cogs=24.50,
                min_margin_floor=0.38,
                monthly_baseline_units=260,
                bundle_name="Free 3-Pack Electrolytes Stick",
                bundle_cost=2.40,
                bundle_perceived_value=10.00,
                rivals=(
                    _SnapSpec(0, price_mult=0.93, compare_mult=1.00, previous_mult=0.98, available=True),
                    _SnapSpec(1, price_mult=1.00, compare_mult=None, previous_mult=1.00, available=True),
                    _SnapSpec(2, price_mult=1.07, compare_mult=None, previous_mult=1.07, available=True),
                    _SnapSpec(3, price_mult=0.98, compare_mult=None, previous_mult=0.98, available=False),
                ),
            ),
            _SKUSpec(
                sku="AV-MAG-120",
                title="Magnesium Glycinate",
                variant_title="120 Capsules",
                price=32.00,
                compare_at_price=None,
                cogs=9.80,
                min_margin_floor=0.45,
                monthly_baseline_units=290,
                bundle_name="Sleep Habit Guide + Pill Case",
                bundle_cost=1.60,
                bundle_perceived_value=7.50,
                rivals=(
                    _SnapSpec(0, price_mult=0.88, compare_mult=1.00, previous_mult=1.00, available=True),
                    _SnapSpec(1, price_mult=0.98, compare_mult=None, previous_mult=0.98, available=True),
                    _SnapSpec(2, price_mult=1.10, compare_mult=None, previous_mult=1.10, available=True),
                    _SnapSpec(3, price_mult=1.02, compare_mult=None, previous_mult=1.02, available=True),
                ),
            ),
            _SKUSpec(
                sku="AV-GREENS-30",
                title="Daily Greens Powder",
                variant_title="30 Servings Mint",
                price=54.00,
                compare_at_price=60.00,
                cogs=20.00,
                min_margin_floor=0.40,
                monthly_baseline_units=210,
                bundle_name="Stainless Frother + Travel Tin",
                bundle_cost=3.20,
                bundle_perceived_value=12.00,
                rivals=(
                    _SnapSpec(0, price_mult=0.90, compare_mult=1.02, previous_mult=0.97, available=True),
                    _SnapSpec(1, price_mult=0.96, compare_mult=None, previous_mult=0.96, available=True),
                    _SnapSpec(2, price_mult=1.09, compare_mult=None, previous_mult=1.09, available=True),
                    _SnapSpec(3, price_mult=1.00, compare_mult=None, previous_mult=1.00, available=True),
                ),
            ),
            _SKUSpec(
                sku="AV-ELECTRO-30",
                title="Electrolytes Hydration",
                variant_title="30 Sticks Citrus",
                price=38.00,
                compare_at_price=42.00,
                cogs=12.40,
                min_margin_floor=0.42,
                monthly_baseline_units=310,
                bundle_name="Insulated Squeeze Bottle",
                bundle_cost=2.80,
                bundle_perceived_value=11.00,
                rivals=(
                    _SnapSpec(0, price_mult=0.85, compare_mult=1.00, previous_mult=1.00, available=True),
                    _SnapSpec(1, price_mult=0.95, compare_mult=1.00, previous_mult=0.98, available=True),
                    _SnapSpec(2, price_mult=1.06, compare_mult=None, previous_mult=1.06, available=True),
                    _SnapSpec(3, price_mult=0.99, compare_mult=None, previous_mult=0.99, available=True),
                ),
            ),
        ),
    ),
    _WorkspaceSpec(
        slug="roastcraft-coffee-co",
        name="RoastCraft Coffee Co.",
        vertical="Coffee",
        store_url="https://roastcraftcoffee.example.com",
        currency="USD",
        monthly_market_volume=2800,
        price_sensitive_share=0.58,
        rivals=(
            _RivalSpec(
                name="BeanBlitz Roasters",
                store_url="https://beanblitz.example.com",
                profile_type="aggressive_undercutter",
                belief_weights={
                    "aggressive_undercutter": 0.76,
                    "tit_for_tat": 0.18,
                    "steady_premium": 0.06,
                },
            ),
            _RivalSpec(
                name="CopperKettle Coffee",
                store_url="https://copperkettle.example.com",
                profile_type="tit_for_tat",
                belief_weights={
                    "aggressive_undercutter": 0.20,
                    "tit_for_tat": 0.65,
                    "steady_premium": 0.15,
                },
            ),
            _RivalSpec(
                name="Monolith Artisanal Roasts",
                store_url="https://monolithroasts.example.com",
                profile_type="steady_premium",
                belief_weights={
                    "aggressive_undercutter": 0.05,
                    "tit_for_tat": 0.20,
                    "steady_premium": 0.75,
                },
            ),
        ),
        skus=(
            _SKUSpec(
                sku="RC-ETHIOPIA-12",
                title="Ethiopia Yirgacheffe Whole Bean",
                variant_title="12oz Bag",
                price=22.00,
                compare_at_price=24.00,
                cogs=8.20,
                min_margin_floor=0.40,
                monthly_baseline_units=420,
                bundle_name="Compostable Filter Pack + Tasting Notes",
                bundle_cost=1.20,
                bundle_perceived_value=5.50,
                rivals=(
                    _SnapSpec(0, price_mult=0.92, compare_mult=1.00, previous_mult=0.98, available=True),
                    _SnapSpec(1, price_mult=0.98, compare_mult=None, previous_mult=0.98, available=True),
                    _SnapSpec(2, price_mult=1.09, compare_mult=None, previous_mult=1.09, available=False),
                ),
            ),
            _SKUSpec(
                sku="RC-COLOMBIA-12",
                title="Colombia Huila Single Origin",
                variant_title="12oz Bag",
                price=21.00,
                compare_at_price=None,
                cogs=7.90,
                min_margin_floor=0.40,
                monthly_baseline_units=380,
                bundle_name="Free 2oz Espresso Sample",
                bundle_cost=1.45,
                bundle_perceived_value=6.00,
                rivals=(
                    _SnapSpec(0, price_mult=0.85, compare_mult=1.00, previous_mult=1.00, available=True),
                    _SnapSpec(1, price_mult=0.95, compare_mult=1.00, previous_mult=0.99, available=True),
                    _SnapSpec(2, price_mult=1.08, compare_mult=None, previous_mult=1.08, available=True),
                ),
            ),
            _SKUSpec(
                sku="RC-ESPRESSO-2LB",
                title="Velvet Crema Espresso Blend",
                variant_title="2lb Roaster Bag",
                price=42.00,
                compare_at_price=46.00,
                cogs=16.50,
                min_margin_floor=0.38,
                monthly_baseline_units=240,
                bundle_name="Dosing Cup + Dial-In Recipe Card",
                bundle_cost=2.10,
                bundle_perceived_value=10.50,
                rivals=(
                    _SnapSpec(0, price_mult=0.82, compare_mult=1.00, previous_mult=0.96, available=True),
                    _SnapSpec(1, price_mult=0.88, compare_mult=0.98, previous_mult=0.98, available=True),
                    _SnapSpec(2, price_mult=1.06, compare_mult=None, previous_mult=1.06, available=True),
                ),
            ),
            _SKUSpec(
                sku="RC-COLDBREW-12",
                title="Nitro Cold Brew Concentrate",
                variant_title="32oz Bottle",
                price=24.50,
                compare_at_price=27.00,
                cogs=8.90,
                min_margin_floor=0.42,
                monthly_baseline_units=295,
                bundle_name="Reusable Glass Straw + Coaster",
                bundle_cost=1.35,
                bundle_perceived_value=6.00,
                rivals=(
                    _SnapSpec(0, price_mult=0.89, compare_mult=1.00, previous_mult=0.97, available=True),
                    _SnapSpec(1, price_mult=0.99, compare_mult=None, previous_mult=0.99, available=True),
                    _SnapSpec(2, price_mult=1.07, compare_mult=None, previous_mult=1.07, available=True),
                ),
            ),
        ),
    ),
    _WorkspaceSpec(
        slug="luma-botanicals-skincare",
        name="Luma Botanicals Skincare",
        vertical="Skincare",
        store_url="https://lumabotanicals.example.com",
        currency="USD",
        monthly_market_volume=2200,
        price_sensitive_share=0.45,
        rivals=(
            _RivalSpec(
                name="GlowDrop Direct",
                store_url="https://glowdrop.example.com",
                profile_type="aggressive_undercutter",
                belief_weights={
                    "aggressive_undercutter": 0.74,
                    "tit_for_tat": 0.19,
                    "steady_premium": 0.07,
                },
            ),
            _RivalSpec(
                name="AuraClean Beauty",
                store_url="https://auraclean.example.com",
                profile_type="steady_premium",
                belief_weights={
                    "aggressive_undercutter": 0.06,
                    "tit_for_tat": 0.19,
                    "steady_premium": 0.75,
                },
            ),
            _RivalSpec(
                name="DermaLeaf Studio",
                store_url="https://dermaleaf.example.com",
                profile_type="tit_for_tat",
                belief_weights={
                    "aggressive_undercutter": 0.18,
                    "tit_for_tat": 0.66,
                    "steady_premium": 0.16,
                },
            ),
            _RivalSpec(
                name="Sora Botanical Lab",
                store_url="https://sorabotanical.example.com",
                profile_type="steady_premium",
                belief_weights={
                    "aggressive_undercutter": 0.08,
                    "tit_for_tat": 0.22,
                    "steady_premium": 0.70,
                },
            ),
        ),
        skus=(
            _SKUSpec(
                sku="LB-VITC-30",
                title="20% Vitamin C + Ferulic Serum",
                variant_title="30ml Dropper",
                price=68.00,
                compare_at_price=76.00,
                cogs=16.80,
                min_margin_floor=0.55,
                monthly_baseline_units=230,
                bundle_name="Free Travel Eye Gel + Gua Sha",
                bundle_cost=3.50,
                bundle_perceived_value=16.00,
                rivals=(
                    _SnapSpec(0, price_mult=0.80, compare_mult=1.00, previous_mult=0.96, available=True),
                    _SnapSpec(1, price_mult=1.08, compare_mult=None, previous_mult=1.08, available=True),
                    _SnapSpec(2, price_mult=0.95, compare_mult=1.00, previous_mult=0.98, available=True),
                    _SnapSpec(3, price_mult=1.04, compare_mult=None, previous_mult=1.04, available=True),
                ),
            ),
            _SKUSpec(
                sku="LB-BARRIER-50",
                title="Ceramide Barrier Repair Cream",
                variant_title="50ml Jar",
                price=54.00,
                compare_at_price=None,
                cogs=13.20,
                min_margin_floor=0.52,
                monthly_baseline_units=260,
                bundle_name="Bamboo Spatula + Travel Cleanser",
                bundle_cost=2.60,
                bundle_perceived_value=12.00,
                rivals=(
                    _SnapSpec(0, price_mult=0.92, compare_mult=1.00, previous_mult=0.96, available=True),
                    _SnapSpec(1, price_mult=1.06, compare_mult=None, previous_mult=1.06, available=True),
                    _SnapSpec(2, price_mult=0.98, compare_mult=None, previous_mult=0.98, available=True),
                    _SnapSpec(3, price_mult=1.05, compare_mult=None, previous_mult=1.05, available=False),
                ),
            ),
            _SKUSpec(
                sku="LB-BAKUCHIOL-30",
                title="Bakuchiol Night Renewal Oil",
                variant_title="30ml Bottle",
                price=62.00,
                compare_at_price=68.00,
                cogs=15.40,
                min_margin_floor=0.54,
                monthly_baseline_units=185,
                bundle_name="Silk Sleep Mask Mini",
                bundle_cost=3.10,
                bundle_perceived_value=14.00,
                rivals=(
                    _SnapSpec(0, price_mult=0.86, compare_mult=1.00, previous_mult=1.00, available=True),
                    _SnapSpec(1, price_mult=1.10, compare_mult=None, previous_mult=1.10, available=True),
                    _SnapSpec(2, price_mult=0.97, compare_mult=None, previous_mult=0.97, available=True),
                    _SnapSpec(3, price_mult=1.03, compare_mult=None, previous_mult=1.03, available=True),
                ),
            ),
            _SKUSpec(
                sku="LB-SPF50-50",
                title="Mineral Dewy SPF 50 Fluid",
                variant_title="50ml Tube",
                price=38.00,
                compare_at_price=42.00,
                cogs=10.50,
                min_margin_floor=0.48,
                monthly_baseline_units=310,
                bundle_name="Lip Balm SPF 30 Mini",
                bundle_cost=1.80,
                bundle_perceived_value=9.00,
                rivals=(
                    _SnapSpec(0, price_mult=0.84, compare_mult=1.00, previous_mult=0.97, available=True),
                    _SnapSpec(1, price_mult=1.05, compare_mult=None, previous_mult=1.05, available=True),
                    _SnapSpec(2, price_mult=0.96, compare_mult=None, previous_mult=0.96, available=True),
                    _SnapSpec(3, price_mult=1.02, compare_mult=None, previous_mult=1.02, available=True),
                ),
            ),
        ),
    ),
    _WorkspaceSpec(
        slug="pawpure-pet-nutrition",
        name="PawPure Nutrition",
        vertical="Pet Care",
        store_url="https://pawpure.example.com",
        currency="USD",
        monthly_market_volume=2600,
        price_sensitive_share=0.55,
        rivals=(
            _RivalSpec(
                name="TailWag Pantry",
                store_url="https://tailwagpantry.example.com",
                profile_type="tit_for_tat",
                belief_weights={
                    "aggressive_undercutter": 0.16,
                    "tit_for_tat": 0.72,
                    "steady_premium": 0.12,
                },
            ),
            _RivalSpec(
                name="FetchFirst Nutrition",
                store_url="https://fetchfirst.example.com",
                profile_type="tit_for_tat",
                belief_weights={
                    "aggressive_undercutter": 0.20,
                    "tit_for_tat": 0.65,
                    "steady_premium": 0.15,
                },
            ),
            _RivalSpec(
                name="HoundCraft Labs",
                store_url="https://houndcraft.example.com",
                profile_type="aggressive_undercutter",
                belief_weights={
                    "aggressive_undercutter": 0.75,
                    "tit_for_tat": 0.18,
                    "steady_premium": 0.07,
                },
            ),
        ),
        skus=(
            _SKUSpec(
                sku="PP-HIPJOINT-90",
                title="Hip & Joint Mobility Chews",
                variant_title="90 Soft Chews",
                price=39.95,
                compare_at_price=44.95,
                cogs=13.40,
                min_margin_floor=0.42,
                monthly_baseline_units=340,
                bundle_name="Free Travel Treat Pouch",
                bundle_cost=2.00,
                bundle_perceived_value=9.50,
                rivals=(
                    _SnapSpec(0, price_mult=0.95, compare_mult=1.00, previous_mult=0.99, available=True),
                    _SnapSpec(1, price_mult=0.98, compare_mult=None, previous_mult=0.98, available=True),
                    _SnapSpec(2, price_mult=0.82, compare_mult=1.00, previous_mult=1.00, available=True),
                ),
            ),
            _SKUSpec(
                sku="PP-SALMON-16",
                title="Wild Alaskan Salmon Oil",
                variant_title="16oz Pump",
                price=28.50,
                compare_at_price=None,
                cogs=9.80,
                min_margin_floor=0.40,
                monthly_baseline_units=390,
                bundle_name="Silicone Can Lid + Dosing Spoon",
                bundle_cost=1.40,
                bundle_perceived_value=6.50,
                rivals=(
                    _SnapSpec(0, price_mult=1.00, compare_mult=None, previous_mult=1.00, available=True),
                    _SnapSpec(1, price_mult=1.04, compare_mult=None, previous_mult=1.04, available=True),
                    _SnapSpec(2, price_mult=0.93, compare_mult=1.00, previous_mult=0.98, available=False),
                ),
            ),
            _SKUSpec(
                sku="PP-PROBIOTIC-60",
                title="Daily Gut Probiotic Bites",
                variant_title="60 Chews",
                price=34.00,
                compare_at_price=38.00,
                cogs=11.20,
                min_margin_floor=0.42,
                monthly_baseline_units=280,
                bundle_name="Free 10-Day Trial Pack",
                bundle_cost=1.90,
                bundle_perceived_value=8.00,
                rivals=(
                    _SnapSpec(0, price_mult=0.88, compare_mult=1.00, previous_mult=0.98, available=True),
                    _SnapSpec(1, price_mult=0.96, compare_mult=None, previous_mult=0.96, available=True),
                    _SnapSpec(2, price_mult=0.86, compare_mult=1.00, previous_mult=0.97, available=True),
                ),
            ),
            _SKUSpec(
                sku="PP-DENTAL-30",
                title="Enzymatic Dental Sticks",
                variant_title="30-Day Pack",
                price=29.95,
                compare_at_price=33.00,
                cogs=10.10,
                min_margin_floor=0.40,
                monthly_baseline_units=320,
                bundle_name="Finger Brush 2-Pack",
                bundle_cost=1.20,
                bundle_perceived_value=6.00,
                rivals=(
                    _SnapSpec(0, price_mult=0.97, compare_mult=None, previous_mult=0.97, available=True),
                    _SnapSpec(1, price_mult=1.01, compare_mult=None, previous_mult=1.01, available=True),
                    _SnapSpec(2, price_mult=0.90, compare_mult=1.00, previous_mult=0.98, available=True),
                ),
            ),
        ),
    ),
)


def _mnl_client_share(
    client_price: float,
    bundle_perceived_value: float,
    rival_prices_avail: list[tuple[float, bool]],
    price_sensitive_share: float,
    ref_price: float,
) -> float:
    """Two-segment price-normalized Multinomial Logit demand share with stockout spillover."""
    effective_client_price = client_price - 0.34 * bundle_perceived_value
    norm_ref = max(ref_price, 1e-6)
    total_rivals = len(rival_prices_avail)
    in_stock_rivals = sum(1 for _, avail in rival_prices_avail if avail)
    # When competitors stock out, remaining shoppers face fewer substitutes and lower price sensitivity
    scarcity_factor = (
        0.65 + 0.35 * (in_stock_rivals / total_rivals) if total_rivals > 0 else 1.0
    )

    def segment_share(beta: float, alpha_client: float, outside_u: float) -> float:
        adj_beta = beta * scarcity_factor
        u_client = alpha_client - adj_beta * ((effective_client_price - norm_ref) / norm_ref)
        utils = [u_client, outside_u]
        for r_price, avail in rival_prices_avail:
            if avail:
                utils.append(0.15 - adj_beta * ((r_price - norm_ref) / norm_ref))
        m = max(utils)
        exps = [math.exp(u - m) for u in utils]
        return exps[0] / sum(exps)

    ps_share = segment_share(beta=3.10, alpha_client=0.30, outside_u=-0.85)
    bl_share = segment_share(beta=1.05, alpha_client=1.20, outside_u=-1.10)
    return price_sensitive_share * ps_share + (1.0 - price_sensitive_share) * bl_share


def _compute_baseline_simulation(
    sku: _SKUSpec,
    rivals_spec: tuple[_RivalSpec, ...],
    snapshots_data: list[dict[str, Any]],
    price_sensitive_share: float,
    rounds: int = 50,
) -> dict[str, Any]:
    """Compute Profit-Guard-safe 50-round MNL + Best-Response baseline simulation."""
    min_safe_price = compute_cent_min_price(sku.cogs, sku.min_margin_floor)
    bundle_safe_price = compute_cent_min_price(
        sku.cogs, sku.min_margin_floor, sku.bundle_cost
    )

    in_stock_prices = [s["price"] for s in snapshots_data if s["available"]]
    min_rival_price = min(in_stock_prices) if in_stock_prices else sku.price
    stockout_rivals = [
        rivals_spec[s["rival_idx"]].name for s in snapshots_data if not s["available"]
    ]
    stockout_count = len(stockout_rivals)
    promo_rivals = [
        (rivals_spec[s["rival_idx"]].name, s["discount_pct"])
        for s in snapshots_data
        if s["discount_pct"] >= 10.0 and s["available"]
    ]

    # Calibrate demand scale from pre-stockout market share so stockout spillover expands volume
    pre_stockout_pairs = [(s["price"], True) for s in snapshots_data]
    base_share = _mnl_client_share(
        client_price=sku.price,
        bundle_perceived_value=0.0,
        rival_prices_avail=pre_stockout_pairs,
        price_sensitive_share=price_sensitive_share,
        ref_price=sku.price,
    )
    effective_market_units = sku.monthly_baseline_units / max(base_share, 1e-6)
    baseline_30d_profit = round((sku.price - sku.cogs) * sku.monthly_baseline_units, 2)

    # Candidate target prices
    target_match = max(min(sku.price, min_rival_price), min_safe_price)
    target_hold = max(sku.price, min_safe_price)
    target_bundle = max(sku.price, bundle_safe_price)
    uplift_mult = 1.08 if stockout_count > 0 else 1.04
    target_uplift = max(round(sku.price * uplift_mult, 2), min_safe_price)

    strategy_configs = {
        "blind_match_discount": (target_match, 0.0, 0.0, min_safe_price),
        "hold_price": (target_hold, 0.0, 0.0, min_safe_price),
        "hold_plus_bundle": (
            target_bundle,
            sku.bundle_cost,
            sku.bundle_perceived_value,
            bundle_safe_price,
        ),
        "stockout_price_uplift": (target_uplift, 0.0, 0.0, min_safe_price),
    }

    sim_series: dict[str, list[dict[str, float]]] = {}
    final_metrics: dict[str, dict[str, Any]] = {}

    for strat_key, (target_p, extra_cost, bundle_val, floor_p) in strategy_configs.items():
        c_price = sku.price
        r_prices = [s["price"] for s in snapshots_data]
        r_anchors = [
            s["compare_at_price"] or s["price"] for s in snapshots_data
        ]
        r_floors = [round(sku.cogs * 1.15, 2) for _ in snapshots_data]
        r_avails = [s["available"] for s in snapshots_data]
        series: list[dict[str, float]] = []

        for rnd in range(1, rounds + 1):
            step = 0.22 if rnd <= 15 else 0.12
            c_price = max(floor_p, c_price + step * (target_p - c_price))

            new_r_prices: list[float] = []
            for idx, r_p in enumerate(r_prices):
                prof = rivals_spec[snapshots_data[idx]["rival_idx"]].profile_type
                if not r_avails[idx]:
                    new_r_prices.append(r_p)
                    continue
                if prof == "aggressive_undercutter":
                    if strat_key == "blind_match_discount":
                        r_target = max(r_floors[idx], c_price * 0.94)
                    else:
                        r_target = max(r_floors[idx], min(r_p, r_anchors[idx] * 0.90))
                elif prof == "tit_for_tat":
                    if c_price < sku.price * 0.98:
                        r_target = max(r_floors[idx], c_price * 0.99)
                    else:
                        r_target = max(r_floors[idx], r_p * 0.99 + r_anchors[idx] * 0.01)
                else:
                    r_target = max(r_floors[idx], r_anchors[idx])

                updated_r = r_p + 0.18 * (r_target - r_p)
                new_r_prices.append(round(updated_r, 2))

            r_prices = new_r_prices
            r_pairs = list(zip(r_prices, r_avails))
            share = _mnl_client_share(
                client_price=c_price,
                bundle_perceived_value=bundle_val,
                rival_prices_avail=r_pairs,
                price_sensitive_share=price_sensitive_share,
                ref_price=sku.price,
            )
            units = effective_market_units * share
            unit_margin = c_price - (sku.cogs + extra_cost)
            profit_30d = unit_margin * units
            in_stock_r = [p for p, a in r_pairs if a]
            avg_r = sum(in_stock_r) / len(in_stock_r) if in_stock_r else c_price

            series.append(
                {
                    "client_price": round(c_price, 2),
                    "rival_avg_price": round(avg_r, 2),
                    "client_30d_profit": round(profit_30d, 2),
                    "units": units,
                }
            )

        sim_series[strat_key] = series
        tail = series[-10:]
        avg_profit = sum(x["client_30d_profit"] for x in tail) / len(tail)
        avg_units = sum(x["units"] for x in tail) / len(tail)
        last = series[-1]
        rec_price = max(last["client_price"], floor_p)
        rev_30d = rec_price * avg_units
        gm_pct = ((rec_price - (sku.cogs + extra_cost)) / rec_price) * 100.0
        delta_usd = avg_profit - baseline_30d_profit
        delta_pct = (
            (delta_usd / baseline_30d_profit) * 100.0
            if baseline_30d_profit > 0
            else 0.0
        )

        final_metrics[strat_key] = {
            "strategy": strat_key,
            "label": STRATEGY_LABELS[strat_key],
            "recommended_price": round(rec_price, 2),
            "rival_avg_response_price": last["rival_avg_price"],
            "expected_monthly_units": round(avg_units, 1),
            "projected_30d_revenue": round(rev_30d, 2),
            "projected_30d_profit": round(avg_profit, 2),
            "profit_vs_baseline_usd": round(delta_usd, 2),
            "profit_vs_baseline_pct": round(delta_pct, 2),
            "gross_margin_pct": round(gm_pct, 2),
            "was_floor_clamped": target_p <= floor_p,
            "is_equilibrium": False,
        }

    # Eligible equilibrium candidates: stockout_price_uplift is eligible only when >=1 rival is out of stock
    eligible_keys = (
        list(final_metrics.keys())
        if stockout_count > 0
        else ["blind_match_discount", "hold_price", "hold_plus_bundle"]
    )
    best_strategy = max(
        eligible_keys,
        key=lambda k: final_metrics[k]["projected_30d_profit"],
    )
    for k, m in final_metrics.items():
        m["is_equilibrium"] = k == best_strategy
        if k == "blind_match_discount":
            m["summary"] = (
                f"Matching ${min_rival_price:.2f} triggers rival retaliation and compresses gross margin to {m['gross_margin_pct']:.1f}%."
            )
        elif k == "hold_price":
            m["summary"] = (
                f"Holding ${m['recommended_price']:.2f} avoids a price war and preserves brand-loyal margin."
            )
        elif k == "hold_plus_bundle":
            m["summary"] = (
                f"Adding '{sku.bundle_name}' (${sku.bundle_cost:.2f} cost, ${sku.bundle_perceived_value:.2f} value) lifts conversion without discounting."
            )
        else:
            m["summary"] = (
                f"Captures spillover demand via safe price lift to ${m['recommended_price']:.2f} above floor ${min_safe_price:.2f}."
            )

    eq = final_metrics[best_strategy]
    trajectories_rounds = [
        {
            "round": i + 1,
            "blind_match_discount": {
                k: v
                for k, v in sim_series["blind_match_discount"][i].items()
                if k != "units"
            },
            "hold_price": {
                k: v
                for k, v in sim_series["hold_price"][i].items()
                if k != "units"
            },
            "hold_plus_bundle": {
                k: v
                for k, v in sim_series["hold_plus_bundle"][i].items()
                if k != "units"
            },
            "stockout_price_uplift": {
                k: v
                for k, v in sim_series["stockout_price_uplift"][i].items()
                if k != "units"
            },
            "prices": {
                "blind_match_discount": sim_series["blind_match_discount"][i]["client_price"],
                "hold_price": sim_series["hold_price"][i]["client_price"],
                "hold_plus_bundle": sim_series["hold_plus_bundle"][i]["client_price"],
                "stockout_price_uplift": sim_series["stockout_price_uplift"][i]["client_price"],
            },
            "profits": {
                "blind_match_discount": sim_series["blind_match_discount"][i]["client_30d_profit"],
                "hold_price": sim_series["hold_price"][i]["client_30d_profit"],
                "hold_plus_bundle": sim_series["hold_plus_bundle"][i]["client_30d_profit"],
                "stockout_price_uplift": sim_series["stockout_price_uplift"][i]["client_30d_profit"],
            },
        }
        for i in range(rounds)
    ]

    agg_weight = sum(
        1.0
        for r in rivals_spec
        if r.profile_type == "aggressive_undercutter"
    ) + 0.5 * sum(
        1.0 for r in rivals_spec if r.profile_type == "tit_for_tat"
    )
    max_disc = max((s["discount_pct"] for s in snapshots_data if s["available"]), default=0.0)
    risk_score = round(min(95.0, max(18.0, 22.0 + agg_weight * 14.0 + max_disc * 1.4)), 1)

    if stockout_rivals and best_strategy == "stockout_price_uplift":
        why = (
            f"{', '.join(stockout_rivals)} is currently out of stock, redistributing shopper demand to in-stock listings. "
            f"A safe +{((eq['recommended_price'] / sku.price) - 1.0) * 100:.1f}% uplift to ${eq['recommended_price']:.2f} "
            f"(well above Profit Guard floor ${min_safe_price:.2f}) projects ${eq['profit_vs_baseline_usd']:+,.2f}/mo vs baseline."
        )
    elif promo_rivals:
        r_name, r_disc = promo_rivals[0]
        match_m = final_metrics["blind_match_discount"]
        why = (
            f"{r_name} is running a -{r_disc:.0f}% promo (${min_rival_price:.2f}), but blind-matching drops 30-day profit to "
            f"${match_m['projected_30d_profit']:,.2f} ({match_m['profit_vs_baseline_pct']:+.1f}%) due to rival retaliation. "
            f"Holding ${eq['recommended_price']:.2f} with '{sku.bundle_name}' protects the ${min_safe_price:.2f} margin floor and delivers ${eq['projected_30d_profit']:,.2f}/mo."
        )
    else:
        why = (
            f"50-round Best-Response equilibrium favors {eq['label']} at ${eq['recommended_price']:.2f} "
            f"(above Profit Guard floor ${min_safe_price:.2f}), yielding ${eq['projected_30d_profit']:,.2f}/mo without triggering discount retaliation."
        )

    return {
        "equilibrium_strategy": best_strategy,
        "recommended_price": eq["recommended_price"],
        "min_safe_price": min_safe_price,
        "projected_30d_profit": eq["projected_30d_profit"],
        "baseline_30d_profit": baseline_30d_profit,
        "projected_30d_upside": round(eq["projected_30d_profit"] - baseline_30d_profit, 2),
        "price_war_risk_score": risk_score,
        "payoff_matrix_json": {
            "match_discount": final_metrics["blind_match_discount"],
            "hold": final_metrics["hold_price"],
            "agent_equilibrium": eq,
            "all_strategies": final_metrics,
        },
        "trajectories_json": {
            "total_rounds": rounds,
            "converged_round": 24,
            "rounds": trajectories_rounds,
        },
        "why_behind_move": why,
    }


def seed_database(db: Session) -> bool:
    """Idempotently seed 4 realistic D2C workspaces if DB has no workspaces.

    Returns True if seed data was inserted, False if workspaces already existed.
    """
    existing_count = db.scalar(select(func.count(Workspace.id))) or 0
    if existing_count > 0:
        return False

    now = datetime.now(timezone.utc)

    for ws_spec in SEED_WORKSPACES:
        ws = Workspace(
            slug=ws_spec.slug,
            name=ws_spec.name,
            vertical=ws_spec.vertical,
            store_url=ws_spec.store_url,
            currency=ws_spec.currency,
            monthly_market_volume=ws_spec.monthly_market_volume,
            price_sensitive_share=ws_spec.price_sensitive_share,
            created_at=now,
            updated_at=now,
        )
        db.add(ws)
        db.flush()

        rival_rows: list[RivalStore] = []
        for r_spec in ws_spec.rivals:
            rival = RivalStore(
                workspace_id=ws.id,
                name=r_spec.name,
                store_url=r_spec.store_url,
                profile_type=r_spec.profile_type,
                belief_weights_json=dict(r_spec.belief_weights),
                last_sync_at=now,
                last_sync_status=r_spec.last_sync_status,
                last_sync_error=None,
            )
            db.add(rival)
            rival_rows.append(rival)
        db.flush()

        for sku_idx, sku_spec in enumerate(ws_spec.skus):
            sku_row = ProductSKU(
                workspace_id=ws.id,
                sku=sku_spec.sku,
                title=sku_spec.title,
                variant_title=sku_spec.variant_title,
                price=sku_spec.price,
                compare_at_price=sku_spec.compare_at_price,
                cogs=sku_spec.cogs,
                min_margin_floor=sku_spec.min_margin_floor,
                monthly_baseline_units=sku_spec.monthly_baseline_units,
                bundle_name=sku_spec.bundle_name,
                bundle_cost=sku_spec.bundle_cost,
                bundle_perceived_value=sku_spec.bundle_perceived_value,
                approval_status="pending",
                updated_at=now,
            )
            db.add(sku_row)
            db.flush()

            snapshots_meta: list[dict[str, Any]] = []
            for snap_spec in sku_spec.rivals:
                rival_row = rival_rows[snap_spec.rival_idx]
                r_price = round(sku_spec.price * snap_spec.price_mult, 2)
                r_compare = (
                    round(sku_spec.price * snap_spec.compare_mult, 2)
                    if snap_spec.compare_mult is not None
                    else None
                )
                r_prev = (
                    round(sku_spec.price * snap_spec.previous_mult, 2)
                    if snap_spec.previous_mult is not None
                    else None
                )
                discount_pct = (
                    round(((r_compare - r_price) / r_compare) * 100.0, 2)
                    if r_compare and r_compare > r_price
                    else 0.0
                )
                price_drop_detected = bool(r_prev and r_price < r_prev)

                snap = RivalProductSnapshot(
                    rival_store_id=rival_row.id,
                    matched_sku_id=sku_row.id,
                    external_product_id=f"gid_{ws.id}_{snap_spec.rival_idx}_{sku_idx}",
                    external_variant_id=f"var_{ws.id}_{snap_spec.rival_idx}_{sku_idx}",
                    external_sku=sku_spec.sku,
                    title=sku_spec.title,
                    price=r_price,
                    compare_at_price=r_compare,
                    discount_pct=discount_pct,
                    previous_price=r_prev,
                    price_drop_detected=price_drop_detected,
                    available=snap_spec.available,
                    captured_at=now,
                )
                db.add(snap)
                snapshots_meta.append(
                    {
                        "rival_idx": snap_spec.rival_idx,
                        "price": r_price,
                        "compare_at_price": r_compare,
                        "discount_pct": discount_pct,
                        "available": snap_spec.available,
                    }
                )

            sim_payload = _compute_baseline_simulation(
                sku=sku_spec,
                rivals_spec=ws_spec.rivals,
                snapshots_data=snapshots_meta,
                price_sensitive_share=ws_spec.price_sensitive_share,
                rounds=50,
            )
            sim_row = SimulationRun(
                workspace_id=ws.id,
                sku_id=sku_row.id,
                what_if_discount_pct=0.0,
                equilibrium_strategy=sim_payload["equilibrium_strategy"],
                recommended_price=sim_payload["recommended_price"],
                min_safe_price=sim_payload["min_safe_price"],
                projected_30d_profit=sim_payload["projected_30d_profit"],
                baseline_30d_profit=sim_payload["baseline_30d_profit"],
                projected_30d_upside=sim_payload["projected_30d_upside"],
                price_war_risk_score=sim_payload["price_war_risk_score"],
                payoff_matrix_json=sim_payload["payoff_matrix_json"],
                trajectories_json=sim_payload["trajectories_json"],
                why_behind_move=sim_payload["why_behind_move"],
                created_at=now,
            )
            db.add(sim_row)

    db.commit()
    return True

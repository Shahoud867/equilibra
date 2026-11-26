from __future__ import annotations

import math
from typing import Any, Optional, Sequence

import numpy as np
from scipy.special import logsumexp

from app.engine.types import DemandResult, RivalOffer, SegmentDemand

DEFAULT_REFERENCE_PRICE: float = 35.0
BUNDLE_VALUE_WEIGHT: float = 0.34
BUNDLE_OUTSIDE_EXPANSION: float = 0.72

_SEGMENT_SPECS: tuple[tuple[str, float, float, float], ...] = (
    ("price_sensitive", 3.10, 0.30, -0.85),
    ("brand_loyal", 1.05, 1.20, -1.10),
)


def _validate_finite_float(value: Any, name: str) -> float:
    if isinstance(value, bool):
        raise ValueError(f"{name} must be a finite number, not bool")
    try:
        val = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{name} must be a finite number") from exc
    if not math.isfinite(val):
        raise ValueError(f"{name} must be a finite number")
    return val


def _resolve_offer_keys(rival_offers: Sequence[RivalOffer]) -> list[str]:
    keys: list[str] = []
    seen: set[str] = set()
    for idx, offer in enumerate(rival_offers):
        base = (
            str(offer.rival_id)
            if offer.rival_id != ""
            else (offer.name.strip() or f"rival_{idx}")
        )
        key = base
        if key in seen:
            key = f"{base}_{idx}"
        seen.add(key)
        keys.append(key)
    return keys


def compute_mnl_demand(
    client_price: float,
    bundle_perceived_value: float,
    rival_offers: Sequence[RivalOffer],
    market_volume: float,
    price_sensitive_share: float = 0.62,
    client_available: bool = True,
    reference_price: Optional[float] = None,
) -> DemandResult:
    """Two-segment Multinomial Logit discrete-choice demand with stockout spillover."""
    c_price = _validate_finite_float(client_price, "client_price")
    bundle_val = _validate_finite_float(bundle_perceived_value, "bundle_perceived_value")
    mkt_vol = _validate_finite_float(market_volume, "market_volume")
    ps_weight = _validate_finite_float(price_sensitive_share, "price_sensitive_share")

    if c_price < 0.0:
        raise ValueError("client_price must be >= 0.0")
    if bundle_val < 0.0:
        raise ValueError("bundle_perceived_value must be >= 0.0")
    if mkt_vol < 0.0:
        raise ValueError("market_volume must be >= 0.0")
    if not (0.0 <= ps_weight <= 1.0):
        raise ValueError("price_sensitive_share must be within [0.0, 1.0]")

    ref_p: Optional[float] = None
    if reference_price is not None:
        ref_p = _validate_finite_float(reference_price, "reference_price")
        if ref_p <= 0.0:
            raise ValueError("reference_price must be > 0.0")

    validated_offers: list[tuple[str, float, bool, float]] = []
    offer_keys = _resolve_offer_keys(rival_offers)
    for key, offer in zip(offer_keys, rival_offers):
        r_price = _validate_finite_float(offer.price, f"rival_offers[{key!r}].price")
        if r_price < 0.0:
            raise ValueError(f"rival_offers[{key!r}].price must be >= 0.0")
        alpha_r = _validate_finite_float(
            offer.alpha_rival, f"rival_offers[{key!r}].alpha_rival"
        )
        validated_offers.append((key, r_price, bool(offer.available), alpha_r))

    # Reference price is independent of rival stockout status so toggling availability
    # never shifts the reference anchor.
    if ref_p is not None:
        norm_ref = max(ref_p, 1e-6)
    else:
        pos_rival_prices = [p for _, p, _, _ in validated_offers if p > 0.0]
        norm_ref = (
            sum(pos_rival_prices) / len(pos_rival_prices)
            if pos_rival_prices
            else DEFAULT_REFERENCE_PRICE
        )

    total_rival_count = len(validated_offers)
    in_stock_rival_count = sum(1 for _, _, avail, _ in validated_offers if avail)
    scarcity_factor = (
        0.65 + 0.35 * (in_stock_rival_count / total_rival_count)
        if total_rival_count > 0
        else 1.0
    )

    effective_client_price = c_price - BUNDLE_VALUE_WEIGHT * bundle_val
    diff_client = (effective_client_price - norm_ref) / norm_ref
    outside_shift = (
        BUNDLE_OUTSIDE_EXPANSION * (bundle_val / norm_ref)
        if (client_available and bundle_val > 0.0)
        else 0.0
    )

    segment_weights = {
        "price_sensitive": ps_weight,
        "brand_loyal": 1.0 - ps_weight,
    }

    segment_breakdown: dict[str, SegmentDemand] = {}

    for seg_name, beta, alpha_client, outside_u in _SEGMENT_SPECS:
        utils: list[float] = []
        client_idx: Optional[int] = None
        if client_available:
            beta_client = beta * scarcity_factor if diff_client > 0.0 else beta
            u_client = alpha_client - beta_client * diff_client
            client_idx = len(utils)
            utils.append(u_client)

        rival_indices: dict[str, Optional[int]] = {}
        for key, r_price, avail, alpha_r in validated_offers:
            if avail:
                diff_r = (r_price - norm_ref) / norm_ref
                u_r = alpha_r - beta * diff_r
                rival_indices[key] = len(utils)
                utils.append(u_r)
            else:
                rival_indices[key] = None

        outside_idx = len(utils)
        utils.append(outside_u - outside_shift)

        utils_arr = np.asarray(utils, dtype=np.float64)
        log_denom = float(logsumexp(utils_arr))
        probs = np.exp(utils_arr - log_denom)
        probs_sum = float(probs.sum())
        if probs_sum > 0.0 and abs(probs_sum - 1.0) > 1e-12:
            probs = probs / probs_sum

        seg_client_share = float(probs[client_idx]) if client_idx is not None else 0.0
        seg_outside_share = float(probs[outside_idx])
        seg_rival_shares = {
            key: (float(probs[idx]) if idx is not None else 0.0)
            for key, idx in rival_indices.items()
        }

        segment_breakdown[seg_name] = SegmentDemand(
            segment=seg_name,
            weight=segment_weights[seg_name],
            client_share=seg_client_share,
            rival_shares=seg_rival_shares,
            outside_share=seg_outside_share,
        )

    ps_seg = segment_breakdown["price_sensitive"]
    bl_seg = segment_breakdown["brand_loyal"]

    client_share = ps_weight * ps_seg.client_share + (1.0 - ps_weight) * bl_seg.client_share
    outside_share = ps_weight * ps_seg.outside_share + (1.0 - ps_weight) * bl_seg.outside_share
    rival_shares = {
        key: (
            ps_weight * ps_seg.rival_shares[key]
            + (1.0 - ps_weight) * bl_seg.rival_shares[key]
            if avail
            else 0.0
        )
        for key, _, avail, _ in validated_offers
    }

    client_units = client_share * mkt_vol

    return DemandResult(
        client_share=client_share,
        rival_shares=rival_shares,
        outside_share=outside_share,
        client_units=client_units,
        segment_breakdown=segment_breakdown,
        in_stock_rival_count=in_stock_rival_count,
        total_rival_count=total_rival_count,
        scarcity_factor=scarcity_factor,
    )

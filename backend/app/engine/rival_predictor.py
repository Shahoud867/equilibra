from __future__ import annotations

import math
from typing import Any, Mapping, Optional

from app.engine.types import (
    AGGRESSIVE_UNDERCUTTER,
    RIVAL_PROFILES,
    STEADY_PREMIUM,
    TIT_FOR_TAT,
    RivalProfileName,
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


def _normalize_beliefs(beliefs: Mapping[str, float]) -> dict[str, float]:
    if not isinstance(beliefs, Mapping) or len(beliefs) == 0:
        raise ValueError("beliefs must be a non-empty mapping of rival profile weights")

    unknown = set(beliefs.keys()) - set(RIVAL_PROFILES)
    if unknown:
        raise ValueError(f"Unknown rival profile keys in beliefs: {sorted(unknown)}")

    weights: dict[str, float] = {}
    for profile in RIVAL_PROFILES:
        raw_w = beliefs.get(profile, 0.0)
        w = _validate_finite_float(raw_w, f"beliefs[{profile!r}]")
        if w < 0.0:
            raise ValueError(f"belief weight for {profile!r} must be >= 0.0")
        weights[profile] = w

    total = sum(weights.values())
    if total <= 0.0:
        raise ValueError("belief weights must sum to a positive value")

    return {profile: weights[profile] / total for profile in RIVAL_PROFILES}


def update_beliefs(
    beliefs: Mapping[str, float],
    client_discount_pct: float,
    observed_rival_discount_pct: float,
) -> dict[str, float]:
    """Perform log-sum-exp stabilized Bayesian update over rival pricing archetypes."""
    prior = _normalize_beliefs(beliefs)
    c_raw = _validate_finite_float(client_discount_pct, "client_discount_pct")
    r_raw = _validate_finite_float(
        observed_rival_discount_pct, "observed_rival_discount_pct"
    )

    if not (-100.0 <= c_raw <= 100.0):
        raise ValueError("client_discount_pct must be within [-100.0, 100.0]")
    if not (-100.0 <= r_raw <= 100.0):
        raise ValueError("observed_rival_discount_pct must be within [-100.0, 100.0]")

    c_disc = abs(c_raw) if c_raw < 0.0 else c_raw
    r_disc = abs(r_raw) if r_raw < 0.0 else r_raw

    params: dict[RivalProfileName, tuple[float, float]] = {
        STEADY_PREMIUM: (0.0, 2.5),
        TIT_FOR_TAT: (c_disc, 3.5),
        AGGRESSIVE_UNDERCUTTER: (max(c_disc + 6.0, 12.0), 5.0),
    }

    log_liks: dict[str, float] = {}
    for profile, (mu, sigma) in params.items():
        z = (r_disc - mu) / sigma
        log_liks[profile] = -0.5 * (z * z) - math.log(sigma)

    max_ll = max(log_liks.values())
    likelihoods = {
        profile: max(math.exp(log_liks[profile] - max_ll), 1e-12)
        for profile in RIVAL_PROFILES
    }

    unnorm = {profile: prior[profile] * likelihoods[profile] for profile in RIVAL_PROFILES}
    total = sum(unnorm.values())
    if total <= 0.0 or not math.isfinite(total):
        return prior

    return {profile: unnorm[profile] / total for profile in RIVAL_PROFILES}


class RivalPredictorAgent:
    """Per-competitor predictor maintaining Bayesian beliefs over pricing archetypes."""

    def __init__(
        self,
        rival_id: int | str = "rival",
        name: str = "Rival",
        belief_weights: Optional[Mapping[str, float]] = None,
        profile_type: Optional[RivalProfileName] = None,
    ) -> None:
        self.rival_id = rival_id
        self.name = name

        if belief_weights is not None:
            self._belief_weights = _normalize_beliefs(belief_weights)
        elif profile_type is not None:
            if profile_type not in RIVAL_PROFILES:
                raise ValueError(f"Unknown profile_type: {profile_type!r}")
            self._belief_weights = {
                profile: (0.80 if profile == profile_type else 0.10)
                for profile in RIVAL_PROFILES
            }
        else:
            uniform = 1.0 / len(RIVAL_PROFILES)
            self._belief_weights = {profile: uniform for profile in RIVAL_PROFILES}

    @property
    def belief_weights(self) -> dict[str, float]:
        return dict(self._belief_weights)

    @property
    def dominant_profile(self) -> RivalProfileName:
        return max(RIVAL_PROFILES, key=lambda p: self._belief_weights[p])

    def observe_reaction(
        self,
        client_discount_pct: float,
        observed_rival_discount_pct: float,
    ) -> dict[str, float]:
        self._belief_weights = update_beliefs(
            self._belief_weights,
            client_discount_pct=client_discount_pct,
            observed_rival_discount_pct=observed_rival_discount_pct,
        )
        return self.belief_weights

    def predict_next_price(
        self,
        client_price: float,
        client_prev_price: float,
        rival_current_price: float,
        rival_anchor_price: float,
        rival_floor_price: float,
    ) -> float:
        client_p = _validate_finite_float(client_price, "client_price")
        client_prev_p = _validate_finite_float(client_prev_price, "client_prev_price")
        rival_curr_p = _validate_finite_float(rival_current_price, "rival_current_price")
        rival_anc_p = _validate_finite_float(rival_anchor_price, "rival_anchor_price")
        rival_flr_p = _validate_finite_float(rival_floor_price, "rival_floor_price")

        if client_p <= 0.0:
            raise ValueError("client_price must be > 0.0")
        if rival_curr_p < 0.0:
            raise ValueError("rival_current_price must be >= 0.0")
        if rival_anc_p < 0.0:
            raise ValueError("rival_anchor_price must be >= 0.0")
        if rival_flr_p < 0.0:
            raise ValueError("rival_floor_price must be >= 0.0")

        client_cut_frac = (
            max(0.0, (client_prev_p - client_p) / client_prev_p)
            if client_prev_p > 0.0
            else 0.0
        )

        floor = max(0.0, rival_flr_p)
        anchor = max(floor, rival_anc_p) if rival_anc_p > 0.0 else max(floor, rival_curr_p)
        upper_bound = max(anchor, rival_curr_p, floor)

        # 1. Aggressive Undercutter
        if client_cut_frac > 0.01:
            target_agg = max(floor, client_p * 0.94)
        else:
            target_agg = max(floor, min(anchor * 0.90, client_p * 0.94))
        p_agg = rival_curr_p + 0.22 * (target_agg - rival_curr_p)

        # 2. Tit-for-Tat / Discount Follower
        if client_cut_frac > 0.01:
            target_tft = max(
                floor,
                min(rival_curr_p * (1.0 - client_cut_frac), client_p * 0.99),
            )
        else:
            target_tft = max(floor, 0.70 * rival_curr_p + 0.30 * anchor)
        p_tft = rival_curr_p + 0.18 * (target_tft - rival_curr_p)

        # 3. Steady / Premium Holder
        target_steady = anchor
        p_steady = rival_curr_p + 0.18 * (target_steady - rival_curr_p)

        w = self._belief_weights
        blended = (
            w[AGGRESSIVE_UNDERCUTTER] * p_agg
            + w[TIT_FOR_TAT] * p_tft
            + w[STEADY_PREMIUM] * p_steady
        )
        return min(upper_bound, max(floor, blended))

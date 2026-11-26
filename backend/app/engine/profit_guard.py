from __future__ import annotations

import math
from typing import Any

from app.engine.types import GuardrailResult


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


def compute_min_price(
    cogs: float,
    min_margin_floor: float,
    incremental_cost: float = 0.0,
) -> float:
    """Compute exact minimum safe price P_min = (COGS + incremental_cost) / (1 - min_margin_floor)."""
    cogs_f = _validate_finite_float(cogs, "cogs")
    floor_f = _validate_finite_float(min_margin_floor, "min_margin_floor")
    inc_f = _validate_finite_float(incremental_cost, "incremental_cost")

    if cogs_f < 0.0:
        raise ValueError("cogs must be >= 0.0")
    if inc_f < 0.0:
        raise ValueError("incremental_cost must be >= 0.0")
    if not (0.0 <= floor_f < 1.0):
        raise ValueError("min_margin_floor must satisfy 0.0 <= min_margin_floor < 1.0")

    return (cogs_f + inc_f) / (1.0 - floor_f)


def compute_cent_min_price(
    cogs: float,
    min_margin_floor: float,
    incremental_cost: float = 0.0,
) -> float:
    """Compute cent-ceiling minimum safe price guaranteeing actual gross margin >= min_margin_floor."""
    cogs_f = _validate_finite_float(cogs, "cogs")
    floor_f = _validate_finite_float(min_margin_floor, "min_margin_floor")
    inc_f = _validate_finite_float(incremental_cost, "incremental_cost")

    raw_min = compute_min_price(cogs_f, floor_f, inc_f)
    if raw_min <= 0.0:
        return 0.0

    cent_price = max(0.01, math.ceil(raw_min * 100.0 - 1e-9) / 100.0)
    if compute_gross_margin(cent_price, cogs_f, inc_f) + 1e-12 < floor_f:
        cent_price = round(cent_price + 0.01, 2)
    return cent_price


def compute_gross_margin(
    price: float,
    cogs: float,
    incremental_cost: float = 0.0,
) -> float:
    """Compute gross margin as a decimal fraction: (price - (cogs + incremental_cost)) / price."""
    price_f = _validate_finite_float(price, "price")
    cogs_f = _validate_finite_float(cogs, "cogs")
    inc_f = _validate_finite_float(incremental_cost, "incremental_cost")

    if price_f <= 0.0:
        raise ValueError("price must be > 0.0")
    if cogs_f < 0.0:
        raise ValueError("cogs must be >= 0.0")
    if inc_f < 0.0:
        raise ValueError("incremental_cost must be >= 0.0")

    return (price_f - (cogs_f + inc_f)) / price_f


def enforce_floor(
    candidate_price: float,
    cogs: float,
    min_margin_floor: float,
    incremental_cost: float = 0.0,
) -> GuardrailResult:
    """Clamp candidate_price up to the Profit Guard minimum safe price if it breaches the floor."""
    cand_f = _validate_finite_float(candidate_price, "candidate_price")
    cogs_f = _validate_finite_float(cogs, "cogs")
    floor_f = _validate_finite_float(min_margin_floor, "min_margin_floor")
    inc_f = _validate_finite_float(incremental_cost, "incremental_cost")

    if cand_f < 0.0:
        raise ValueError("candidate_price must be >= 0.0")

    raw_min = compute_min_price(cogs_f, floor_f, inc_f)

    if cand_f + 1e-12 < raw_min:
        was_clamped = True
        is_feasible_unclamped = False
        guarded_price = raw_min
        warning: str | None = (
            f"Candidate price ${cand_f:.2f} breached Profit Guard floor "
            f"${raw_min:.2f} ({floor_f * 100.0:.1f}% min margin); "
            f"clamped to ${guarded_price:.2f}."
        )
    else:
        was_clamped = False
        is_feasible_unclamped = True
        guarded_price = cand_f
        warning = None

    if guarded_price > 0.0:
        margin_pct = round(
            compute_gross_margin(guarded_price, cogs_f, inc_f) * 100.0, 2
        )
    else:
        margin_pct = 0.0

    return GuardrailResult(
        guarded_price=guarded_price,
        min_safe_price=raw_min,
        was_clamped=was_clamped,
        margin_pct=margin_pct,
        is_feasible_unclamped=is_feasible_unclamped,
        warning=warning,
    )

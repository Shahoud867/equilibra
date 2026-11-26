from __future__ import annotations

import pytest

from app.engine import (
    GuardrailResult,
    compute_gross_margin,
    compute_min_price,
    enforce_floor,
)


def test_compute_min_price_exact_and_with_bundle_cost() -> None:
    assert compute_min_price(cogs=12.0, min_margin_floor=0.40) == pytest.approx(20.0)
    assert compute_min_price(
        cogs=12.0, min_margin_floor=0.40, incremental_cost=3.0
    ) == pytest.approx(25.0)
    assert compute_min_price(cogs=24.50, min_margin_floor=0.38) == pytest.approx(
        24.50 / 0.62
    )


def test_compute_gross_margin_identity_at_floor() -> None:
    cases = [
        (11.50, 0.42, 0.0),
        (11.50, 0.42, 2.10),
        (24.50, 0.38, 2.40),
        (16.80, 0.55, 3.50),
        (10.00, 0.00, 0.0),
    ]
    for cogs, floor, inc in cases:
        min_p = compute_min_price(cogs, floor, inc)
        assert compute_gross_margin(min_p, cogs, inc) == pytest.approx(
            floor, abs=1e-12
        )


def test_enforce_floor_unclamped_feasible() -> None:
    res = enforce_floor(candidate_price=40.0, cogs=15.0, min_margin_floor=0.40)
    assert isinstance(res, GuardrailResult)
    assert res.was_clamped is False
    assert res.is_feasible_unclamped is True
    assert res.guarded_price == pytest.approx(40.0)
    assert res.min_safe_price == pytest.approx(25.0)
    assert res.margin_pct == pytest.approx(62.5)
    assert res.warning is None


def test_enforce_floor_clamps_extreme_discounts() -> None:
    # Base SKU price $50.00, COGS $20.00, min floor 40% -> min_safe_price = $33.3333...
    for discount_pct in (0.40, 0.60):
        cand = 50.0 * (1.0 - discount_pct)
        res = enforce_floor(candidate_price=cand, cogs=20.0, min_margin_floor=0.40)
        assert res.was_clamped is True
        assert res.is_feasible_unclamped is False
        assert res.guarded_price >= res.min_safe_price
        assert res.guarded_price == pytest.approx(20.0 / 0.60)
        assert res.margin_pct >= 40.0
        assert res.warning is not None and "Profit Guard" in res.warning


def test_enforce_floor_bundle_incremental_cost() -> None:
    no_bundle = enforce_floor(candidate_price=22.0, cogs=12.0, min_margin_floor=0.40)
    assert no_bundle.was_clamped is False
    assert no_bundle.is_feasible_unclamped is True
    assert no_bundle.guarded_price == pytest.approx(22.0)

    with_bundle = enforce_floor(
        candidate_price=22.0,
        cogs=12.0,
        min_margin_floor=0.40,
        incremental_cost=3.0,
    )
    assert with_bundle.was_clamped is True
    assert with_bundle.is_feasible_unclamped is False
    assert with_bundle.min_safe_price == pytest.approx(25.0)
    assert with_bundle.guarded_price == pytest.approx(25.0)
    assert with_bundle.margin_pct >= 40.0
    assert with_bundle.warning is not None


def test_profit_guard_zero_cogs_and_zero_floor_edges() -> None:
    res1 = enforce_floor(candidate_price=20.0, cogs=0.0, min_margin_floor=0.0)
    assert res1.min_safe_price == pytest.approx(0.0)
    assert res1.guarded_price == pytest.approx(20.0)
    assert res1.was_clamped is False
    assert res1.margin_pct == pytest.approx(100.0)

    res2 = enforce_floor(candidate_price=0.0, cogs=0.0, min_margin_floor=0.0)
    assert res2.min_safe_price == pytest.approx(0.0)
    assert res2.guarded_price == pytest.approx(0.0)
    assert res2.was_clamped is False
    assert res2.margin_pct == pytest.approx(0.0)

    # Zero margin floor with positive COGS still enforces break-even guard (price >= COGS)
    res3 = enforce_floor(candidate_price=8.0, cogs=10.0, min_margin_floor=0.0)
    assert res3.was_clamped is True
    assert res3.min_safe_price == pytest.approx(10.0)
    assert res3.guarded_price == pytest.approx(10.0)
    assert res3.margin_pct == pytest.approx(0.0)


def test_profit_guard_rejects_invalid_and_non_finite_inputs() -> None:
    with pytest.raises(ValueError):
        compute_min_price(cogs=-1.0, min_margin_floor=0.35)
    with pytest.raises(ValueError):
        compute_min_price(cogs=10.0, min_margin_floor=0.35, incremental_cost=-0.1)
    with pytest.raises(ValueError):
        compute_min_price(cogs=10.0, min_margin_floor=-0.01)
    with pytest.raises(ValueError):
        compute_min_price(cogs=10.0, min_margin_floor=1.0)
    with pytest.raises(ValueError):
        compute_min_price(cogs=10.0, min_margin_floor=1.2)

    with pytest.raises(ValueError):
        enforce_floor(candidate_price=-5.0, cogs=10.0, min_margin_floor=0.35)
    with pytest.raises(ValueError):
        compute_gross_margin(price=0.0, cogs=10.0)
    with pytest.raises(ValueError):
        compute_gross_margin(price=-10.0, cogs=5.0)

    for bad in (float("nan"), float("inf"), float("-inf"), True, False):
        with pytest.raises(ValueError):
            compute_min_price(cogs=bad, min_margin_floor=0.35)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            compute_min_price(cogs=10.0, min_margin_floor=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            enforce_floor(candidate_price=bad, cogs=10.0, min_margin_floor=0.35)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            compute_gross_margin(price=bad, cogs=10.0)  # type: ignore[arg-type]

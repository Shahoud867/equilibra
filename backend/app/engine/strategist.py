from __future__ import annotations

import math
from typing import Any, Sequence

import numpy as np

from app.engine.profit_guard import (
    compute_cent_min_price,
    compute_gross_margin,
    compute_min_price,
    enforce_floor,
)
from app.engine.rival_predictor import RivalPredictorAgent, _normalize_beliefs
from app.engine.shopper_model import compute_mnl_demand
from app.engine.types import (
    AGGRESSIVE_UNDERCUTTER,
    STRATEGY_LABELS,
    STRATEGY_ORDER,
    TIT_FOR_TAT,
    EquilibriumStrategyName,
    RivalOffer,
    RivalSimInput,
    SimulationResult,
    SkuSimInput,
    StrategyPayoffResult,
    StrategyRoundResult,
    TrajectoryPointResult,
)

_TIE_PREFERENCE: dict[EquilibriumStrategyName, int] = {
    "hold_price": 0,
    "hold_plus_bundle": 1,
    "stockout_price_uplift": 2,
    "blind_match_discount": 3,
}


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


def _cent_ceil(value: float) -> float:
    return max(0.0, math.ceil(value * 100.0 - 1e-12) / 100.0)


def _detect_converged_round(
    series_by_strategy: dict[EquilibriumStrategyName, list[StrategyRoundResult]],
    total_rounds: int,
) -> int:
    if total_rounds < 6:
        return total_rounds

    max_candidate = max(1, total_rounds - 5)
    for t_idx in range(1, max_candidate + 1):
        converged_all = True
        for strat_key in STRATEGY_ORDER:
            series = series_by_strategy[strat_key]
            for k in range(t_idx, total_rounds):
                prev = series[k - 1]
                curr = series[k]
                p_rel = abs(curr.client_price - prev.client_price) / max(
                    prev.client_price, 1.0
                )
                prof_rel = abs(curr.client_30d_profit - prev.client_30d_profit) / max(
                    abs(prev.client_30d_profit), 1.0
                )
                if max(p_rel, prof_rel) >= 2e-3:
                    converged_all = False
                    break
            if not converged_all:
                break
        if converged_all:
            return t_idx + 1  # 1-indexed round number

    return total_rounds


def simulate_sku_equilibrium(
    sku_input: SkuSimInput,
    rivals: Sequence[RivalSimInput],
    rounds: int = 50,
    what_if_discount_pct: float = 0.0,
    simulate_rival_stockout: bool = False,
) -> SimulationResult:
    """Run N-round (>=50) Fictitious Play / Best-Response simulation integrating Agents 2, 3, and 4."""
    if isinstance(rounds, bool) or not isinstance(rounds, int) or rounds < 50:
        raise ValueError("rounds must be an integer >= 50")

    what_if_pct = _validate_finite_float(what_if_discount_pct, "what_if_discount_pct")
    if not (-60.0 <= what_if_pct <= 60.0):
        raise ValueError("what_if_discount_pct must be within [-60.0, 60.0]")

    sku_price = _validate_finite_float(sku_input.price, "sku_input.price")
    sku_cogs = _validate_finite_float(sku_input.cogs, "sku_input.cogs")
    sku_floor = _validate_finite_float(
        sku_input.min_margin_floor, "sku_input.min_margin_floor"
    )
    bundle_cost = _validate_finite_float(sku_input.bundle_cost, "sku_input.bundle_cost")
    bundle_val = _validate_finite_float(
        sku_input.bundle_perceived_value, "sku_input.bundle_perceived_value"
    )
    ps_share = _validate_finite_float(
        sku_input.price_sensitive_share, "sku_input.price_sensitive_share"
    )

    if sku_price <= 0.0:
        raise ValueError("sku_input.price must be > 0.0")
    if sku_cogs < 0.0:
        raise ValueError("sku_input.cogs must be >= 0.0")
    if not (0.0 <= sku_floor < 1.0):
        raise ValueError("sku_input.min_margin_floor must be in [0.0, 1.0)")
    if isinstance(sku_input.monthly_baseline_units, bool) or sku_input.monthly_baseline_units < 0:
        raise ValueError("sku_input.monthly_baseline_units must be >= 0")
    if bundle_cost < 0.0 or bundle_val < 0.0:
        raise ValueError("bundle_cost and bundle_perceived_value must be >= 0.0")
    if not (0.0 <= ps_share <= 1.0):
        raise ValueError("price_sensitive_share must be within [0.0, 1.0]")

    explicit_mkt_vol: float | None = None
    if sku_input.market_volume is not None:
        explicit_mkt_vol = _validate_finite_float(
            sku_input.market_volume, "sku_input.market_volume"
        )
        if explicit_mkt_vol <= 0.0:
            raise ValueError("sku_input.market_volume must be > 0.0")

    # Prepare perturbed rival specifications
    adj_rivals: list[dict[str, Any]] = []
    for r in rivals:
        r_curr = _validate_finite_float(r.current_price, f"rival[{r.name!r}].current_price")
        if r_curr < 0.0:
            raise ValueError(f"rival[{r.name!r}].current_price must be >= 0.0")

        r_comp = (
            _validate_finite_float(r.compare_at_price, f"rival[{r.name!r}].compare_at_price")
            if r.compare_at_price is not None
            else None
        )
        if r_comp is not None and r_comp < 0.0:
            raise ValueError(f"rival[{r.name!r}].compare_at_price must be >= 0.0")

        if what_if_pct < 0.0:
            cut = abs(what_if_pct) / 100.0
            sim_price = max(0.0, r_curr * (1.0 - cut))
        elif what_if_pct > 0.0:
            sim_price = max(0.0, r_curr * (1.0 + what_if_pct / 100.0))
        else:
            sim_price = r_curr

        r_anchor = max(r_comp if r_comp is not None else r_curr, r_curr, sim_price)
        if r.floor_price is not None:
            r_floor = _validate_finite_float(r.floor_price, f"rival[{r.name!r}].floor_price")
            if r_floor < 0.0:
                raise ValueError(f"rival[{r.name!r}].floor_price must be >= 0.0")
        else:
            r_floor = min(sim_price, sku_cogs * 1.15)

        norm_beliefs = (
            _normalize_beliefs(r.belief_weights)
            if r.belief_weights is not None
            else None
        )

        adj_rivals.append(
            {
                "rival_id": r.rival_id,
                "name": r.name,
                "profile_type": r.profile_type,
                "belief_weights": norm_beliefs,
                "orig_price": r_curr,
                "sim_price": sim_price,
                "anchor_price": r_anchor,
                "floor_price": r_floor,
                "discount_pct": max(0.0, _validate_finite_float(r.discount_pct, "discount_pct")),
                "available": bool(r.available),
            }
        )

    if not adj_rivals and what_if_pct != 0.0:
        sim_price = sku_price * max(0.1, 1.0 + what_if_pct / 100.0)
        adj_rivals.append(
            {
                "rival_id": "what_if_challenger",
                "name": "What-If Market Challenger",
                "profile_type": TIT_FOR_TAT,
                "belief_weights": None,
                "orig_price": sku_price,
                "sim_price": sim_price,
                "anchor_price": max(sku_price, sim_price),
                "floor_price": min(sim_price, sku_cogs * 1.15),
                "discount_pct": abs(what_if_pct) if what_if_pct < 0.0 else 0.0,
                "available": True,
            }
        )

    if simulate_rival_stockout and adj_rivals and all(r["available"] for r in adj_rivals):
        lowest_idx = min(range(len(adj_rivals)), key=lambda idx: adj_rivals[idx]["sim_price"])
        adj_rivals[lowest_idx]["available"] = False

    # Demand scale calibration (at baseline pre-what-if, pre-stockout rival prices)
    if explicit_mkt_vol is not None:
        effective_market_volume = explicit_mkt_vol
    elif sku_input.monthly_baseline_units > 0:
        pre_stockout_offers = [
            RivalOffer(
                rival_id=r["rival_id"],
                name=r["name"],
                price=r["orig_price"],
                available=True,
                discount_pct=r["discount_pct"],
                profile_type=r["profile_type"],
            )
            for r in adj_rivals
        ]
        base_demand = compute_mnl_demand(
            client_price=sku_price,
            bundle_perceived_value=0.0,
            rival_offers=pre_stockout_offers,
            market_volume=1.0,
            price_sensitive_share=ps_share,
            client_available=True,
            reference_price=sku_price,
        )
        effective_market_volume = sku_input.monthly_baseline_units / max(
            base_demand.client_share, 1e-6
        )
    else:
        effective_market_volume = 0.0

    baseline_30d_profit = round(
        (sku_price - sku_cogs) * sku_input.monthly_baseline_units, 2
    )

    # Profit Guard floors (Agent 2)
    raw_min_safe = compute_min_price(sku_cogs, sku_floor, 0.0)
    base_ceil_min = compute_cent_min_price(sku_cogs, sku_floor, 0.0)
    display_min_safe = base_ceil_min

    bundle_raw_min = compute_min_price(sku_cogs, sku_floor, bundle_cost)
    bundle_ceil_min = compute_cent_min_price(sku_cogs, sku_floor, bundle_cost)

    def _safe_round_price(guarded_price: float, ceil_min: float) -> float:
        return max(round(guarded_price, 2), display_min_safe, ceil_min, 0.01)

    in_stock_initial_prices = [r["sim_price"] for r in adj_rivals if r["available"]]
    min_in_stock_sim_price = (
        min(in_stock_initial_prices) if in_stock_initial_prices else sku_price
    )
    stockout_rivals = [r["name"] for r in adj_rivals if not r["available"]]
    stockout_count = len(stockout_rivals)

    promo_rivals = [
        (
            r["name"],
            max(
                r["discount_pct"],
                (
                    ((sku_price - r["sim_price"]) / sku_price) * 100.0
                    if r["sim_price"] < sku_price
                    else 0.0
                ),
            ),
        )
        for r in adj_rivals
        if r["available"]
        and (
            r["discount_pct"] >= 10.0
            or (what_if_pct < 0.0 and r["sim_price"] < sku_price * 0.92)
        )
    ]

    series_by_strategy: dict[EquilibriumStrategyName, list[StrategyRoundResult]] = {}
    units_by_strategy: dict[EquilibriumStrategyName, list[float]] = {}
    payoffs_by_strategy: dict[EquilibriumStrategyName, StrategyPayoffResult] = {}

    for strat_key in STRATEGY_ORDER:
        extra_cost = bundle_cost if strat_key == "hold_plus_bundle" else 0.0
        strat_bundle_val = bundle_val if strat_key == "hold_plus_bundle" else 0.0
        ceil_min = bundle_ceil_min if strat_key == "hold_plus_bundle" else base_ceil_min
        strat_raw_min = bundle_raw_min if strat_key == "hold_plus_bundle" else raw_min_safe

        predictors = [
            RivalPredictorAgent(
                rival_id=r["rival_id"],
                name=r["name"],
                belief_weights=r["belief_weights"],
                profile_type=r["profile_type"],
            )
            for r in adj_rivals
        ]
        r_prices = [float(r["sim_price"]) for r in adj_rivals]
        fp_r_prices = list(r_prices)
        r_anchors = [float(r["anchor_price"]) for r in adj_rivals]
        r_floors = [float(r["floor_price"]) for r in adj_rivals]
        r_avails = [bool(r["available"]) for r in adj_rivals]

        init_guard = enforce_floor(sku_price, sku_cogs, sku_floor, extra_cost)
        c_price = init_guard.guarded_price
        c_prev = c_price
        any_clamped = init_guard.was_clamped

        round_series: list[StrategyRoundResult] = []
        round_units: list[float] = []

        for rnd in range(1, rounds + 1):
            in_stock_cur = [r_prices[i] for i in range(len(adj_rivals)) if r_avails[i]]

            if strat_key == "blind_match_discount":
                min_r = min(in_stock_cur) if in_stock_cur else sku_price
                raw_target = min(sku_price, min_r)
                step = 0.65
            elif strat_key == "hold_price":
                raw_target = sku_price
                step = 0.40
            elif strat_key == "hold_plus_bundle":
                raw_target = sku_price
                step = 0.40
            else:  # stockout_price_uplift
                lo_grid = max(sku_price, strat_raw_min)
                max_up = 1.12 if stockout_count > 0 else 1.02
                hi_grid = max(sku_price * max_up, strat_raw_min)
                grid_prices = np.linspace(lo_grid, hi_grid, 13)
                fp_offers = [
                    RivalOffer(
                        rival_id=adj_rivals[i]["rival_id"],
                        name=adj_rivals[i]["name"],
                        price=fp_r_prices[i],
                        available=r_avails[i],
                        discount_pct=adj_rivals[i]["discount_pct"],
                        profile_type=adj_rivals[i]["profile_type"],
                    )
                    for i in range(len(adj_rivals))
                ]
                best_cand = float(grid_prices[0])
                best_obj = -float("inf")
                for cand in grid_prices:
                    cand_f = float(cand)
                    d_cand = compute_mnl_demand(
                        client_price=cand_f,
                        bundle_perceived_value=0.0,
                        rival_offers=fp_offers,
                        market_volume=effective_market_volume,
                        price_sensitive_share=ps_share,
                        client_available=True,
                        reference_price=sku_price,
                    )
                    obj = (cand_f - sku_cogs) * d_cand.client_units
                    if obj > best_obj + 1e-9:
                        best_obj = obj
                        best_cand = cand_f
                raw_target = best_cand
                step = 0.40

            target_guard = enforce_floor(raw_target, sku_cogs, sku_floor, extra_cost)
            if target_guard.was_clamped:
                any_clamped = True

            stepped = c_price + step * (target_guard.guarded_price - c_price)
            step_guard = enforce_floor(stepped, sku_cogs, sku_floor, extra_cost)
            if step_guard.was_clamped:
                any_clamped = True
            next_c = step_guard.guarded_price

            # Rival predictor reactions (Agent 3) + Fictitious Play empirical belief update
            new_r_prices: list[float] = []
            for idx in range(len(adj_rivals)):
                if not r_avails[idx]:
                    new_r_prices.append(r_prices[idx])
                    continue
                pred_r = predictors[idx].predict_next_price(
                    client_price=next_c,
                    client_prev_price=c_prev,
                    rival_current_price=r_prices[idx],
                    rival_anchor_price=r_anchors[idx],
                    rival_floor_price=r_floors[idx],
                )
                updated_r = max(0.0, r_prices[idx] + 0.45 * (pred_r - r_prices[idx]))
                new_r_prices.append(updated_r)
                w_t = max(1.0 / (rnd + 1), 0.35)
                fp_r_prices[idx] = (1.0 - w_t) * fp_r_prices[idx] + w_t * updated_r

            r_prices = new_r_prices

            offers = [
                RivalOffer(
                    rival_id=adj_rivals[i]["rival_id"],
                    name=adj_rivals[i]["name"],
                    price=r_prices[i],
                    available=r_avails[i],
                    discount_pct=adj_rivals[i]["discount_pct"],
                    profile_type=adj_rivals[i]["profile_type"],
                )
                for i in range(len(adj_rivals))
            ]
            demand = compute_mnl_demand(
                client_price=next_c,
                bundle_perceived_value=strat_bundle_val,
                rival_offers=offers,
                market_volume=effective_market_volume,
                price_sensitive_share=ps_share,
                client_available=True,
                reference_price=sku_price,
            )

            rounded_c = _safe_round_price(next_c, ceil_min)
            unit_margin = rounded_c - (sku_cogs + extra_cost)
            profit_30d = unit_margin * demand.client_units

            in_stock_r = [r_prices[i] for i in range(len(adj_rivals)) if r_avails[i]]
            avg_r = sum(in_stock_r) / len(in_stock_r) if in_stock_r else 0.0

            round_series.append(
                StrategyRoundResult(
                    client_price=rounded_c,
                    rival_avg_price=round(avg_r, 2),
                    client_30d_profit=round(profit_30d, 2),
                )
            )
            round_units.append(demand.client_units)

            c_prev = c_price
            c_price = next_c

        series_by_strategy[strat_key] = round_series
        units_by_strategy[strat_key] = round_units

        tail_series = round_series[-10:]
        tail_units = round_units[-10:]
        avg_profit = sum(pt.client_30d_profit for pt in tail_series) / len(tail_series)
        avg_units = sum(tail_units) / len(tail_units)
        last_pt = round_series[-1]

        rec_price = _safe_round_price(last_pt.client_price, ceil_min)
        rev_30d = rec_price * avg_units
        gm_pct = compute_gross_margin(rec_price, sku_cogs, extra_cost) * 100.0
        delta_usd = avg_profit - baseline_30d_profit
        delta_pct = (
            (delta_usd / baseline_30d_profit) * 100.0
            if baseline_30d_profit > 0.0
            else 0.0
        )

        payoffs_by_strategy[strat_key] = StrategyPayoffResult(
            strategy=strat_key,
            label=STRATEGY_LABELS[strat_key],
            recommended_price=rec_price,
            rival_avg_response_price=last_pt.rival_avg_price,
            expected_monthly_units=round(avg_units, 1),
            projected_30d_revenue=round(rev_30d, 2),
            projected_30d_profit=round(avg_profit, 2),
            profit_vs_baseline_usd=round(delta_usd, 2),
            profit_vs_baseline_pct=round(delta_pct, 2),
            gross_margin_pct=round(gm_pct, 2),
            was_floor_clamped=any_clamped,
            is_equilibrium=False,
            summary="",
        )

    # Equilibrium selection with tie-breaking preferring hold_price over blind_match_discount
    eligible_keys: tuple[EquilibriumStrategyName, ...] = (
        STRATEGY_ORDER
        if stockout_count > 0
        else ("hold_price", "hold_plus_bundle", "blind_match_discount")
    )
    best_strategy = max(
        eligible_keys,
        key=lambda k: (
            round(payoffs_by_strategy[k].projected_30d_profit, 2),
            -_TIE_PREFERENCE[k],
        ),
    )

    bundle_label = sku_input.bundle_name or "Value Bundle"
    finalized_payoffs: dict[str, StrategyPayoffResult] = {}
    for strat_key in STRATEGY_ORDER:
        p_res = payoffs_by_strategy[strat_key]
        is_eq = strat_key == best_strategy
        if strat_key == "blind_match_discount":
            if p_res.was_floor_clamped:
                summary = (
                    f"Matching ${min_in_stock_sim_price:.2f} breaches the margin floor; "
                    f"Profit Guard clamped to ${p_res.recommended_price:.2f} "
                    f"({p_res.gross_margin_pct:.1f}% gross margin)."
                )
            else:
                summary = (
                    f"Matching ${min_in_stock_sim_price:.2f} triggers rival retaliation and "
                    f"compresses gross margin to {p_res.gross_margin_pct:.1f}%."
                )
        elif strat_key == "hold_price":
            summary = (
                f"Holding ${p_res.recommended_price:.2f} avoids a price war and "
                f"preserves brand-loyal margin."
            )
        elif strat_key == "hold_plus_bundle":
            summary = (
                f"Adding '{bundle_label}' (${bundle_cost:.2f} cost, "
                f"${bundle_val:.2f} perceived value) lifts conversion without discounting."
            )
        else:
            summary = (
                f"Captures spillover demand via safe price lift to "
                f"${p_res.recommended_price:.2f} above floor ${display_min_safe:.2f}."
            )

        finalized_payoffs[strat_key] = StrategyPayoffResult(
            strategy=p_res.strategy,
            label=p_res.label,
            recommended_price=p_res.recommended_price,
            rival_avg_response_price=p_res.rival_avg_response_price,
            expected_monthly_units=p_res.expected_monthly_units,
            projected_30d_revenue=p_res.projected_30d_revenue,
            projected_30d_profit=p_res.projected_30d_profit,
            profit_vs_baseline_usd=p_res.profit_vs_baseline_usd,
            profit_vs_baseline_pct=p_res.profit_vs_baseline_pct,
            gross_margin_pct=p_res.gross_margin_pct,
            was_floor_clamped=p_res.was_floor_clamped,
            is_equilibrium=is_eq,
            summary=summary,
        )

    eq_payoff = finalized_payoffs[best_strategy]

    # Dynamic convergence detection
    converged_round = _detect_converged_round(series_by_strategy, rounds)

    # Dynamic Price War Risk Score (0..100)
    in_stock_rivals = [r for r in adj_rivals if r["available"]]
    if not in_stock_rivals:
        risk_score = 10.0
    else:
        intensities: list[float] = []
        for r in in_stock_rivals:
            bw = r["belief_weights"]
            if bw is not None:
                intensity = bw[AGGRESSIVE_UNDERCUTTER] + 0.5 * bw[TIT_FOR_TAT]
            elif r["profile_type"] == AGGRESSIVE_UNDERCUTTER:
                intensity = 0.85
            elif r["profile_type"] == TIT_FOR_TAT:
                intensity = 0.50
            else:
                intensity = 0.15
            intensities.append(intensity)

        agg_intensity = sum(intensities) / len(intensities)
        max_cut_pct = max(
            0.0, ((sku_price - min_in_stock_sim_price) / sku_price) * 100.0
        )
        hold_profit = finalized_payoffs["hold_price"].projected_30d_profit
        match_profit = finalized_payoffs["blind_match_discount"].projected_30d_profit
        erosion_pct = max(
            0.0, ((hold_profit - match_profit) / max(abs(hold_profit), 1.0)) * 100.0
        )
        risk_score = round(
            min(
                100.0,
                max(
                    0.0,
                    12.0 + 42.0 * agg_intensity + 1.1 * max_cut_pct + 0.35 * erosion_pct,
                ),
            ),
            1,
        )

    # Explanation string (why_behind_move)
    if stockout_rivals and best_strategy == "stockout_price_uplift":
        uplift_pct = ((eq_payoff.recommended_price / sku_price) - 1.0) * 100.0
        why_behind_move = (
            f"{', '.join(stockout_rivals)} is currently out of stock, redistributing "
            f"shopper demand to in-stock listings. A Profit-Guard-safe {uplift_pct:+.1f}% "
            f"uplift to ${eq_payoff.recommended_price:.2f} (above floor ${display_min_safe:.2f}) "
            f"projects ${eq_payoff.profit_vs_baseline_usd:+,.2f}/mo vs baseline."
        )
    elif promo_rivals:
        r_name, r_disc = promo_rivals[0]
        match_m = finalized_payoffs["blind_match_discount"]
        why_behind_move = (
            f"{r_name} is running a -{r_disc:.0f}% promo (${min_in_stock_sim_price:.2f}), "
            f"but blind-matching drops 30-day profit to ${match_m.projected_30d_profit:,.2f} "
            f"({match_m.profit_vs_baseline_pct:+.1f}%) due to rival retaliation. "
            f"Selecting {eq_payoff.label} at ${eq_payoff.recommended_price:.2f} protects the "
            f"${display_min_safe:.2f} margin floor and delivers "
            f"${eq_payoff.projected_30d_profit:,.2f}/mo."
        )
    else:
        why_behind_move = (
            f"{rounds}-round Fictitious Play equilibrium favors {eq_payoff.label} at "
            f"${eq_payoff.recommended_price:.2f} (above Profit Guard floor "
            f"${display_min_safe:.2f}), yielding ${eq_payoff.projected_30d_profit:,.2f}/mo "
            f"without triggering discount retaliation."
        )

    payoff_matrix_dict = {
        "match_discount": finalized_payoffs["blind_match_discount"].to_dict(),
        "hold": finalized_payoffs["hold_price"].to_dict(),
        "agent_equilibrium": eq_payoff.to_dict(),
        "all_strategies": {
            k: finalized_payoffs[k].to_dict() for k in STRATEGY_ORDER
        },
    }

    trajectory_points = [
        TrajectoryPointResult(
            round=idx + 1,
            blind_match_discount=series_by_strategy["blind_match_discount"][idx],
            hold_price=series_by_strategy["hold_price"][idx],
            hold_plus_bundle=series_by_strategy["hold_plus_bundle"][idx],
            stockout_price_uplift=series_by_strategy["stockout_price_uplift"][idx],
        ).to_dict()
        for idx in range(rounds)
    ]

    trajectories_dict = {
        "total_rounds": rounds,
        "converged_round": converged_round,
        "rounds": trajectory_points,
    }

    return SimulationResult(
        what_if_discount_pct=what_if_pct,
        equilibrium_strategy=best_strategy,
        recommended_price=eq_payoff.recommended_price,
        min_safe_price=display_min_safe,
        projected_30d_profit=eq_payoff.projected_30d_profit,
        baseline_30d_profit=baseline_30d_profit,
        projected_30d_upside=round(
            eq_payoff.projected_30d_profit - baseline_30d_profit, 2
        ),
        price_war_risk_score=risk_score,
        converged_round=converged_round,
        total_rounds=rounds,
        payoff_matrix=payoff_matrix_dict,
        trajectories=trajectories_dict,
        why_behind_move=why_behind_move,
        sku_id=sku_input.sku_id,
        workspace_id=sku_input.workspace_id,
    )

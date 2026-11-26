from __future__ import annotations

import math

import pytest

from app.db.seed import SEED_WORKSPACES
from app.engine import (
    AGGRESSIVE_UNDERCUTTER,
    STEADY_PREMIUM,
    TIT_FOR_TAT,
    RivalSimInput,
    SimulationResult,
    SkuSimInput,
    compute_gross_margin,
    simulate_sku_equilibrium,
)


def _seeded_sku_inputs(
    target_sku: str,
) -> tuple[SkuSimInput, list[RivalSimInput]]:
    for ws in SEED_WORKSPACES:
        for sku in ws.skus:
            if sku.sku == target_sku:
                sku_in = SkuSimInput(
                    sku=sku.sku,
                    title=sku.title,
                    price=sku.price,
                    cogs=sku.cogs,
                    min_margin_floor=sku.min_margin_floor,
                    monthly_baseline_units=sku.monthly_baseline_units,
                    bundle_name=sku.bundle_name,
                    bundle_cost=sku.bundle_cost,
                    bundle_perceived_value=sku.bundle_perceived_value,
                    price_sensitive_share=ws.price_sensitive_share,
                )
                rivals_in: list[RivalSimInput] = []
                for snap in sku.rivals:
                    r_spec = ws.rivals[snap.rival_idx]
                    r_price = round(sku.price * snap.price_mult, 2)
                    r_comp = (
                        round(sku.price * snap.compare_mult, 2)
                        if snap.compare_mult is not None
                        else None
                    )
                    r_prev = (
                        round(sku.price * snap.previous_mult, 2)
                        if snap.previous_mult is not None
                        else None
                    )
                    disc = (
                        round(((r_comp - r_price) / r_comp) * 100.0, 2)
                        if r_comp and r_comp > r_price
                        else 0.0
                    )
                    rivals_in.append(
                        RivalSimInput(
                            rival_id=snap.rival_idx,
                            name=r_spec.name,
                            current_price=r_price,
                            belief_weights=dict(r_spec.belief_weights),
                            profile_type=r_spec.profile_type,  # type: ignore[arg-type]
                            compare_at_price=r_comp,
                            previous_price=r_prev,
                            discount_pct=disc,
                            available=snap.available,
                        )
                    )
                return sku_in, rivals_in
    raise AssertionError(f"Seeded SKU {target_sku!r} not found")


def test_profit_guard_enforced_across_all_strategies_and_what_if() -> None:
    sku_in, rivals_in = _seeded_sku_inputs("AV-CREATINE-300")

    for what_if in (0.0, -40.0, -60.0):
        res = simulate_sku_equilibrium(
            sku_in, rivals_in, rounds=50, what_if_discount_pct=what_if
        )
        assert res.recommended_price >= res.min_safe_price
        assert res.recommended_price > 0.0

        for strat_key, payoff in res.payoff_matrix["all_strategies"].items():
            inc = sku_in.bundle_cost if strat_key == "hold_plus_bundle" else 0.0
            assert payoff["recommended_price"] >= res.min_safe_price
            assert (
                compute_gross_margin(payoff["recommended_price"], sku_in.cogs, inc)
                >= sku_in.min_margin_floor - 1e-12
            )

        for pt in res.trajectories["rounds"]:
            for strat_key in (
                "blind_match_discount",
                "hold_price",
                "hold_plus_bundle",
                "stockout_price_uplift",
            ):
                inc = sku_in.bundle_cost if strat_key == "hold_plus_bundle" else 0.0
                cp = pt[strat_key]["client_price"]
                assert cp >= res.min_safe_price
                assert (
                    compute_gross_margin(cp, sku_in.cogs, inc)
                    >= sku_in.min_margin_floor - 1e-12
                )

    # High-floor underpriced SKU: COGS=$25.00, floor=0.80 -> min_safe=$125.00 > price=$35.00
    high_floor_sku = SkuSimInput(
        sku="HIGH-FLOOR",
        title="High Floor SKU",
        price=35.0,
        cogs=25.0,
        min_margin_floor=0.80,
        monthly_baseline_units=150,
        bundle_cost=2.0,
        bundle_perceived_value=8.0,
    )
    high_rivals = [
        RivalSimInput(
            rival_id=1,
            name="Discounter",
            current_price=28.0,
            profile_type=AGGRESSIVE_UNDERCUTTER,
        )
    ]
    high_res = simulate_sku_equilibrium(
        high_floor_sku, high_rivals, rounds=50, what_if_discount_pct=-40.0
    )
    assert high_res.min_safe_price == pytest.approx(125.0)
    assert high_res.recommended_price >= 125.0
    for pt in high_res.trajectories["rounds"]:
        for strat_key in (
            "blind_match_discount",
            "hold_price",
            "hold_plus_bundle",
            "stockout_price_uplift",
        ):
            inc = high_floor_sku.bundle_cost if strat_key == "hold_plus_bundle" else 0.0
            cp = pt[strat_key]["client_price"]
            assert cp >= 125.0
            assert compute_gross_margin(cp, high_floor_sku.cogs, inc) >= 0.80 - 1e-12


def test_profile_differentiation_and_prisoners_dilemma() -> None:
    sku_in = SkuSimInput(
        sku="PD-SKU",
        title="Prisoner Dilemma SKU",
        price=40.0,
        cogs=14.0,
        min_margin_floor=0.38,
        monthly_baseline_units=300,
        bundle_name="Travel Mini",
        bundle_cost=1.80,
        bundle_perceived_value=8.50,
        price_sensitive_share=0.62,
    )

    def _run_isolated(profile: str) -> SimulationResult:
        beliefs = {
            AGGRESSIVE_UNDERCUTTER: 0.90 if profile == AGGRESSIVE_UNDERCUTTER else 0.05,
            TIT_FOR_TAT: 0.90 if profile == TIT_FOR_TAT else 0.05,
            STEADY_PREMIUM: 0.90 if profile == STEADY_PREMIUM else 0.05,
        }
        rival = RivalSimInput(
            rival_id=1,
            name=f"Rival-{profile}",
            current_price=34.0 if profile != STEADY_PREMIUM else 42.0,
            compare_at_price=40.0 if profile != STEADY_PREMIUM else None,
            discount_pct=15.0 if profile != STEADY_PREMIUM else 0.0,
            profile_type=profile,  # type: ignore[arg-type]
            belief_weights=beliefs,
            available=True,
        )
        return simulate_sku_equilibrium(sku_in, [rival], rounds=50)

    res_agg = _run_isolated(AGGRESSIVE_UNDERCUTTER)
    res_tft = _run_isolated(TIT_FOR_TAT)
    res_steady = _run_isolated(STEADY_PREMIUM)

    # Distinct rival response trajectories & risk ordering across all 3 profiles
    agg_resp = res_agg.payoff_matrix["match_discount"]["rival_avg_response_price"]
    tft_resp = res_tft.payoff_matrix["match_discount"]["rival_avg_response_price"]
    steady_resp = res_steady.payoff_matrix["match_discount"]["rival_avg_response_price"]
    assert agg_resp < tft_resp < steady_resp

    assert (
        res_agg.price_war_risk_score
        > res_tft.price_war_risk_score
        > res_steady.price_war_risk_score
    )

    # Prisoner's Dilemma: in a promo war with an aggressive or tit-for-tat rival,
    # Hold / Hold+Bundle strictly beats Blind Match Discount.
    for res in (res_agg, res_tft):
        all_s = res.payoff_matrix["all_strategies"]
        assert (
            all_s["hold_price"]["projected_30d_profit"]
            > all_s["blind_match_discount"]["projected_30d_profit"]
        )
        assert (
            all_s["hold_plus_bundle"]["projected_30d_profit"]
            > all_s["blind_match_discount"]["projected_30d_profit"]
        )
        assert res.equilibrium_strategy in ("hold_price", "hold_plus_bundle")


def test_stockout_price_uplift_positive_lift() -> None:
    # 1. Seeded stockout SKUs
    for sku_code in ("AV-WHEY-2LB", "RC-ETHIOPIA-12", "LB-BARRIER-50", "PP-SALMON-16"):
        sku_in, rivals_in = _seeded_sku_inputs(sku_code)
        res = simulate_sku_equilibrium(sku_in, rivals_in, rounds=50)
        uplift = res.payoff_matrix["all_strategies"]["stockout_price_uplift"]
        hold = res.payoff_matrix["hold"]
        assert res.equilibrium_strategy == "stockout_price_uplift"
        assert uplift["profit_vs_baseline_usd"] > 0.0
        assert uplift["projected_30d_profit"] > hold["projected_30d_profit"]
        assert uplift["recommended_price"] > sku_in.price
        assert uplift["recommended_price"] >= res.min_safe_price

    # 2. Synthetic What-If stockout override on a non-stockout SKU
    sku_c, rivals_c = _seeded_sku_inputs("AV-CREATINE-300")
    no_so = simulate_sku_equilibrium(
        sku_c, rivals_c, rounds=50, simulate_rival_stockout=False
    )
    with_so = simulate_sku_equilibrium(
        sku_c, rivals_c, rounds=50, simulate_rival_stockout=True
    )
    so_uplift = with_so.payoff_matrix["all_strategies"]["stockout_price_uplift"]
    no_so_uplift = no_so.payoff_matrix["all_strategies"]["stockout_price_uplift"]
    assert so_uplift["profit_vs_baseline_usd"] > 0.0
    assert so_uplift["projected_30d_profit"] > no_so_uplift["projected_30d_profit"]
    assert so_uplift["recommended_price"] >= with_so.min_safe_price


def test_all_17_seeded_skus_and_schema_hydration() -> None:
    converged_values: list[int] = []
    sku_count = 0

    for ws in SEED_WORKSPACES:
        for sku_spec in ws.skus:
            sku_count += 1
            sku_in, rivals_in = _seeded_sku_inputs(sku_spec.sku)
            res = simulate_sku_equilibrium(sku_in, rivals_in, rounds=50)
            sim_out = res.to_simulation_out(workspace_id=1, sku_id=sku_count)

            assert sim_out.recommended_price >= sim_out.min_safe_price
            assert 0.0 <= sim_out.price_war_risk_score <= 100.0
            assert 1 <= res.converged_round <= 50
            assert len(sim_out.trajectories.rounds) == 50
            converged_values.append(res.converged_round)

            # Verify DB dict adapter
            db_dict = res.to_db_dict(workspace_id=1, sku_id=sku_count)
            assert db_dict["equilibrium_strategy"] == res.equilibrium_strategy
            assert "all_strategies" in db_dict["payoff_matrix_json"]

    assert sku_count == 17
    assert any(c < 50 for c in converged_values)
    assert len(set(converged_values)) > 1

    # Verify rounds=75 returns 75 TrajectoryPoints
    sku_in, rivals_in = _seeded_sku_inputs("LB-VITC-30")
    res_75 = simulate_sku_equilibrium(sku_in, rivals_in, rounds=75)
    sim_out_75 = res_75.to_simulation_out(workspace_id=1, sku_id=1)
    assert res_75.total_rounds == 75
    assert sim_out_75.trajectories.total_rounds == 75
    assert len(sim_out_75.trajectories.rounds) == 75
    assert 1 <= res_75.converged_round <= 75


def test_what_if_slider_and_extreme_edge_cases() -> None:
    sku_in, rivals_in = _seeded_sku_inputs("AV-CREATINE-300")
    r_0 = simulate_sku_equilibrium(sku_in, rivals_in, rounds=50, what_if_discount_pct=0.0)
    r_15 = simulate_sku_equilibrium(
        sku_in, rivals_in, rounds=50, what_if_discount_pct=-15.0
    )
    r_40 = simulate_sku_equilibrium(
        sku_in, rivals_in, rounds=50, what_if_discount_pct=-40.0
    )

    assert r_0.price_war_risk_score < r_15.price_war_risk_score < r_40.price_war_risk_score
    assert (
        r_0.payoff_matrix["match_discount"]["projected_30d_profit"]
        > r_15.payoff_matrix["match_discount"]["projected_30d_profit"]
        >= r_40.payoff_matrix["match_discount"]["projected_30d_profit"]
    )

    # Zero-COGS + $0.00 rival edge case
    zero_sku = SkuSimInput(
        sku="ZERO-COGS",
        title="Digital Guide",
        price=20.0,
        cogs=0.0,
        min_margin_floor=0.0,
        monthly_baseline_units=100,
    )
    zero_rival = [
        RivalSimInput(rival_id=1, name="Free Comp", current_price=0.0, available=True)
    ]
    z_res = simulate_sku_equilibrium(zero_sku, zero_rival, rounds=50)
    z_out = z_res.to_simulation_out(workspace_id=1, sku_id=1)
    assert z_out.min_safe_price == 0.0
    assert z_out.recommended_price > 0.0

    # Monopoly (no rivals) & zero bundle & zero monthly baseline units
    mono_sku = SkuSimInput(
        sku="MONO-0",
        title="Monopoly Zero Units",
        price=30.0,
        cogs=10.0,
        min_margin_floor=0.35,
        monthly_baseline_units=0,
        bundle_cost=0.0,
        bundle_perceived_value=0.0,
    )
    m_res = simulate_sku_equilibrium(mono_sku, [], rounds=50)
    m_out = m_res.to_simulation_out(workspace_id=1, sku_id=1)
    assert m_out.equilibrium_strategy == "hold_price"
    assert m_out.projected_30d_profit == 0.0
    assert math.isfinite(m_out.price_war_risk_score)

    # Validation errors on out-of-range inputs
    with pytest.raises(ValueError):
        simulate_sku_equilibrium(sku_in, rivals_in, rounds=49)
    with pytest.raises(ValueError):
        simulate_sku_equilibrium(sku_in, rivals_in, rounds=50, what_if_discount_pct=-61.0)
    with pytest.raises(ValueError):
        simulate_sku_equilibrium(sku_in, rivals_in, rounds=50, what_if_discount_pct=61.0)
    with pytest.raises(ValueError):
        simulate_sku_equilibrium(
            sku_in, rivals_in, rounds=50, what_if_discount_pct=float("nan")
        )


def test_zero_rival_bundle_lift_what_if_challenger_and_trajectory_maps() -> None:
    # 1. Zero-rival high-value low-cost bundle strictly lifts hold_plus_bundle profit
    sku_no_bnd = SkuSimInput(
        sku="MONO-BND",
        title="Monopoly Bundle SKU",
        price=50.0,
        cogs=16.0,
        min_margin_floor=0.35,
        monthly_baseline_units=180,
        bundle_cost=0.0,
        bundle_perceived_value=0.0,
    )
    sku_with_bnd = SkuSimInput(
        sku="MONO-BND",
        title="Monopoly Bundle SKU",
        price=50.0,
        cogs=16.0,
        min_margin_floor=0.35,
        monthly_baseline_units=180,
        bundle_name="Insulated Shaker",
        bundle_cost=2.0,
        bundle_perceived_value=14.0,
    )
    res_no = simulate_sku_equilibrium(sku_no_bnd, [], rounds=50)
    res_yes = simulate_sku_equilibrium(sku_with_bnd, [], rounds=50)
    assert (
        res_yes.payoff_matrix["all_strategies"]["hold_plus_bundle"]["projected_30d_profit"]
        > res_no.payoff_matrix["all_strategies"]["hold_plus_bundle"]["projected_30d_profit"]
    )

    # 2. Zero-rival What-If -5% vs -20% synthesizes challenger and differentiates match payoffs
    mild = simulate_sku_equilibrium(sku_with_bnd, [], rounds=50, what_if_discount_pct=-5.0)
    severe = simulate_sku_equilibrium(sku_with_bnd, [], rounds=50, what_if_discount_pct=-20.0)
    assert (
        mild.payoff_matrix["match_discount"]["projected_30d_profit"]
        > severe.payoff_matrix["match_discount"]["projected_30d_profit"]
    )
    assert severe.price_war_risk_score > mild.price_war_risk_score

    # 3. Trajectory points expose populated prices & profits dicts
    sim_out = severe.to_simulation_out(workspace_id=1, sku_id=1)
    first_pt = sim_out.trajectories.rounds[0]
    assert set(first_pt.prices.keys()) == {
        "blind_match_discount",
        "hold_price",
        "hold_plus_bundle",
        "stockout_price_uplift",
    }
    assert set(first_pt.profits.keys()) == set(first_pt.prices.keys())
    assert all(p >= sim_out.min_safe_price - 0.01 for p in first_pt.prices.values())

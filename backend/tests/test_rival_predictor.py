from __future__ import annotations

import math

import pytest

from app.engine import (
    AGGRESSIVE_UNDERCUTTER,
    RIVAL_PROFILES,
    STEADY_PREMIUM,
    TIT_FOR_TAT,
    RivalPredictorAgent,
    update_beliefs,
)
from app.schemas.rival import BeliefWeights


def _concentrated_prior(profile: str) -> dict[str, float]:
    return {p: (0.98 if p == profile else 0.01) for p in RIVAL_PROFILES}


def test_archetype_price_responses_under_client_discount() -> None:
    agg = RivalPredictorAgent(
        rival_id=1, name="Agg", belief_weights=_concentrated_prior(AGGRESSIVE_UNDERCUTTER)
    )
    tft = RivalPredictorAgent(
        rival_id=2, name="TFT", belief_weights=_concentrated_prior(TIT_FOR_TAT)
    )
    steady = RivalPredictorAgent(
        rival_id=3, name="Steady", belief_weights=_concentrated_prior(STEADY_PREMIUM)
    )

    pred_agg = agg.predict_next_price(
        client_price=42.5,
        client_prev_price=50.0,
        rival_current_price=50.0,
        rival_anchor_price=50.0,
        rival_floor_price=25.0,
    )
    pred_tft = tft.predict_next_price(
        client_price=42.5,
        client_prev_price=50.0,
        rival_current_price=50.0,
        rival_anchor_price=50.0,
        rival_floor_price=25.0,
    )
    pred_steady = steady.predict_next_price(
        client_price=42.5,
        client_prev_price=50.0,
        rival_current_price=50.0,
        rival_anchor_price=50.0,
        rival_floor_price=25.0,
    )

    assert pred_agg < pred_tft < pred_steady
    assert pred_steady == pytest.approx(50.0, abs=0.05)


def test_archetype_price_responses_when_client_holds() -> None:
    agg = RivalPredictorAgent(
        rival_id=1, name="Agg", belief_weights=_concentrated_prior(AGGRESSIVE_UNDERCUTTER)
    )
    tft = RivalPredictorAgent(
        rival_id=2, name="TFT", belief_weights=_concentrated_prior(TIT_FOR_TAT)
    )
    steady = RivalPredictorAgent(
        rival_id=3, name="Steady", belief_weights=_concentrated_prior(STEADY_PREMIUM)
    )

    pred_agg = agg.predict_next_price(
        client_price=50.0,
        client_prev_price=50.0,
        rival_current_price=50.0,
        rival_anchor_price=50.0,
        rival_floor_price=25.0,
    )
    pred_tft = tft.predict_next_price(
        client_price=50.0,
        client_prev_price=50.0,
        rival_current_price=50.0,
        rival_anchor_price=50.0,
        rival_floor_price=25.0,
    )
    pred_steady = steady.predict_next_price(
        client_price=50.0,
        client_prev_price=50.0,
        rival_current_price=50.0,
        rival_anchor_price=50.0,
        rival_floor_price=25.0,
    )

    assert pred_agg < 50.0
    assert pred_tft >= 49.9
    assert pred_steady == pytest.approx(50.0, abs=0.05)


def test_predict_next_price_preserves_floor_and_anchor_bounds() -> None:
    agent = RivalPredictorAgent(
        rival_id=1, name="Agg", profile_type=AGGRESSIVE_UNDERCUTTER
    )
    pred = agent.predict_next_price(
        client_price=5.0,
        client_prev_price=50.0,
        rival_current_price=26.0,
        rival_anchor_price=50.0,
        rival_floor_price=25.0,
    )
    assert pred >= 25.0
    assert pred <= 50.0


def test_update_beliefs_identifies_each_archetype() -> None:
    uniform = {p: 1.0 / 3.0 for p in RIVAL_PROFILES}

    # 1. Unprovoked aggressive cuts -> AGGRESSIVE_UNDERCUTTER dominates
    b_agg = dict(uniform)
    for _ in range(5):
        b_agg = update_beliefs(
            b_agg, client_discount_pct=0.0, observed_rival_discount_pct=18.0
        )
        BeliefWeights(**b_agg)
    assert b_agg[AGGRESSIVE_UNDERCUTTER] > 0.80

    # 2. Matching client discounts -> TIT_FOR_TAT dominates
    b_tft = dict(uniform)
    for _ in range(5):
        b_tft = update_beliefs(
            b_tft, client_discount_pct=15.0, observed_rival_discount_pct=15.0
        )
        BeliefWeights(**b_tft)
    assert b_tft[TIT_FOR_TAT] > 0.70

    # 3. Holding steady at 0% -> STEADY_PREMIUM rises, AGGRESSIVE_UNDERCUTTER decays
    b_steady = dict(uniform)
    for _ in range(5):
        b_steady = update_beliefs(
            b_steady, client_discount_pct=0.0, observed_rival_discount_pct=0.0
        )
        BeliefWeights(**b_steady)
    assert b_steady[STEADY_PREMIUM] > uniform[STEADY_PREMIUM]
    assert b_steady[STEADY_PREMIUM] > b_steady[TIT_FOR_TAT]
    assert b_steady[AGGRESSIVE_UNDERCUTTER] < 0.05


def test_observe_reaction_updates_agent_state_and_dominant_profile() -> None:
    agent = RivalPredictorAgent(rival_id=10, name="Mystery Rival")
    assert sum(agent.belief_weights.values()) == pytest.approx(1.0)

    agent.observe_reaction(client_discount_pct=0.0, observed_rival_discount_pct=20.0)
    assert agent.dominant_profile == AGGRESSIVE_UNDERCUTTER
    BeliefWeights(**agent.belief_weights)

    # Shift behavior to matching discounts over subsequent observations
    for _ in range(15):
        agent.observe_reaction(client_discount_pct=15.0, observed_rival_discount_pct=15.0)
    assert agent.dominant_profile == TIT_FOR_TAT


def test_rival_predictor_edge_cases() -> None:
    agent = RivalPredictorAgent()

    # client_prev_price <= 0.0 must not raise ZeroDivisionError
    for prev_p in (0.0, -10.0):
        pred = agent.predict_next_price(
            client_price=30.0,
            client_prev_price=prev_p,
            rival_current_price=32.0,
            rival_anchor_price=35.0,
            rival_floor_price=15.0,
        )
        assert math.isfinite(pred)
        assert 15.0 <= pred <= 35.0

    # Extreme discount outlier remains finite and valid BeliefWeights simplex
    outlier = update_beliefs(
        {"aggressive_undercutter": 0.33, "tit_for_tat": 0.34, "steady_premium": 0.33},
        client_discount_pct=0.0,
        observed_rival_discount_pct=95.0,
    )
    assert sum(outlier.values()) == pytest.approx(1.0)
    assert all(math.isfinite(v) and 0.0 <= v <= 1.0 for v in outlier.values())
    BeliefWeights(**outlier)

    # Unnormalized positive weights normalize cleanly
    unnorm_agent = RivalPredictorAgent(
        belief_weights={
            "aggressive_undercutter": 2.0,
            "tit_for_tat": 4.0,
            "steady_premium": 2.0,
        }
    )
    assert sum(unnorm_agent.belief_weights.values()) == pytest.approx(1.0)
    assert unnorm_agent.dominant_profile == TIT_FOR_TAT

    # Point-mass boundary prior remains finite and valid
    pm = update_beliefs(
        {"aggressive_undercutter": 1.0, "tit_for_tat": 0.0, "steady_premium": 0.0},
        client_discount_pct=0.0,
        observed_rival_discount_pct=0.0,
    )
    assert sum(pm.values()) == pytest.approx(1.0)
    assert pm[AGGRESSIVE_UNDERCUTTER] == pytest.approx(1.0)
    BeliefWeights(**pm)

    # Degenerate priors and invalid inputs raise ValueError
    for bad_prior in (
        {"aggressive_undercutter": 0.0, "tit_for_tat": 0.0, "steady_premium": 0.0},
        {"aggressive_undercutter": -0.1, "tit_for_tat": 0.6, "steady_premium": 0.5},
        {"aggressive_undercutter": float("nan"), "tit_for_tat": 0.5, "steady_premium": 0.5},
        {"unknown_profile": 1.0},
    ):
        with pytest.raises(ValueError):
            RivalPredictorAgent(belief_weights=bad_prior)


def test_aggressive_undercutter_flash_promo_mean_reverts_when_client_holds() -> None:
    agg = RivalPredictorAgent(
        rival_id=1, name="AggFlash", belief_weights=_concentrated_prior(AGGRESSIVE_UNDERCUTTER)
    )
    pred = agg.predict_next_price(
        client_price=52.0,
        client_prev_price=52.0,
        rival_current_price=44.0,
        rival_anchor_price=52.0,
        rival_floor_price=20.0,
    )
    # Rival on a -15.4% flash promo ($44 vs $52 anchor) moves back toward 0.90 * anchor ($46.80)
    assert 44.0 < pred <= 46.80

from __future__ import annotations

import math
import random

import pytest

from app.engine import DemandResult, RivalOffer, SegmentDemand, compute_mnl_demand


def test_two_segment_sensitivity_and_brand_loyalty() -> None:
    rivals = [
        RivalOffer(rival_id="r1", name="R1", price=30.0, available=True),
        RivalOffer(rival_id="r2", name="R2", price=32.0, available=True),
    ]

    # When client is priced above rivals ($38 vs $30/$32), increasing price_sensitive_share
    # lowers client_share because price-sensitive shoppers have higher beta (3.10 vs 1.05).
    low_ps = compute_mnl_demand(
        client_price=38.0,
        bundle_perceived_value=0.0,
        rival_offers=rivals,
        market_volume=1000.0,
        price_sensitive_share=0.20,
    )
    high_ps = compute_mnl_demand(
        client_price=38.0,
        bundle_perceived_value=0.0,
        rival_offers=rivals,
        market_volume=1000.0,
        price_sensitive_share=0.80,
    )

    assert isinstance(low_ps, DemandResult)
    assert isinstance(low_ps.segment_breakdown["price_sensitive"], SegmentDemand)
    assert isinstance(low_ps.segment_breakdown["brand_loyal"], SegmentDemand)
    assert high_ps.client_share < low_ps.client_share

    # Price-sensitive segment also exhibits stronger discount elasticity when cutting $38 -> $28
    low_ps_disc = compute_mnl_demand(
        client_price=28.0,
        bundle_perceived_value=0.0,
        rival_offers=rivals,
        market_volume=1000.0,
        price_sensitive_share=0.20,
    )
    high_ps_disc = compute_mnl_demand(
        client_price=28.0,
        bundle_perceived_value=0.0,
        rival_offers=rivals,
        market_volume=1000.0,
        price_sensitive_share=0.80,
    )
    assert (high_ps_disc.client_share - high_ps.client_share) > (
        low_ps_disc.client_share - low_ps.client_share
    )


def test_bundle_utility_lift_and_zero_bundle_identity() -> None:
    rivals = [
        RivalOffer(rival_id="r1", name="R1", price=34.99, available=True),
        RivalOffer(rival_id="r2", name="R2", price=36.00, available=True),
    ]
    base = compute_mnl_demand(
        client_price=34.99,
        bundle_perceived_value=0.0,
        rival_offers=rivals,
        market_volume=500.0,
    )
    base_again = compute_mnl_demand(
        client_price=34.99,
        bundle_perceived_value=0.0,
        rival_offers=rivals,
        market_volume=500.0,
    )
    with_bundle = compute_mnl_demand(
        client_price=34.99,
        bundle_perceived_value=9.0,
        rival_offers=rivals,
        market_volume=500.0,
    )

    assert base.client_share == pytest.approx(base_again.client_share, abs=1e-12)
    assert with_bundle.client_share > base.client_share
    assert with_bundle.client_units > base.client_units
    assert with_bundle.expected_units == pytest.approx(with_bundle.client_units)


def test_stockout_spillover_redistributes_share_cleanly() -> None:
    rivals_all_in = [
        RivalOffer(rival_id="r1", name="R1", price=30.0, available=True),
        RivalOffer(rival_id="r2", name="R2", price=35.0, available=True),
        RivalOffer(rival_id="r3", name="R3", price=80.0, available=True),
    ]
    # Also test client_price < reference_price (e.g., $15 vs avg ~$48.33)
    for client_p in (15.0, 35.0, 45.0):
        for flip_idx in range(len(rivals_all_in)):
            before = compute_mnl_demand(
                client_price=client_p,
                bundle_perceived_value=0.0,
                rival_offers=rivals_all_in,
                market_volume=1000.0,
            )
            rivals_one_out = [
                RivalOffer(
                    rival_id=o.rival_id,
                    name=o.name,
                    price=o.price,
                    available=(False if idx == flip_idx else True),
                )
                for idx, o in enumerate(rivals_all_in)
            ]
            after = compute_mnl_demand(
                client_price=client_p,
                bundle_perceived_value=0.0,
                rival_offers=rivals_one_out,
                market_volume=1000.0,
            )

            flipped_key = str(rivals_all_in[flip_idx].rival_id)
            assert after.rival_shares[flipped_key] == 0.0
            assert after.stockout_count == 1
            assert after.in_stock_rival_count == 2
            assert after.client_share > before.client_share
            assert after.client_units > before.client_units
            assert after.outside_share > before.outside_share
            for k, v in after.rival_shares.items():
                if k != flipped_key:
                    assert v > before.rival_shares[k]

            total_after = (
                after.client_share
                + sum(after.rival_shares.values())
                + after.outside_share
            )
            assert total_after == pytest.approx(1.0, abs=1e-9)


def test_stockout_monotonicity_across_10000_random_trials() -> None:
    rng = random.Random(2026)
    violations = 0
    for _ in range(10000):
        cp = rng.uniform(5.0, 120.0)
        bv = rng.uniform(0.0, 20.0)
        ps = rng.uniform(0.0, 1.0)
        n = rng.randint(1, 5)
        offers_in = [
            RivalOffer(
                rival_id=f"r{i}",
                name=f"R{i}",
                price=rng.uniform(5.0, 120.0),
                available=True,
            )
            for i in range(n)
        ]
        flip = rng.randrange(n)
        offers_out = [
            RivalOffer(
                rival_id=o.rival_id,
                name=o.name,
                price=o.price,
                available=(False if i == flip else True),
            )
            for i, o in enumerate(offers_in)
        ]
        d_in = compute_mnl_demand(cp, bv, offers_in, 1000.0, ps)
        d_out = compute_mnl_demand(cp, bv, offers_out, 1000.0, ps)
        if d_out.client_share <= d_in.client_share:
            violations += 1
    assert violations == 0


def test_client_unavailable_and_all_unavailable() -> None:
    rivals = [
        RivalOffer(rival_id="r1", name="R1", price=32.0, available=True),
        RivalOffer(rival_id="r2", name="R2", price=36.0, available=True),
    ]
    client_out = compute_mnl_demand(
        client_price=34.0,
        bundle_perceived_value=5.0,
        rival_offers=rivals,
        market_volume=1000.0,
        client_available=False,
    )
    assert client_out.client_share == 0.0
    assert client_out.client_units == 0.0
    assert (
        sum(client_out.rival_shares.values()) + client_out.outside_share
        == pytest.approx(1.0, abs=1e-9)
    )

    all_out = compute_mnl_demand(
        client_price=34.0,
        bundle_perceived_value=0.0,
        rival_offers=[
            RivalOffer(rival_id="r1", name="R1", price=32.0, available=False),
            RivalOffer(rival_id="r2", name="R2", price=36.0, available=False),
        ],
        market_volume=1000.0,
        client_available=False,
    )
    assert all_out.client_share == 0.0
    assert all(s == 0.0 for s in all_out.rival_shares.values())
    assert all_out.outside_share == pytest.approx(1.0, abs=1e-12)


def test_numerical_stability_and_edge_cases() -> None:
    rivals = [RivalOffer(rival_id="r1", name="R1", price=35.0, available=True)]

    extreme_high = compute_mnl_demand(1e6, 0.0, rivals, 1000.0)
    assert math.isfinite(extreme_high.client_share)
    assert math.isfinite(extreme_high.outside_share)
    assert (
        extreme_high.client_share
        + sum(extreme_high.rival_shares.values())
        + extreme_high.outside_share
        == pytest.approx(1.0, abs=1e-9)
    )

    zero_prices = compute_mnl_demand(
        0.0,
        0.0,
        [RivalOffer(rival_id="r0", name="Free", price=0.0, available=True)],
        1000.0,
    )
    assert math.isfinite(zero_prices.client_share)
    assert (
        zero_prices.client_share
        + sum(zero_prices.rival_shares.values())
        + zero_prices.outside_share
        == pytest.approx(1.0, abs=1e-9)
    )

    monopoly = compute_mnl_demand(40.0, 0.0, [], 1000.0)
    assert monopoly.total_rival_count == 0
    assert monopoly.in_stock_rival_count == 0
    assert monopoly.stockout_count == 0
    assert monopoly.rival_shares == {}
    assert monopoly.client_share + monopoly.outside_share == pytest.approx(1.0, abs=1e-9)

    zero_vol = compute_mnl_demand(40.0, 0.0, rivals, 0.0)
    assert zero_vol.client_units == 0.0

    # Invalid inputs raise ValueError
    with pytest.raises(ValueError):
        compute_mnl_demand(-1.0, 0.0, rivals, 1000.0)
    with pytest.raises(ValueError):
        compute_mnl_demand(35.0, -2.0, rivals, 1000.0)
    with pytest.raises(ValueError):
        compute_mnl_demand(35.0, 0.0, rivals, -10.0)
    with pytest.raises(ValueError):
        compute_mnl_demand(35.0, 0.0, rivals, 1000.0, price_sensitive_share=1.2)
    with pytest.raises(ValueError):
        compute_mnl_demand(float("nan"), 0.0, rivals, 1000.0)
    with pytest.raises(ValueError):
        compute_mnl_demand(
            35.0,
            0.0,
            [RivalOffer(rival_id="bad", name="Bad", price=-5.0, available=True)],
            1000.0,
        )

from __future__ import annotations

import csv
import io
from typing import Literal

from app.db.models import utc_now
from app.engine.profit_guard import compute_cent_min_price
from app.schemas.workspace import (
    PlaybookJSONResponse,
    PlaybookSKUItem,
    WorkspaceDetailResponse,
)

PLAYBOOK_CSV_COLUMNS: tuple[str, ...] = (
    "sku",
    "title",
    "variant_title",
    "current_price",
    "cogs",
    "min_margin_floor",
    "min_safe_price",
    "recommended_price",
    "approved_price",
    "effective_price",
    "equilibrium_strategy",
    "approval_status",
    "projected_30d_profit",
    "projected_30d_upside",
    "rival_lowest_price",
    "rival_stockout_count",
    "why_behind_move",
)


def build_playbook_json(
    detail: WorkspaceDetailResponse,
    scope: Literal["all", "approved"] = "all",
) -> PlaybookJSONResponse:
    """Build structured Pricing Playbook JSON response for all or approved SKUs."""
    filtered_skus = (
        [s for s in detail.skus if s.approval_status == "approved"]
        if scope == "approved"
        else list(detail.skus)
    )

    items: list[PlaybookSKUItem] = []
    for sku in filtered_skus:
        min_safe = (
            sku.min_safe_price
            if sku.min_safe_price is not None
            else compute_cent_min_price(sku.cogs, sku.min_margin_floor)
        )
        sim = sku.latest_simulation
        rec_price = sim.recommended_price if sim is not None else max(sku.price, min_safe)
        eff_price = (
            sku.approved_price
            if (sku.approval_status == "approved" and sku.approved_price is not None)
            else rec_price
        )
        eq_strategy = sim.equilibrium_strategy if sim is not None else "hold_price"
        proj_profit = (
            sim.projected_30d_profit
            if sim is not None
            else round((sku.price - sku.cogs) * sku.monthly_baseline_units, 2)
        )
        proj_upside = sim.projected_30d_upside if sim is not None else 0.0
        why = (
            sim.why_behind_move
            if sim is not None
            else "Baseline pricing posture; run simulation for detailed game-theoretic rationale."
        )

        in_stock_prices = [o.price for o in sku.rival_offers if o.available]
        rival_lowest = round(min(in_stock_prices), 2) if in_stock_prices else None
        stockout_count = sum(1 for o in sku.rival_offers if not o.available)

        items.append(
            PlaybookSKUItem(
                sku=sku.sku,
                title=sku.title,
                variant_title=sku.variant_title,
                current_price=round(sku.price, 2),
                cogs=round(sku.cogs, 2),
                min_margin_floor=round(sku.min_margin_floor, 4),
                min_safe_price=round(min_safe, 2),
                recommended_price=round(rec_price, 2),
                approved_price=(
                    round(sku.approved_price, 2)
                    if sku.approved_price is not None
                    else None
                ),
                effective_price=round(eff_price, 2),
                equilibrium_strategy=eq_strategy,
                approval_status=sku.approval_status,
                projected_30d_profit=round(proj_profit, 2),
                projected_30d_upside=round(proj_upside, 2),
                rival_lowest_price=rival_lowest,
                rival_stockout_count=stockout_count,
                why_behind_move=why,
            )
        )

    return PlaybookJSONResponse(
        workspace_slug=detail.workspace.slug,
        workspace_name=detail.workspace.name,
        currency=detail.workspace.currency,
        exported_at=utc_now(),
        scope=scope,
        kpis=detail.kpis,
        items=items,
    )


def build_playbook_csv(playbook: PlaybookJSONResponse) -> str:
    """Serialize a PlaybookJSONResponse to RFC-4180 compliant CSV (always including header row)."""
    buf = io.StringIO()
    writer = csv.writer(buf, quoting=csv.QUOTE_MINIMAL, lineterminator="\n")
    writer.writerow(PLAYBOOK_CSV_COLUMNS)

    for item in playbook.items:
        writer.writerow(
            [
                item.sku,
                item.title,
                item.variant_title,
                f"{item.current_price:.2f}",
                f"{item.cogs:.2f}",
                f"{item.min_margin_floor:.4f}",
                f"{item.min_safe_price:.2f}",
                f"{item.recommended_price:.2f}",
                f"{item.approved_price:.2f}" if item.approved_price is not None else "",
                f"{item.effective_price:.2f}",
                item.equilibrium_strategy,
                item.approval_status,
                f"{item.projected_30d_profit:.2f}",
                f"{item.projected_30d_upside:.2f}",
                f"{item.rival_lowest_price:.2f}"
                if item.rival_lowest_price is not None
                else "",
                str(item.rival_stockout_count),
                item.why_behind_move,
            ]
        )

    return buf.getvalue()

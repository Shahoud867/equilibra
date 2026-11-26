from __future__ import annotations

import csv
import io
import json
import re
from typing import Any, Literal, Mapping, Sequence

from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import ProductSKU, Workspace, utc_now
from app.engine.profit_guard import compute_cent_min_price
from app.schemas.sku import SKUCreate, SKUImportError, SKUImportRequest

_HEADER_ALIASES: dict[str, str] = {
    "sku": "sku",
    "skucode": "sku",
    "variantsku": "sku",
    "itemsku": "sku",
    "productsku": "sku",
    "title": "title",
    "name": "title",
    "producttitle": "title",
    "productname": "title",
    "varianttitle": "variant_title",
    "variant": "variant_title",
    "option": "variant_title",
    "price": "price",
    "unitprice": "price",
    "sellingprice": "price",
    "retailprice": "price",
    "currentprice": "price",
    "compareatprice": "compare_at_price",
    "msrp": "compare_at_price",
    "listprice": "compare_at_price",
    "originalprice": "compare_at_price",
    "cogs": "cogs",
    "cost": "cogs",
    "unitcost": "cogs",
    "costofgoods": "cogs",
    "minmarginfloor": "min_margin_floor",
    "marginfloor": "min_margin_floor",
    "minmargin": "min_margin_floor",
    "floor": "min_margin_floor",
    "monthlybaselineunits": "monthly_baseline_units",
    "baselineunits": "monthly_baseline_units",
    "monthlyunits": "monthly_baseline_units",
    "units": "monthly_baseline_units",
    "bundlename": "bundle_name",
    "bundle": "bundle_name",
    "bundlecost": "bundle_cost",
    "bundleperceivedvalue": "bundle_perceived_value",
    "bundlevalue": "bundle_perceived_value",
}

_REQUIRED_FIELDS = {"sku", "title", "price", "cogs"}


def _normalize_header(header: str) -> str:
    return re.sub(r"[^a-z0-9]", "", header.strip().lower())


def _coerce_row_dict(raw_row: Mapping[str, Any]) -> dict[str, Any]:
    mapped: dict[str, Any] = {}
    for key, value in raw_row.items():
        if key is None:
            continue
        canonical = _HEADER_ALIASES.get(_normalize_header(str(key)))
        if canonical and canonical not in mapped:
            mapped[canonical] = value

    def _is_blank(val: Any) -> bool:
        return val is None or (isinstance(val, str) and not val.strip())

    # Apply schema defaults for blank optional strings from CSV
    if _is_blank(mapped.get("variant_title")):
        mapped["variant_title"] = "Default"
    if _is_blank(mapped.get("compare_at_price")):
        mapped["compare_at_price"] = None
    if _is_blank(mapped.get("min_margin_floor")):
        mapped["min_margin_floor"] = 0.35
    if _is_blank(mapped.get("monthly_baseline_units")):
        mapped["monthly_baseline_units"] = 180
    if _is_blank(mapped.get("bundle_name")):
        mapped["bundle_name"] = None
    if _is_blank(mapped.get("bundle_cost")):
        mapped["bundle_cost"] = 0.0
    if _is_blank(mapped.get("bundle_perceived_value")):
        mapped["bundle_perceived_value"] = 0.0

    # Strip strings for sku/title/variant_title
    for text_field in ("sku", "title", "variant_title", "bundle_name"):
        val = mapped.get(text_field)
        if isinstance(val, str):
            mapped[text_field] = val.strip()

    return mapped


def _validate_rows(raw_rows: Sequence[Mapping[str, Any]]) -> tuple[list[SKUCreate], list[SKUImportError]]:
    valid_items: list[SKUCreate] = []
    errors: list[SKUImportError] = []

    for idx, raw_row in enumerate(raw_rows, start=1):
        if not isinstance(raw_row, Mapping):
            errors.append(
                SKUImportError(
                    row_index=idx,
                    sku=None,
                    message="Row must be a JSON object/mapping",
                )
            )
            continue

        coerced = _coerce_row_dict(raw_row)
        raw_sku_val = coerced.get("sku")
        sku_label = str(raw_sku_val).strip() if raw_sku_val is not None and str(raw_sku_val).strip() else None

        try:
            item = SKUCreate.model_validate(coerced)
            valid_items.append(item)
        except ValidationError as exc:
            msgs = []
            for err in exc.errors():
                loc = ".".join(str(p) for p in err.get("loc", ()))
                msg = err.get("msg", "Invalid value")
                msgs.append(f"{loc}: {msg}" if loc else msg)
            errors.append(
                SKUImportError(
                    row_index=idx,
                    sku=sku_label,
                    message="; ".join(msgs) or "Invalid SKU row",
                )
            )
        except ValueError as exc:
            errors.append(
                SKUImportError(
                    row_index=idx,
                    sku=sku_label,
                    message=str(exc),
                )
            )

    return valid_items, errors


def parse_and_validate_skus(
    *,
    fmt: Literal["csv", "json"],
    content: str | None = None,
    items: Sequence[SKUCreate | Mapping[str, Any]] | None = None,
) -> tuple[list[SKUCreate], list[SKUImportError]]:
    """Parse and validate CSV or JSON SKU catalog payloads in memory prior to any DB writes."""
    if fmt == "csv":
        text = (content or "").lstrip("\ufeff")
        if not text.strip():
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="CSV file or content is empty.",
            )

        reader = csv.DictReader(io.StringIO(text))
        if not reader.fieldnames:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="CSV header row is missing.",
            )

        resolved_headers = {
            _HEADER_ALIASES.get(_normalize_header(h))
            for h in reader.fieldnames
            if h is not None and h.strip()
        }
        missing_required = sorted(_REQUIRED_FIELDS - {h for h in resolved_headers if h})
        if missing_required:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"CSV missing required columns: {', '.join(missing_required)}",
            )

        raw_rows: list[Mapping[str, Any]] = []
        for row in reader:
            if not row:
                continue
            if all((v is None or not str(v).strip()) for v in row.values()):
                continue
            raw_rows.append(row)

        if not raw_rows:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="CSV contains headers but zero SKU data rows.",
            )

        valid_items, errors = _validate_rows(raw_rows)
        if not valid_items:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail={
                    "message": "All CSV rows failed validation.",
                    "errors": [e.model_dump() for e in errors],
                },
            )
        return valid_items, errors

    # JSON import
    if items is not None:
        raw_items = [
            item.model_dump() if isinstance(item, SKUCreate) else item
            for item in items
        ]
        if len(raw_items) == 0:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="JSON 'items' list is empty.",
            )
        valid_items, errors = _validate_rows(raw_items)
        if not valid_items:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail={
                    "message": "All JSON SKU items failed validation.",
                    "errors": [e.model_dump() for e in errors],
                },
            )
        return valid_items, errors

    raw_text = (content or "").lstrip("\ufeff").strip()
    if not raw_text:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="JSON import content is empty.",
        )

    try:
        parsed_json = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Malformed JSON import content: {exc.msg}",
        ) from exc

    if isinstance(parsed_json, dict):
        candidate_list = parsed_json.get("items")
        if candidate_list is None:
            candidate_list = parsed_json.get("skus")
    elif isinstance(parsed_json, list):
        candidate_list = parsed_json
    else:
        candidate_list = None

    if not isinstance(candidate_list, list) or len(candidate_list) == 0:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="JSON import must be a non-empty array or object with 'items'/'skus' array.",
        )

    valid_items, errors = _validate_rows(candidate_list)
    if not valid_items:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "message": "All JSON SKU rows failed validation.",
                "errors": [e.model_dump() for e in errors],
            },
        )
    return valid_items, errors


def upsert_skus(
    db: Session,
    workspace: Workspace,
    valid_items: Sequence[SKUCreate],
) -> tuple[int, int, list[ProductSKU]]:
    """Upsert validated SKUCreate items into workspace by (workspace_id, sku)."""
    deduped: dict[str, SKUCreate] = {}
    for item in valid_items:
        deduped[item.sku] = item

    existing_skus = {
        s.sku: s
        for s in db.scalars(
            select(ProductSKU).where(ProductSKU.workspace_id == workspace.id)
        ).all()
    }

    now = utc_now()
    created_count = 0
    updated_count = 0
    touched: list[ProductSKU] = []

    for sku_code, item in deduped.items():
        if sku_code in existing_skus:
            sku_obj = existing_skus[sku_code]
            sku_obj.title = item.title
            sku_obj.variant_title = item.variant_title
            sku_obj.price = item.price
            sku_obj.compare_at_price = item.compare_at_price
            sku_obj.cogs = item.cogs
            sku_obj.min_margin_floor = item.min_margin_floor
            sku_obj.monthly_baseline_units = item.monthly_baseline_units
            sku_obj.bundle_name = item.bundle_name
            sku_obj.bundle_cost = item.bundle_cost
            sku_obj.bundle_perceived_value = item.bundle_perceived_value
            sku_obj.updated_at = now

            inc_cost = (
                sku_obj.bundle_cost
                if sku_obj.approved_strategy == "hold_plus_bundle"
                else 0.0
            )
            new_min_safe = compute_cent_min_price(
                sku_obj.cogs, sku_obj.min_margin_floor, inc_cost
            )
            if sku_obj.approval_status == "approved" and (
                sku_obj.approved_price is None
                or sku_obj.approved_price + 1e-6 < new_min_safe
            ):
                sku_obj.approval_status = "pending"
                sku_obj.approved_price = None
                sku_obj.approved_strategy = None
                sku_obj.approved_at = None

            updated_count += 1
            touched.append(sku_obj)
        else:
            sku_obj = ProductSKU(
                workspace_id=workspace.id,
                sku=item.sku,
                title=item.title,
                variant_title=item.variant_title,
                price=item.price,
                compare_at_price=item.compare_at_price,
                cogs=item.cogs,
                min_margin_floor=item.min_margin_floor,
                monthly_baseline_units=item.monthly_baseline_units,
                bundle_name=item.bundle_name,
                bundle_cost=item.bundle_cost,
                bundle_perceived_value=item.bundle_perceived_value,
                approval_status="pending",
                updated_at=now,
            )
            db.add(sku_obj)
            created_count += 1
            touched.append(sku_obj)

    db.flush()
    return created_count, updated_count, touched


def import_skus_into_workspace(
    db: Session,
    workspace: Workspace,
    payload: SKUImportRequest,
) -> tuple[int, int, list[SKUImportError], list[ProductSKU]]:
    """Validate and upsert SKUs from a SKUImportRequest."""
    valid_items, errors = parse_and_validate_skus(
        fmt=payload.format,
        content=payload.content,
        items=payload.items,
    )
    created_count, updated_count, touched = upsert_skus(db, workspace, valid_items)
    return created_count, updated_count, errors, touched

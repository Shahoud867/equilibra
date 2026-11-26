from __future__ import annotations

import math
import re
import time
from dataclasses import dataclass
from difflib import SequenceMatcher
from typing import Any, Mapping, Sequence
from urllib.parse import urlparse

import httpx
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db.models import (
    ProductSKU,
    RivalProductSnapshot,
    RivalStore,
    Workspace,
    utc_now,
)
from app.engine.rival_predictor import update_beliefs
from app.engine.types import RIVAL_PROFILES
from app.schemas.rival import RivalSyncDiagnostic, SyncStatus

SHOPIFY_PAGE_LIMIT = 250
MAX_SHOPIFY_PAGES = 100
MAX_HTTP_TIMEOUT_SECONDS = 6.0
MAX_429_RETRIES = 2
DEFAULT_RETRY_AFTER_SECONDS = 0.25
MAX_RETRY_AFTER_SECONDS = 1.0
BELIEF_PRIOR_FLOOR = 1e-4

_UNIT_TOKEN_RE = re.compile(
    r"\b(\d+(?:\.\d+)?)[\s-]*(g|kg|mg|mcg|lb|lbs|oz|ml|l|ct|count|caps|capsules|pack|pk|servings|srv|pcs|day|days)\b",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class ParsedVariant:
    external_product_id: str
    external_variant_id: str
    external_sku: str | None
    product_title: str
    variant_title: str
    product_handle: str
    price: float
    compare_at_price: float | None
    discount_pct: float
    available: bool


@dataclass(frozen=True)
class FetchFeedResult:
    status: SyncStatus
    variants: list[ParsedVariant]
    error: str | None = None


def normalize_store_url(store_url: str) -> str:
    """Normalize store URL, preserving http:// for loopback hosts and defaulting bare domains to https://."""
    raw = (store_url or "").strip()
    if not raw:
        raise ValueError("store_url cannot be blank")
    if any(ch.isspace() for ch in raw):
        raise ValueError(f"Invalid store URL: {store_url!r}")

    lower = raw.lower()
    if lower.startswith("http://"):
        normalized = "http://" + raw[7:]
    elif lower.startswith("https://"):
        normalized = "https://" + raw[8:]
    elif "://" in raw:
        raise ValueError(f"Invalid store URL scheme: {store_url!r}")
    elif re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d)", raw):
        raise ValueError(f"Invalid store URL scheme or port: {store_url!r}")
    else:
        host_part = raw.split("/", 1)[0].split("?", 1)[0].lower()
        is_loopback = (
            host_part.startswith("127.0.0.1")
            or host_part.startswith("localhost")
            or host_part.startswith("[::1]")
            or host_part == "::1"
        )
        scheme = "http://" if is_loopback else "https://"
        normalized = f"{scheme}{raw}"

    parsed = urlparse(normalized)
    if parsed.scheme.lower() not in {"http", "https"}:
        raise ValueError(f"Invalid store URL scheme: {store_url!r}")
    if not parsed.netloc or not parsed.hostname:
        raise ValueError(f"Invalid store URL: {store_url!r}")
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError(f"Invalid store URL port: {store_url!r}") from exc
    if port is not None and not (1 <= port <= 65535):
        raise ValueError(f"Invalid store URL port {port}: {store_url!r}")

    path = parsed.path.rstrip("/")
    if path.lower().endswith("/products.json"):
        path = path[: -len("/products.json")].rstrip("/")

    return f"{parsed.scheme.lower()}://{parsed.netloc}{path}"


def normalize_sku_code(sku: str | None) -> str:
    if not isinstance(sku, str):
        return ""
    return sku.strip().upper()


def normalize_title_key(text: str | None) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (text or "").lower()).strip()


def _extract_unit_tokens(text: str | None) -> set[str]:
    if not text:
        return set()
    tokens: set[str] = set()
    for num, unit in _UNIT_TOKEN_RE.findall(text):
        u = unit.lower()
        if u == "lbs":
            u = "lb"
        elif u in {"caps", "capsules"}:
            u = "capsules"
        elif u in {"ct", "count"}:
            u = "count"
        elif u in {"pk", "pack"}:
            u = "pack"
        elif u in {"srv", "servings"}:
            u = "servings"
        elif u in {"day", "days"}:
            u = "day"
        tokens.add(f"{num}{u}")
    return tokens


def _parse_finite_price(raw: Any, *, allow_zero: bool = True) -> float | None:
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, str):
        raw = raw.strip()
        if not raw:
            return None
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(val):
        return None
    if allow_zero:
        if val < 0.0:
            return None
    else:
        if val <= 0.0:
            return None
    return round(val, 2)


def parse_shopify_products(products: Sequence[Mapping[str, Any]]) -> list[ParsedVariant]:
    """Parse Shopify /products.json product entries into validated ParsedVariant objects."""
    parsed_variants: list[ParsedVariant] = []
    if not isinstance(products, Sequence) or isinstance(products, (str, bytes)):
        return parsed_variants

    for product in products:
        if not isinstance(product, Mapping):
            continue
        prod_id = str(product.get("id") if product.get("id") is not None else "")
        prod_title = str(product.get("title") or "").strip() or "Untitled Product"
        prod_handle = str(product.get("handle") or "").strip()

        variants = product.get("variants")
        if not isinstance(variants, list):
            continue

        for idx, variant in enumerate(variants):
            if not isinstance(variant, Mapping):
                continue

            price = _parse_finite_price(variant.get("price"), allow_zero=True)
            if price is None:
                continue

            compare_at = _parse_finite_price(
                variant.get("compare_at_price"), allow_zero=False
            )
            if compare_at is not None and compare_at > price and compare_at > 0.0:
                discount_pct = round(((compare_at - price) / compare_at) * 100.0, 2)
                discount_pct = max(0.0, min(100.0, discount_pct))
            else:
                discount_pct = 0.0

            raw_avail = variant.get("available")
            available = True if raw_avail is None else bool(raw_avail)

            raw_sku = variant.get("sku")
            ext_sku = str(raw_sku).strip() if raw_sku is not None else None
            if ext_sku == "":
                ext_sku = None

            raw_var_id = variant.get("id")
            ext_var_id = (
                str(raw_var_id)
                if raw_var_id is not None and str(raw_var_id).strip()
                else f"{prod_id}-v{idx + 1}"
            )
            var_title = str(variant.get("title") or "").strip()

            parsed_variants.append(
                ParsedVariant(
                    external_product_id=prod_id or ext_var_id,
                    external_variant_id=ext_var_id,
                    external_sku=ext_sku,
                    product_title=prod_title,
                    variant_title=var_title,
                    product_handle=prod_handle,
                    price=price,
                    compare_at_price=compare_at,
                    discount_pct=discount_pct,
                    available=available,
                )
            )

    return parsed_variants


def _parse_retry_after(header_value: str | None) -> float:
    if header_value is None:
        return DEFAULT_RETRY_AFTER_SECONDS
    stripped = header_value.strip()
    if not stripped:
        return DEFAULT_RETRY_AFTER_SECONDS
    try:
        parsed = float(stripped)
    except (TypeError, ValueError):
        return DEFAULT_RETRY_AFTER_SECONDS
    if not math.isfinite(parsed):
        return DEFAULT_RETRY_AFTER_SECONDS
    return max(0.0, min(parsed, MAX_RETRY_AFTER_SECONDS))


def fetch_shopify_products(
    store_url: str,
    *,
    client: httpx.Client | None = None,
    transport: httpx.BaseTransport | None = None,
    timeout: float | None = None,
    max_pages: int = MAX_SHOPIFY_PAGES,
    max_retries_429: int = MAX_429_RETRIES,
) -> FetchFeedResult:
    """Fetch paginated public Shopify /products.json feed with bounded 429 retries and diagnostics."""
    try:
        base_url = normalize_store_url(store_url)
    except ValueError as exc:
        return FetchFeedResult(status="error", variants=[], error=str(exc))

    cfg_timeout = get_settings().shopify_http_timeout
    req_timeout = (
        min(float(cfg_timeout), MAX_HTTP_TIMEOUT_SECONDS)
        if timeout is None
        else float(timeout)
    )

    owns_client = client is None
    http_client = client or httpx.Client(
        timeout=req_timeout,
        follow_redirects=True,
        transport=transport,
    )

    all_variants: list[ParsedVariant] = []
    seen_keys: set[tuple[str, str]] = set()
    headers = {
        "Accept": "application/json",
        "User-Agent": "Equilibra-MarketWatcher/1.0",
    }

    try:
        for page in range(1, max_pages + 1):
            url = f"{base_url}/products.json?limit={SHOPIFY_PAGE_LIMIT}&page={page}"
            resp: httpx.Response | None = None

            for attempt in range(max_retries_429 + 1):
                try:
                    resp = http_client.get(url, headers=headers, timeout=req_timeout)
                except httpx.TimeoutException:
                    return FetchFeedResult(
                        status="error",
                        variants=[],
                        error=f"Request timed out after {req_timeout:.1f}s fetching {base_url}/products.json",
                    )
                except httpx.InvalidURL as exc:
                    return FetchFeedResult(
                        status="error",
                        variants=[],
                        error=f"Invalid store URL: {exc}",
                    )
                except httpx.HTTPError as exc:
                    return FetchFeedResult(
                        status="error",
                        variants=[],
                        error=f"HTTP connection error: {exc}",
                    )

                if resp.status_code == 429:
                    if attempt < max_retries_429:
                        delay = _parse_retry_after(resp.headers.get("Retry-After"))
                        if delay > 0.0:
                            time.sleep(delay)
                        continue
                    return FetchFeedResult(
                        status="rate_limited",
                        variants=[],
                        error="HTTP 429 rate limited after bounded retries",
                    )
                break

            if resp is None:
                return FetchFeedResult(
                    status="error",
                    variants=[],
                    error="No HTTP response received",
                )

            if resp.status_code != 200:
                return FetchFeedResult(
                    status="error",
                    variants=[],
                    error=f"HTTP {resp.status_code} from {base_url}/products.json",
                )

            try:
                payload = resp.json()
            except Exception:
                return FetchFeedResult(
                    status="error",
                    variants=[],
                    error="Malformed JSON payload in /products.json response",
                )

            if not isinstance(payload, dict) or not isinstance(
                payload.get("products"), list
            ):
                return FetchFeedResult(
                    status="error",
                    variants=[],
                    error="Missing 'products' list in Shopify /products.json response",
                )

            raw_products = payload["products"]
            if len(raw_products) == 0:
                break

            page_keys: set[tuple[str, str]] = set()
            for p_idx, p in enumerate(raw_products):
                if not isinstance(p, Mapping):
                    continue
                pid = str(
                    p.get("id")
                    if p.get("id") is not None
                    else f"page{page}-p{p_idx}"
                )
                p_variants = p.get("variants")
                if isinstance(p_variants, list) and len(p_variants) > 0:
                    for v_idx, v in enumerate(p_variants):
                        if not isinstance(v, Mapping):
                            continue
                        vid = str(
                            v.get("id")
                            if v.get("id") is not None
                            else f"{pid}-v{v_idx}"
                        )
                        page_keys.add((pid, vid))
                else:
                    page_keys.add((pid, "__no_variants__"))

            if not page_keys or page_keys.issubset(seen_keys):
                break

            seen_keys.update(page_keys)
            all_variants.extend(parse_shopify_products(raw_products))

        return FetchFeedResult(status="ok", variants=all_variants, error=None)
    finally:
        if owns_client:
            http_client.close()


def _score_title_fallback(sku: ProductSKU, variant: ParsedVariant) -> float:
    """Compute fallback match score for blank-SKU variants; 0.0 means rejected."""
    sku_unit_text = f"{sku.title} {sku.variant_title}"
    var_unit_text = f"{variant.product_title} {variant.variant_title}"
    sku_units = _extract_unit_tokens(sku_unit_text)
    var_units = _extract_unit_tokens(var_unit_text)
    if sku_units and var_units and sku_units.isdisjoint(var_units):
        return 0.0

    sku_title_norm = normalize_title_key(sku.title)
    sku_var_norm = normalize_title_key(sku.variant_title)
    sku_full_norm = normalize_title_key(
        sku.title if sku_var_norm in {"", "default", "default title"} else f"{sku.title} {sku.variant_title}"
    )

    v_title_norm = normalize_title_key(variant.product_title)
    v_handle_norm = normalize_title_key(variant.product_handle)
    v_var_norm = normalize_title_key(variant.variant_title)
    v_full_norm = normalize_title_key(
        variant.product_title
        if v_var_norm in {"", "default", "default title"}
        else f"{variant.product_title} {variant.variant_title}"
    )

    if not sku_title_norm or not v_title_norm:
        return 0.0

    score = 0.0
    if (
        sku_title_norm == v_title_norm
        or sku_title_norm == v_handle_norm
        or sku_full_norm == v_full_norm
    ):
        score = 1.0
    else:
        sku_tokens = set(sku_full_norm.split())
        var_tokens = set(v_full_norm.split())
        if not sku_tokens or not var_tokens:
            return 0.0
        overlap = len(sku_tokens & var_tokens)
        if overlap == 0:
            return 0.0
        jaccard = overlap / len(sku_tokens | var_tokens)
        seq_ratio = SequenceMatcher(None, sku_full_norm, v_full_norm).ratio()
        combined = 0.6 * jaccard + 0.4 * seq_ratio
        if combined < 0.72:
            return 0.0
        score = combined

    if (
        sku_var_norm
        and sku_var_norm not in {"default", "default title"}
        and v_var_norm
        and v_var_norm not in {"default", "default title"}
        and (sku_var_norm == v_var_norm or sku_var_norm in v_var_norm or v_var_norm in sku_var_norm)
    ):
        score += 0.05

    return score


def match_variants_to_skus(
    parsed: Sequence[ParsedVariant],
    skus: Sequence[ProductSKU],
) -> dict[int, ParsedVariant]:
    """Match parsed Shopify variants to workspace ProductSKUs (Pass 1 exact SKU, Pass 2 blank-SKU title/handle)."""
    matched: dict[int, ParsedVariant] = {}
    if not parsed or not skus:
        return matched

    sku_by_code: dict[str, ProductSKU] = {}
    for sku in skus:
        code = normalize_sku_code(sku.sku)
        if code:
            sku_by_code[code] = sku

    # Pass 1: exact normalized SKU code match (prefer in-stock, then lower price on tie)
    for variant in parsed:
        v_code = normalize_sku_code(variant.external_sku)
        if v_code and v_code in sku_by_code:
            target_sku = sku_by_code[v_code]
            existing = matched.get(target_sku.id)
            if existing is None:
                matched[target_sku.id] = variant
            else:
                cand_rank = (0 if variant.available else 1, variant.price)
                curr_rank = (0 if existing.available else 1, existing.price)
                if cand_rank < curr_rank:
                    matched[target_sku.id] = variant

    # Pass 2: fallback only for blank-SKU variants on still-unmatched SKUs
    unmatched_skus = [s for s in skus if s.id not in matched]
    blank_sku_variants = [
        (idx, v) for idx, v in enumerate(parsed) if not normalize_sku_code(v.external_sku)
    ]

    if not unmatched_skus or not blank_sku_variants:
        return matched

    candidates: list[tuple[float, int, int, ParsedVariant]] = []
    for sku in unmatched_skus:
        for v_idx, variant in blank_sku_variants:
            score = _score_title_fallback(sku, variant)
            if score > 0.0:
                candidates.append((score, sku.id, v_idx, variant))

    # Greedy best-first 1-to-1 matching so blank-SKU products never collapse onto one key
    candidates.sort(key=lambda item: (-item[0], item[1], item[2]))
    used_variants: set[int] = set()
    for _score, sku_id, v_idx, variant in candidates:
        if sku_id in matched or v_idx in used_variants:
            continue
        matched[sku_id] = variant
        used_variants.add(v_idx)

    return matched


def _floor_and_normalize_beliefs(raw_beliefs: Mapping[str, Any] | None) -> dict[str, float]:
    base: dict[str, float] = {}
    for profile in RIVAL_PROFILES:
        val = 1.0 / len(RIVAL_PROFILES)
        if isinstance(raw_beliefs, Mapping) and profile in raw_beliefs:
            try:
                parsed = float(raw_beliefs[profile])
                if math.isfinite(parsed) and parsed >= 0.0:
                    val = parsed
            except (TypeError, ValueError):
                pass
        base[profile] = max(val, BELIEF_PRIOR_FLOOR)

    total = sum(base.values())
    if total <= 0.0 or not math.isfinite(total):
        return {
            "aggressive_undercutter": 0.33,
            "tit_for_tat": 0.34,
            "steady_premium": 0.33,
        }
    return {profile: base[profile] / total for profile in RIVAL_PROFILES}


def _resolve_fixture_for_rival(
    rival: RivalStore,
    fixtures: Mapping[str, Any] | None,
) -> dict[str, Any] | None:
    if not fixtures:
        return None

    candidate_keys = [
        str(rival.id),
        rival.name,
        rival.store_url,
    ]
    try:
        candidate_keys.append(normalize_store_url(rival.store_url))
    except ValueError:
        pass

    for key in candidate_keys:
        if key in fixtures and isinstance(fixtures[key], Mapping):
            return dict(fixtures[key])
    return None


def sync_workspace_rivals(
    db: Session,
    workspace: Workspace,
    *,
    fixtures: Mapping[str, Any] | None = None,
    client: httpx.Client | None = None,
    transport: httpx.BaseTransport | None = None,
) -> list[RivalSyncDiagnostic]:
    """Run Agent 1 Market Watcher across all rivals in workspace, persisting matched snapshots and updating Agent 3 beliefs."""
    skus = list(
        db.scalars(
            select(ProductSKU)
            .where(ProductSKU.workspace_id == workspace.id)
            .order_by(ProductSKU.id.asc())
        ).all()
    )
    rivals = list(
        db.scalars(
            select(RivalStore)
            .where(RivalStore.workspace_id == workspace.id)
            .order_by(RivalStore.id.asc())
        ).all()
    )

    diagnostics: list[RivalSyncDiagnostic] = []
    now = utc_now()

    for rival in rivals:
        fixture_payload = _resolve_fixture_for_rival(rival, fixtures)
        if fixture_payload is not None:
            raw_products = fixture_payload.get("products")
            if isinstance(raw_products, list):
                feed_res = FetchFeedResult(
                    status="ok",
                    variants=parse_shopify_products(raw_products),
                    error=None,
                )
            else:
                feed_res = FetchFeedResult(
                    status="error",
                    variants=[],
                    error="Invalid offline fixture payload: missing 'products' list",
                )
        else:
            feed_res = fetch_shopify_products(
                rival.store_url,
                client=client,
                transport=transport,
            )

        if feed_res.status != "ok":
            prior_count = (
                db.scalar(
                    select(func.count(RivalProductSnapshot.id)).where(
                        RivalProductSnapshot.rival_store_id == rival.id
                    )
                )
                or 0
            )
            effective_status: SyncStatus = (
                "rate_limited"
                if feed_res.status == "rate_limited"
                else ("fallback" if prior_count > 0 else "error")
            )
            rival.last_sync_at = now
            rival.last_sync_status = effective_status
            rival.last_sync_error = feed_res.error

            diagnostics.append(
                RivalSyncDiagnostic(
                    rival_id=rival.id,
                    rival_name=rival.name,
                    store_url=rival.store_url,
                    status=effective_status,
                    products_fetched=0,
                    snapshots_matched=0,
                    promos_detected=0,
                    stockouts_detected=0,
                    error=feed_res.error,
                )
            )
            continue

        matched = match_variants_to_skus(feed_res.variants, skus)
        sku_map = {s.id: s for s in skus}

        promos_detected = 0
        stockouts_detected = 0
        belief_observations: list[tuple[float, float]] = []

        for sku_id in sorted(matched.keys()):
            variant = matched[sku_id]
            sku_obj = sku_map[sku_id]

            prior_snap = db.scalar(
                select(RivalProductSnapshot)
                .where(
                    RivalProductSnapshot.rival_store_id == rival.id,
                    RivalProductSnapshot.matched_sku_id == sku_id,
                )
                .order_by(
                    RivalProductSnapshot.captured_at.desc(),
                    RivalProductSnapshot.id.desc(),
                )
                .limit(1)
            )
            prev_price = prior_snap.price if prior_snap is not None else None
            price_drop = bool(
                prev_price is not None and variant.price < prev_price - 1e-6
            )

            snap = RivalProductSnapshot(
                rival_store_id=rival.id,
                matched_sku_id=sku_id,
                external_product_id=variant.external_product_id,
                external_variant_id=variant.external_variant_id,
                external_sku=variant.external_sku,
                title=variant.product_title[:255],
                price=variant.price,
                compare_at_price=variant.compare_at_price,
                discount_pct=variant.discount_pct,
                previous_price=prev_price,
                price_drop_detected=price_drop,
                available=variant.available,
                captured_at=now,
            )
            db.add(snap)

            if variant.discount_pct > 0.0 or price_drop:
                promos_detected += 1
            if not variant.available:
                stockouts_detected += 1

            # Trigger Bayesian belief update if price drop or active promo observed
            if price_drop or variant.discount_pct > 0.0:
                drop_pct = (
                    ((prev_price - variant.price) / prev_price) * 100.0
                    if price_drop and prev_price and prev_price > 0.0
                    else 0.0
                )
                obs_disc = min(100.0, max(variant.discount_pct, drop_pct))
                if (
                    sku_obj.compare_at_price is not None
                    and sku_obj.compare_at_price > sku_obj.price
                ):
                    client_disc = min(
                        100.0,
                        ((sku_obj.compare_at_price - sku_obj.price) / sku_obj.compare_at_price)
                        * 100.0,
                    )
                else:
                    client_disc = 0.0
                belief_observations.append((client_disc, obs_disc))

        if belief_observations:
            # Apply 1e-4 prior floor + renormalization before Bayesian update, then assign fresh dict
            current_beliefs = _floor_and_normalize_beliefs(rival.belief_weights_json)
            for client_disc, obs_disc in belief_observations:
                current_beliefs = _floor_and_normalize_beliefs(current_beliefs)
                current_beliefs = update_beliefs(current_beliefs, client_disc, obs_disc)
            rival.belief_weights_json = dict(current_beliefs)

        rival.last_sync_at = now
        rival.last_sync_status = "ok"
        rival.last_sync_error = None

        diagnostics.append(
            RivalSyncDiagnostic(
                rival_id=rival.id,
                rival_name=rival.name,
                store_url=rival.store_url,
                status="ok",
                products_fetched=len(feed_res.variants),
                snapshots_matched=len(matched),
                promos_detected=promos_detected,
                stockouts_detected=stockouts_detected,
                error=None,
            )
        )

    db.flush()
    return diagnostics

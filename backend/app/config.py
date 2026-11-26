from __future__ import annotations

import json
import os
from pathlib import Path
from typing import List

from pydantic import BaseModel, Field

BACKEND_DIR: Path = Path(__file__).resolve().parent.parent
DATA_DIR: Path = BACKEND_DIR / "data"
DEFAULT_DB_PATH: Path = DATA_DIR / "equilibra.db"

DEFAULT_CORS_ORIGINS: List[str] = [
    "http://127.0.0.1:3000",
    "http://localhost:3000",
]


def _parse_cors_origins(raw: str | None) -> List[str]:
    if not raw or not raw.strip():
        return list(DEFAULT_CORS_ORIGINS)
    stripped = raw.strip()
    if stripped.startswith("["):
        parsed = json.loads(stripped)
        if isinstance(parsed, list):
            return [str(item).strip() for item in parsed if str(item).strip()]
    return [origin.strip() for origin in stripped.split(",") if origin.strip()]


def _parse_bool(raw: str | None, default: bool) -> bool:
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


class Settings(BaseModel):
    app_name: str = "Equilibra — Profit-First Pricing Agents API"
    app_version: str = "0.1.0"
    api_prefix: str = "/api"
    database_url: str = Field(
        default_factory=lambda: f"sqlite:///{DEFAULT_DB_PATH.as_posix()}"
    )
    cors_origins: List[str] = Field(default_factory=lambda: list(DEFAULT_CORS_ORIGINS))
    auto_seed: bool = True
    shopify_http_timeout: float = 10.0


def get_settings() -> Settings:
    default_db_url = f"sqlite:///{DEFAULT_DB_PATH.as_posix()}"
    return Settings(
        app_name=os.getenv("APP_NAME", "Equilibra — Profit-First Pricing Agents API"),
        app_version=os.getenv("APP_VERSION", "0.1.0"),
        api_prefix=os.getenv("API_PREFIX", "/api"),
        database_url=os.getenv("DATABASE_URL", default_db_url),
        cors_origins=_parse_cors_origins(os.getenv("CORS_ORIGINS")),
        auto_seed=_parse_bool(os.getenv("EQUILIBRA_AUTO_SEED"), default=True),
        shopify_http_timeout=float(os.getenv("SHOPIFY_HTTP_TIMEOUT", "10.0")),
    )


settings: Settings = get_settings()

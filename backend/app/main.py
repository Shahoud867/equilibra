from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any, Generator

from fastapi import APIRouter, Depends, FastAPI, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db.seed import seed_database
from app.db.session import (
    SessionLocal,
    create_db_engine,
    create_session_factory,
    engine,
    get_db,
    init_db,
)


def _mount_routers(app: FastAPI, api_prefix: str) -> None:
    """Mount core and feature API routers.

    M3 mounts `workspaces`, `skus`, `ingestion`, `simulation`, and `preview`
    routers under `api_prefix` here.
    """
    health_router = APIRouter(tags=["health"])

    @health_router.get("/health")
    def health_check(db: Session = Depends(get_db)) -> Any:
        try:
            db.execute(text("SELECT 1"))
            return {"status": "ok", "database": "ok"}
        except Exception as exc:  # pragma: no cover - defensive health guard
            return JSONResponse(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                content={"status": "error", "database": f"error: {exc}"},
            )

    app.include_router(health_router, prefix=api_prefix)

    from app.api.routes import ingestion, preview, simulation, skus, workspaces

    app.include_router(workspaces.router, prefix=api_prefix)
    app.include_router(skus.router, prefix=api_prefix)
    app.include_router(ingestion.router, prefix=api_prefix)
    app.include_router(simulation.router, prefix=api_prefix)
    app.include_router(preview.router, prefix=api_prefix)


def create_app(
    database_url: str | None = None,
    auto_seed: bool | None = None,
) -> FastAPI:
    """Create and configure the Equilibra FastAPI application."""
    cfg = get_settings()
    should_seed = cfg.auto_seed if auto_seed is None else auto_seed

    if database_url is not None:
        app_engine = create_db_engine(database_url)
        app_session_factory = create_session_factory(app_engine)
    else:
        app_engine = engine
        app_session_factory = SessionLocal

    @asynccontextmanager
    async def lifespan(fastapi_app: FastAPI):
        init_db(bind_engine=fastapi_app.state.engine)
        if should_seed:
            db = fastapi_app.state.session_factory()
            try:
                seed_database(db)
            finally:
                db.close()
        yield
        if database_url is not None:
            fastapi_app.state.engine.dispose()

    fastapi_app = FastAPI(
        title=cfg.app_name,
        version=cfg.app_version,
        lifespan=lifespan,
    )
    fastapi_app.state.engine = app_engine
    fastapi_app.state.session_factory = app_session_factory

    fastapi_app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    if database_url is not None:
        def _override_get_db() -> Generator[Session, None, None]:
            db = app_session_factory()
            try:
                yield db
            finally:
                db.close()

        fastapi_app.dependency_overrides[get_db] = _override_get_db

    _mount_routers(fastapi_app, cfg.api_prefix)
    return fastapi_app


app: FastAPI = create_app()

from __future__ import annotations

from pathlib import Path
from typing import Generator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from app.db.session import Base, create_db_engine, create_session_factory
from app.db.seed import seed_database
from app.main import create_app


@pytest.fixture()
def test_db_path(tmp_path: Path) -> Path:
    return tmp_path / "test_equilibra.db"


@pytest.fixture()
def db_engine(test_db_path: Path) -> Generator[Engine, None, None]:
    url = f"sqlite:///{test_db_path.as_posix()}"
    target_engine = create_db_engine(url)
    Base.metadata.create_all(bind=target_engine)
    try:
        yield target_engine
    finally:
        target_engine.dispose()


@pytest.fixture()
def db_session(db_engine: Engine) -> Generator[Session, None, None]:
    TestingSessionLocal = create_session_factory(db_engine)
    session = TestingSessionLocal()
    try:
        yield session
    finally:
        session.close()


@pytest.fixture()
def seeded_db_session(db_session: Session) -> Session:
    seed_database(db_session)
    return db_session


@pytest.fixture()
def client(tmp_path: Path) -> Generator[TestClient, None, None]:
    app_db_path = tmp_path / "app_test_equilibra.db"
    fastapi_app = create_app(database_url=f"sqlite:///{app_db_path.as_posix()}")
    with TestClient(fastapi_app) as test_client:
        yield test_client

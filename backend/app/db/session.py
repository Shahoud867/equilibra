from __future__ import annotations

from pathlib import Path
from typing import Generator

from sqlalchemy import Engine, create_engine, event, text
from sqlalchemy.engine import URL, make_url
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import get_settings


class Base(DeclarativeBase):
    """SQLAlchemy 2.0 declarative base for all Equilibra ORM models."""


def _ensure_sqlite_parent_dir(database_url: str | URL) -> None:
    url = database_url if isinstance(database_url, URL) else make_url(database_url)
    if url.drivername.startswith("sqlite") and url.database and url.database != ":memory:":
        db_path = Path(url.database)
        db_path.parent.mkdir(parents=True, exist_ok=True)


def create_db_engine(database_url: str) -> Engine:
    """Create a SQLAlchemy 2.0 Engine with SQLite WAL + FK PRAGMAs per connection."""
    _ensure_sqlite_parent_dir(database_url)
    is_sqlite = make_url(database_url).drivername.startswith("sqlite")
    connect_args = {"check_same_thread": False, "timeout": 30} if is_sqlite else {}

    target_engine = create_engine(
        database_url,
        connect_args=connect_args,
        future=True,
        pool_pre_ping=True,
    )

    if is_sqlite:
        @event.listens_for(target_engine, "connect")
        def _set_sqlite_pragmas(dbapi_connection, _connection_record) -> None:
            cursor = dbapi_connection.cursor()
            try:
                cursor.execute("PRAGMA journal_mode=WAL;")
                cursor.execute("PRAGMA foreign_keys=ON;")
                cursor.execute("PRAGMA busy_timeout=30000;")
                cursor.execute("PRAGMA synchronous=NORMAL;")
            finally:
                cursor.close()

    return target_engine


def begin_sqlite_write(db: Session) -> None:
    """Acquire BEGIN IMMEDIATE before reads on SQLite to avoid read-to-write lock upgrade deadlocks."""
    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "sqlite" and not db.in_transaction():
        db.execute(text("BEGIN IMMEDIATE"))


def create_session_factory(bind_engine: Engine) -> sessionmaker[Session]:
    """Create a configured SQLAlchemy 2.0 Session factory bound to `bind_engine`."""
    return sessionmaker(
        bind=bind_engine,
        autoflush=False,
        autocommit=False,
        expire_on_commit=False,
        class_=Session,
    )


engine: Engine = create_db_engine(get_settings().database_url)
SessionLocal: sessionmaker[Session] = create_session_factory(engine)


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency yielding a scoped SQLAlchemy Session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db(bind_engine: Engine | None = None) -> None:
    """Ensure SQLite data dir exists and create all ORM tables on `bind_engine`."""
    target_engine = bind_engine or engine
    _ensure_sqlite_parent_dir(target_engine.url)
    import app.db.models  # noqa: F401  # Register all ORM models on Base.metadata

    Base.metadata.create_all(bind=target_engine)

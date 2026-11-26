from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, Query, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.workspace import (
    PlaybookJSONResponse,
    WorkspaceCreate,
    WorkspaceDetailResponse,
    WorkspaceSummary,
)
from app.services.exporter import build_playbook_csv, build_playbook_json
from app.services.workspace_service import (
    build_workspace_detail,
    create_workspace,
    list_workspaces_summary,
    resolve_workspace,
)

router = APIRouter(tags=["workspaces"])


@router.get("/workspaces", response_model=list[WorkspaceSummary])
def get_workspaces(db: Session = Depends(get_db)) -> list[WorkspaceSummary]:
    return list_workspaces_summary(db)


@router.post(
    "/workspaces",
    response_model=WorkspaceDetailResponse,
    status_code=status.HTTP_201_CREATED,
)
def post_workspace(
    payload: WorkspaceCreate,
    db: Session = Depends(get_db),
) -> WorkspaceDetailResponse:
    return create_workspace(db, payload)


@router.get("/workspaces/{id_or_slug}", response_model=WorkspaceDetailResponse)
def get_workspace_detail(
    id_or_slug: str,
    db: Session = Depends(get_db),
) -> WorkspaceDetailResponse:
    ws = resolve_workspace(db, id_or_slug)
    return build_workspace_detail(db, ws)


@router.get("/workspaces/{workspace_id}/playbook", response_model=None)
def export_workspace_playbook(
    workspace_id: str,
    format: Literal["csv", "json"] = Query(default="csv"),
    scope: Literal["all", "approved"] = Query(default="all"),
    db: Session = Depends(get_db),
) -> Response:
    ws = resolve_workspace(db, workspace_id)
    detail = build_workspace_detail(db, ws)
    playbook: PlaybookJSONResponse = build_playbook_json(detail, scope=scope)

    if format == "csv":
        csv_text = build_playbook_csv(playbook)
        return Response(
            content=csv_text,
            media_type="text/csv; charset=utf-8",
            headers={
                "Content-Disposition": (
                    f'attachment; filename="{ws.slug}-playbook-{scope}.csv"'
                )
            },
        )

    return JSONResponse(
        content=playbook.model_dump(mode="json"),
        headers={
            "Content-Disposition": (
                f'attachment; filename="{ws.slug}-playbook-{scope}.json"'
            )
        },
    )

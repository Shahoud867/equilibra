from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Workspace, utc_now
from app.db.session import get_db
from app.schemas.workspace import PreviewResponse
from app.services.workspace_service import build_workspace_detail

router = APIRouter(tags=["preview"])


@router.get("/preview/{slug}", response_model=PreviewResponse)
def get_workspace_preview(
    slug: str,
    db: Session = Depends(get_db),
) -> PreviewResponse:
    ws = db.scalar(select(Workspace).where(Workspace.slug == slug))
    if ws is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Preview workspace '{slug}' not found.",
        )
    detail = build_workspace_detail(db, ws)
    return PreviewResponse(
        workspace=detail.workspace,
        kpis=detail.kpis,
        rivals=detail.rivals,
        skus=detail.skus,
        sync_diagnostics=detail.sync_diagnostics,
        preview_mode=True,
        generated_at=utc_now(),
    )

from __future__ import annotations

import json
from typing import Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Request, status
from fastapi.encoders import jsonable_encoder
from pydantic import AliasChoices, ConfigDict, Field, ValidationError
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.rival import RivalSyncRequest
from app.schemas.sku import SKUImportRequest
from app.schemas.workspace import RivalSyncResponse, SKUImportResponse
from app.services.importer import import_skus_into_workspace
from app.services.market_watcher import sync_workspace_rivals
from app.services.workspace_service import (
    build_workspace_detail,
    resolve_workspace,
    simulate_workspace_skus,
)

router = APIRouter(tags=["ingestion"])


class RivalSyncCompatRequest(RivalSyncRequest):
    model_config = ConfigDict(populate_by_name=True, allow_inf_nan=False)

    fixtures: Optional[dict[str, dict]] = Field(
        default=None,
        validation_alias=AliasChoices("fixtures", "offline_fixtures"),
    )


@router.post(
    "/workspaces/{workspace_id}/skus/import",
    response_model=SKUImportResponse,
)
async def import_workspace_skus(
    workspace_id: str,
    request: Request,
    db: Session = Depends(get_db),
) -> SKUImportResponse:
    from app.db.session import begin_sqlite_write

    begin_sqlite_write(db)
    ws = resolve_workspace(db, workspace_id)
    content_type = (request.headers.get("content-type") or "").lower()

    if "multipart/form-data" in content_type:
        form = await request.form()
        upload = form.get("file")
        if upload is None or not hasattr(upload, "read"):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Multipart import requires a 'file' upload field.",
            )
        raw_bytes = await upload.read()
        text_content = raw_bytes.decode("utf-8", errors="replace")
        filename = (getattr(upload, "filename", None) or "").lower()
        fmt = (
            "json"
            if filename.endswith(".json")
            or text_content.lstrip("\ufeff \t\r\n").startswith(("[", "{"))
            else "csv"
        )
        import_req = SKUImportRequest(format=fmt, content=text_content)
    else:
        raw_body = await request.body()
        if not raw_body.strip():
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Request body cannot be empty.",
            )
        try:
            parsed_body = json.loads(raw_body)
        except json.JSONDecodeError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Malformed JSON request body: {exc.msg}",
            ) from exc
        try:
            import_req = SKUImportRequest.model_validate(parsed_body)
        except ValidationError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=jsonable_encoder(exc.errors()),
            ) from exc

    created_count, updated_count, errors, touched = import_skus_into_workspace(
        db, ws, import_req
    )
    simulate_workspace_skus(db, ws, skus=touched)
    db.commit()

    detail = build_workspace_detail(db, ws)
    return SKUImportResponse(
        imported_count=created_count + updated_count,
        created_count=created_count,
        updated_count=updated_count,
        errors=errors,
        workspace=detail,
    )


@router.post(
    "/workspaces/{workspace_id}/rivals/sync",
    response_model=RivalSyncResponse,
)
def sync_workspace_rivals_endpoint(
    workspace_id: str,
    payload: RivalSyncCompatRequest = Body(default_factory=RivalSyncCompatRequest),
    db: Session = Depends(get_db),
) -> RivalSyncResponse:
    ws = resolve_workspace(db, workspace_id)
    diags = sync_workspace_rivals(db, ws, fixtures=payload.fixtures)
    simulate_workspace_skus(
        db,
        ws,
        what_if_discount_pct=payload.what_if_discount_pct,
    )
    db.commit()
    detail = build_workspace_detail(db, ws, sync_diagnostics=diags)
    return RivalSyncResponse(sync_diagnostics=diags, workspace=detail)

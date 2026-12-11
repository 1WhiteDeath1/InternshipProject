"""Data Export - /api/exports. A self-serve export builder over the allowlist
in backend/services/exports/registry.py.

Permissions (module "data_exports"):
- view   : open the page, see the catalog, preview
- create : export open data, save exports, ask for sensitive data
- approve: decide requests; may export sensitive data directly

Sensitive (restricted) data - phone, email, ID/CNIC number, addresses, the
audit/security/SMS/user-account datasets - is exported by someone without
"approve" only through an approved ExportRequest: the Manager approves the
exact spec (dates pinned), and it can be downloaded MAX_DOWNLOADS times
within APPROVAL_HOURS. Every file produced is logged (ExportRun + audit).
"""
import json
from datetime import datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response
from sqlalchemy.orm import Session

from backend.audit import AuditAction, log_audit
from backend.auth import check_permission, get_current_user
from backend.database import get_db
from backend.models import ExportRequest, ExportRun, ExportTemplate, User
from backend.schemas.data_exports import ExportDecision, ExportRequestIn, ExportRunIn, ExportSpec, ExportTemplateIn
from backend.services.exports import engine
from backend.services.exports.registry import CATEGORY_ORDER, DATASETS
from backend.services.exports.templates import BUILTIN_TEMPLATES

router = APIRouter()

APPROVAL_HOURS = 24
MAX_DOWNLOADS = 3
PENDING_DAYS = 7
MAX_TEMPLATES_PER_USER = 50
_MIME = {"xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "csv": "text/csv; charset=utf-8"}


def _need(user, action: str):
    if not check_permission(user, "data_exports", action):
        raise HTTPException(status_code=403, detail="Permission denied")


def _can_approve(user) -> bool:
    return check_permission(user, "data_exports", "approve")


def _checked(spec: ExportSpec):
    """Validated spec dict + its dataset, or 422 with a plain message."""
    d = spec.as_dict()
    try:
        ds, _ = engine.validate(d)
    except engine.ExportError as e:
        raise HTTPException(status_code=422, detail=str(e))
    return d, ds


def _expire(db: Session) -> None:
    """Requests expire on read - no background job needed."""
    now = datetime.utcnow()
    changed = False
    for r in db.query(ExportRequest).filter(ExportRequest.status.in_(("pending", "approved"))).all():
        if (r.status == "approved" and r.expires_at and r.expires_at < now) or \
           (r.status == "pending" and r.created_at and r.created_at < now - timedelta(days=PENDING_DAYS)):
            r.status = "expired"
            changed = True
    if changed:
        db.commit()


def _names(db: Session, ids) -> dict:
    ids = {i for i in ids if i}
    if not ids:
        return {}
    return {u.id: u.full_name for u in db.query(User).filter(User.id.in_(ids)).all()}


# --------------------------------------------------------------- catalog ---

@router.get("/catalog")
async def catalog(current_user=Depends(get_current_user)):
    _need(current_user, "view")
    approver = _can_approve(current_user)
    out = []
    for ds in sorted(DATASETS.values(), key=lambda d: (CATEGORY_ORDER.index(d.category), d.label)):
        out.append({
            "key": ds.key, "label": ds.label, "category": ds.category, "description": ds.description,
            "restricted": ds.restricted, "has_dates": ds.date_kind != "none", "date_label": ds.date_label,
            "default_sort": [{"column": k, "dir": d} for k, d in ds.sort],
            "columns": [{"key": c.key, "label": c.label, "type": c.type, "restricted": c.restricted,
                         "default": c.default, "options": c.options} for c in ds.cols],
        })
    return {"categories": CATEGORY_ORDER, "datasets": out, "can_approve": approver,
            "limits": {"rows": engine.ROW_CAP, "approval_hours": APPROVAL_HOURS, "max_downloads": MAX_DOWNLOADS}}


@router.post("/preview")
async def preview(spec: ExportSpec, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """First rows and the total count. Restricted values are masked unless
    the caller can approve (Manager)."""
    _need(current_user, "view")
    d, ds = _checked(spec)
    approver = _can_approve(current_user)
    restricted = engine.restricted_used(ds, d)
    if not approver and engine.probes_restricted(ds, d):
        cols = [ds.by_key[k] for k in d["columns"]]
        return {
            "columns": [{"key": c.key, "label": c.label, "type": c.type, "restricted": c.restricted} for c in cols],
            "rows": [], "total": None, "too_many": False, "hidden": True,
            "restricted": restricted, "needs_approval": True, "description": engine.describe(ds, d),
        }
    try:
        cols, rows, total = engine.fetch(db, d, limit=engine.PREVIEW_ROWS)
    except engine.ExportError as e:
        raise HTTPException(status_code=422, detail=str(e))
    mask_keys = set() if approver else {c.key for c in cols if c.restricted}
    return {
        "columns": [{"key": c.key, "label": c.label, "type": c.type, "restricted": c.restricted} for c in cols],
        "rows": engine.preview_rows(cols, rows, mask_keys, mask_all=ds.restricted and not approver),
        "total": total, "too_many": total > engine.ROW_CAP, "hidden": False,
        "restricted": restricted, "needs_approval": bool(restricted) and not approver,
        "description": engine.describe(ds, d),
    }


def _produce(db: Session, user, d: dict, fmt: str, request: Request, export_request: Optional[ExportRequest] = None):
    ds = DATASETS[d["dataset"]]
    try:
        cols, rows, total = engine.fetch(db, d)
    except engine.ExportError as e:
        raise HTTPException(status_code=422, detail=str(e))
    stamp = datetime.now().strftime("%Y-%m-%d %H:%M")
    about = [("Data", ds.label), ("Rows", f"{len(rows):,}")]
    about += [("Selection", line) for line in engine.describe(ds, d)] or [("Selection", "Everything")]
    about += [("Exported by", user.full_name), ("Exported on", stamp)]
    if export_request is not None:
        about.append(("Approval", f"Request #{export_request.id}, approved by {_names(db, [export_request.decided_by]).get(export_request.decided_by, 'Manager')}"))
    if ds.restricted or any(c.restricted for c in cols):
        about.append(("Note", "Contains personal or restricted information - handle and share with care."))
    if fmt == "csv":
        content = engine.to_csv(cols, rows, d.get("totals", True))
    else:
        content = engine.to_xlsx(ds.label, cols, rows, about, d.get("totals", True))
    description = "; ".join(engine.describe(ds, d))
    if export_request is not None:
        export_request.downloads += 1   # counted only once the file is built
    run = ExportRun(user_id=user.id, dataset=ds.key, spec=json.dumps(d), description=description,
                    row_count=len(rows), file_format=fmt, request_id=export_request.id if export_request else None)
    db.add(run)
    db.commit()
    log_audit(db, user.id, user.full_name, AuditAction.EXPORT, "data_exports", run.id,
              after_state={"dataset": ds.key, "columns": d["columns"], "rows": len(rows), "format": fmt,
                           "restricted": engine.restricted_used(ds, d), "request_id": run.request_id},
              reason=description or None, ip_address=request.client.host if request.client else None)
    fname = f"{ds.key}_{datetime.now():%Y%m%d_%H%M}.{fmt}"
    return Response(content=content, media_type=_MIME[fmt],
                    headers={"Content-Disposition": f'attachment; filename="{fname}"', "X-Row-Count": str(len(rows)),
                             "Access-Control-Expose-Headers": "Content-Disposition, X-Row-Count"})


@router.post("/run")
async def run_export(data: ExportRunIn, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    _need(current_user, "create")
    d, ds = _checked(data.spec)
    restricted = engine.restricted_used(ds, d)
    if restricted and not _can_approve(current_user):
        raise HTTPException(status_code=403, detail={
            "code": "needs_approval", "restricted": restricted,
            "message": "This export includes sensitive information - ask the Manager to approve it."})
    return _produce(db, current_user, d, data.format, request)


# ------------------------------------------------------------- templates ---

def _template_out(t: ExportTemplate, names: dict, me) -> dict:
    return {"id": t.id, "name": t.name, "spec": json.loads(t.spec), "shared": bool(t.shared), "builtin": False,
            "owner": names.get(t.owner_id), "mine": t.owner_id == me.id, "updated_at": t.updated_at}


@router.get("/templates")
async def list_templates(db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    _need(current_user, "view")
    rows = db.query(ExportTemplate).filter((ExportTemplate.owner_id == current_user.id) | (ExportTemplate.shared == True)) \
        .order_by(ExportTemplate.name).all()  # noqa: E712
    names = _names(db, [t.owner_id for t in rows])
    builtins = [{"id": f"builtin:{t['key']}", "name": t["name"], "builtin": True, "shared": True, "mine": False, "owner": None,
                 "spec": {"filters": [], "sort": [], "summarize_by": None, "totals": True, **t["spec"]}} for t in BUILTIN_TEMPLATES]
    return {"builtin": builtins, "saved": [_template_out(t, names, current_user) for t in rows]}


@router.post("/templates")
async def create_template(data: ExportTemplateIn, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    _need(current_user, "create")
    d, _ = _checked(data.spec)
    if db.query(ExportTemplate).filter(ExportTemplate.owner_id == current_user.id).count() >= MAX_TEMPLATES_PER_USER:
        raise HTTPException(status_code=400, detail=f"You can keep up to {MAX_TEMPLATES_PER_USER} saved exports - delete one first")
    t = ExportTemplate(owner_id=current_user.id, name=data.name.strip(), spec=json.dumps(d), shared=data.shared)
    db.add(t)
    db.commit()
    db.refresh(t)
    log_audit(db, current_user.id, current_user.full_name, AuditAction.CREATE, "export_templates", t.id,
              after_state={"name": t.name, "dataset": d["dataset"], "shared": t.shared}, ip_address=request.client.host)
    return _template_out(t, {current_user.id: current_user.full_name}, current_user)


@router.put("/templates/{template_id}")
async def update_template(template_id: int, data: ExportTemplateIn, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    _need(current_user, "create")
    t = db.query(ExportTemplate).filter(ExportTemplate.id == template_id, ExportTemplate.owner_id == current_user.id).first()
    if not t:
        raise HTTPException(status_code=404, detail="Saved export not found")
    d, _ = _checked(data.spec)
    t.name, t.spec, t.shared = data.name.strip(), json.dumps(d), data.shared
    db.commit()
    log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "export_templates", t.id,
              after_state={"name": t.name, "dataset": d["dataset"], "shared": t.shared}, ip_address=request.client.host)
    return _template_out(t, {current_user.id: current_user.full_name}, current_user)


@router.delete("/templates/{template_id}")
async def delete_template(template_id: int, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    _need(current_user, "create")
    t = db.query(ExportTemplate).filter(ExportTemplate.id == template_id, ExportTemplate.owner_id == current_user.id).first()
    if not t:
        raise HTTPException(status_code=404, detail="Saved export not found")
    db.delete(t)
    db.commit()
    log_audit(db, current_user.id, current_user.full_name, AuditAction.SOFT_DELETE, "export_templates", template_id,
              reason=f"Deleted saved export: {t.name}", ip_address=request.client.host)
    return {"ok": True}


# -------------------------------------------------------------- requests ---

def _request_out(db: Session, r: ExportRequest, names: dict, viewer=None) -> dict:
    """viewer: who will see this. A requester without approve rights isn't
    shown the row count when it would reveal restricted values (see
    engine.probes_restricted) - the Manager always sees it."""
    spec = json.loads(r.spec)
    ds = DATASETS.get(r.dataset)
    hide_count = viewer is not None and not _can_approve(viewer) and ds is not None and engine.probes_restricted(ds, spec)
    cols = [ds.by_key[k] for k in spec["columns"] if k in ds.by_key] if ds else []
    return {
        "id": r.id, "dataset": r.dataset, "dataset_label": ds.label if ds else r.dataset, "spec": spec,
        "columns": [{"key": c.key, "label": c.label, "restricted": c.restricted or (ds.restricted if ds else False)} for c in cols],
        "description": engine.describe(ds, spec) if ds else [], "restricted": json.loads(r.restricted),
        "row_count": None if hide_count else r.row_count, "reason": r.reason, "status": r.status,
        "requested_by": names.get(r.requested_by), "requested_by_id": r.requested_by, "created_at": r.created_at,
        "decided_by": names.get(r.decided_by), "decided_at": r.decided_at, "decision_note": r.decision_note,
        "expires_at": r.expires_at, "downloads": r.downloads, "downloads_left": max(MAX_DOWNLOADS - r.downloads, 0),
    }


@router.post("/requests")
async def create_request(data: ExportRequestIn, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """Ask the Manager to approve a sensitive export. The date range is
    pinned now, so the Manager approves exactly what will be downloaded."""
    _need(current_user, "create")
    d, ds = _checked(data.spec)
    restricted = engine.restricted_used(ds, d)
    if not restricted:
        raise HTTPException(status_code=400, detail="This export has no sensitive information - export it directly")
    pinned = engine.canonical(d)
    try:
        _, _, total = engine.fetch(db, pinned, limit=1)
    except engine.ExportError as e:
        raise HTTPException(status_code=422, detail=str(e))
    if total > engine.ROW_CAP:
        raise HTTPException(status_code=422, detail=f"That's more than {engine.ROW_CAP:,} rows - narrow the dates or add a filter first")
    h = engine.spec_hash(pinned)
    dup = db.query(ExportRequest).filter(ExportRequest.requested_by == current_user.id, ExportRequest.spec_hash == h,
                                         ExportRequest.status == "pending").first()
    if dup:
        raise HTTPException(status_code=400, detail="You've already asked for exactly this export - it's waiting for the Manager")
    r = ExportRequest(requested_by=current_user.id, dataset=ds.key, spec=json.dumps(pinned), spec_hash=h,
                      restricted=json.dumps(restricted), row_count=total, reason=data.reason.strip())
    db.add(r)
    db.commit()
    db.refresh(r)
    log_audit(db, current_user.id, current_user.full_name, AuditAction.CREATE, "export_requests", r.id,
              after_state={"dataset": ds.key, "restricted": restricted, "rows": total}, reason=r.reason,
              ip_address=request.client.host)
    return _request_out(db, r, {current_user.id: current_user.full_name}, viewer=current_user)


@router.get("/requests")
async def list_requests(scope: str = "mine", status: Optional[str] = None, db: Session = Depends(get_db),
                        current_user=Depends(get_current_user)):
    """scope=mine: your own requests. scope=queue: everyone's (approvers)."""
    _need(current_user, "view")
    _expire(db)
    q = db.query(ExportRequest)
    if scope == "queue":
        _need(current_user, "approve")
    else:
        q = q.filter(ExportRequest.requested_by == current_user.id)
    if status:
        q = q.filter(ExportRequest.status == status)
    rows = q.order_by(ExportRequest.created_at.desc()).limit(200).all()
    names = _names(db, [r.requested_by for r in rows] + [r.decided_by for r in rows])
    return [_request_out(db, r, names, viewer=current_user) for r in rows]


@router.get("/requests/summary")
async def requests_summary(db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """Badge counts: pending (for approvers) and ready-to-download (mine)."""
    _need(current_user, "view")
    _expire(db)
    pending = db.query(ExportRequest).filter(ExportRequest.status == "pending").count() if _can_approve(current_user) else 0
    ready = db.query(ExportRequest).filter(ExportRequest.requested_by == current_user.id, ExportRequest.status == "approved",
                                           ExportRequest.downloads == 0).count()
    return {"pending": pending, "ready": ready}


def _decide(db: Session, request_id: int, user) -> ExportRequest:
    _need(user, "approve")
    _expire(db)
    r = db.query(ExportRequest).filter(ExportRequest.id == request_id).first()
    if not r:
        raise HTTPException(status_code=404, detail="Request not found")
    if r.status != "pending":
        raise HTTPException(status_code=400, detail=f"This request is already {r.status}")
    return r


@router.post("/requests/{request_id}/approve")
async def approve_request(request_id: int, data: ExportDecision, request: Request, db: Session = Depends(get_db),
                          current_user=Depends(get_current_user)):
    r = _decide(db, request_id, current_user)
    r.status, r.decided_by, r.decided_at = "approved", current_user.id, datetime.utcnow()
    r.decision_note = (data.note or "").strip() or None
    r.expires_at = datetime.utcnow() + timedelta(hours=APPROVAL_HOURS)
    db.commit()
    log_audit(db, current_user.id, current_user.full_name, AuditAction.APPROVE, "export_requests", r.id,
              after_state={"status": "approved", "dataset": r.dataset, "restricted": json.loads(r.restricted)},
              reason=r.decision_note or r.reason, ip_address=request.client.host)
    return _request_out(db, r, _names(db, [r.requested_by, r.decided_by]))


@router.post("/requests/{request_id}/reject")
async def reject_request(request_id: int, data: ExportDecision, request: Request, db: Session = Depends(get_db),
                         current_user=Depends(get_current_user)):
    r = _decide(db, request_id, current_user)
    if not (data.note or "").strip():
        raise HTTPException(status_code=400, detail="Say why, so the clerk knows what to change")
    r.status, r.decided_by, r.decided_at, r.decision_note = "rejected", current_user.id, datetime.utcnow(), data.note.strip()
    db.commit()
    log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "export_requests", r.id,
              after_state={"status": "rejected"}, reason=r.decision_note, ip_address=request.client.host)
    return _request_out(db, r, _names(db, [r.requested_by, r.decided_by]))


@router.post("/requests/{request_id}/cancel")
async def cancel_request(request_id: int, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    r = db.query(ExportRequest).filter(ExportRequest.id == request_id, ExportRequest.requested_by == current_user.id).first()
    if not r or r.status != "pending":
        raise HTTPException(status_code=400, detail="Only your own waiting requests can be withdrawn")
    r.status = "expired"
    r.decision_note = "Withdrawn by the requester"
    db.commit()
    return {"ok": True}


@router.get("/requests/{request_id}/download")
async def download_request(request_id: int, request: Request, format: str = "xlsx", db: Session = Depends(get_db),
                           current_user=Depends(get_current_user)):
    """The approved spec, exactly as approved, run on live data."""
    _need(current_user, "create")
    if format not in _MIME:
        raise HTTPException(status_code=422, detail="format must be xlsx or csv")
    _expire(db)
    r = db.query(ExportRequest).filter(ExportRequest.id == request_id, ExportRequest.requested_by == current_user.id).first()
    if not r:
        raise HTTPException(status_code=404, detail="Request not found")
    if r.status != "approved":
        raise HTTPException(status_code=403, detail=f"This request is {r.status}")
    if r.downloads >= MAX_DOWNLOADS:
        raise HTTPException(status_code=403, detail=f"Already downloaded {MAX_DOWNLOADS} times - ask again if you need it")
    spec = json.loads(r.spec)
    if engine.spec_hash(spec) != r.spec_hash:
        raise HTTPException(status_code=403, detail="This request no longer matches what was approved")
    return _produce(db, current_user, spec, format, request, export_request=r)


# --------------------------------------------------------------- history ---

@router.get("/history")
async def history(scope: str = "mine", db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    _need(current_user, "view")
    q = db.query(ExportRun)
    if scope == "all":
        _need(current_user, "approve")
    else:
        q = q.filter(ExportRun.user_id == current_user.id)
    rows = q.order_by(ExportRun.created_at.desc()).limit(100).all()
    names = _names(db, [r.user_id for r in rows])
    return [{"id": r.id, "dataset": r.dataset, "dataset_label": DATASETS[r.dataset].label if r.dataset in DATASETS else r.dataset,
             "spec": json.loads(r.spec), "description": r.description, "row_count": r.row_count, "format": r.file_format,
             "request_id": r.request_id, "user": names.get(r.user_id), "created_at": r.created_at} for r in rows]

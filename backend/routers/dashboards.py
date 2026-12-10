"""Dashboards router: each account's own board, templates, role defaults.

Every endpoint acts on the signed-in user only - there is no user_id
parameter anywhere, so nobody can read or overwrite someone else's board.
Sharing a template needs dashboards:edit; setting what a role starts from
needs dashboards:approve (see backend/migrations/access.py)."""
import json
from datetime import datetime
from types import SimpleNamespace
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.orm import Session
from backend.database import get_db
from backend.auth import get_current_user, check_permission
from backend.audit import log_audit, AuditAction
from backend.models import DashboardLayout, DashboardTemplate, DashboardRoleDefault, Role, User
from backend.schemas.dashboards import (
    Layout, LayoutSave, TemplateCreate, TemplateUpdate, TemplateShare, RoleDefaultSet, layout_from_json,
)
from backend.services.dashboard_catalog import CATALOG, unknown_items, strip_unusable

router = APIRouter()

MAX_TEMPLATES_PER_USER = 20


def _stamp(dt: datetime | None) -> str | None:
    return dt.isoformat() if dt else None


def _check_known(layout: Layout) -> list[dict]:
    items = [i.model_dump() for i in layout.items]
    bad = unknown_items(items)
    if bad:
        raise HTTPException(status_code=422, detail=f"Unknown widget(s): {', '.join(bad[:5])}")
    return items


def _summary(items: list[dict]) -> dict:
    return {"widgets": [f"{i['widget']}/{i['look']}/{i['size']}" for i in items]}


def _template_out(t: DashboardTemplate, current_user, owner_names: dict[int, str]) -> dict:
    return {
        "id": t.id, "name": t.name, "description": t.description,
        "layout": layout_from_json(t.layout), "visibility": t.visibility,
        "owner_id": t.owner_id, "owner_name": owner_names.get(t.owner_id),
        "is_mine": t.owner_id == current_user.id, "updated_at": _stamp(t.updated_at),
    }


def _role_default(db: Session, role_id: int | None) -> DashboardRoleDefault | None:
    if role_id is None:
        return None
    return db.query(DashboardRoleDefault).filter(DashboardRoleDefault.role_id == role_id).first()


def _clear_defaults_using(db: Session, template_id: int) -> list[str]:
    rows = db.query(DashboardRoleDefault).filter(DashboardRoleDefault.template_id == template_id).all()
    names = []
    for r in rows:
        role = db.get(Role, r.role_id)
        names.append(role.name if role else str(r.role_id))
        db.delete(r)
    return names


# ---------------------------------------------------------------- my board

@router.get("/me")
async def get_my_board(db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """The board to show: my saved one, else my role's default, else null
    (the frontend then uses the built-in board for my permissions)."""
    mine = db.query(DashboardLayout).filter(DashboardLayout.user_id == current_user.id).first()
    if mine:
        layout = layout_from_json(mine.layout)
        if layout is not None:
            return {"source": "personal", "layout": layout, "updated_at": _stamp(mine.updated_at),
                    "template_id": mine.source_template_id, "builtin_key": None}
    base = {"updated_at": _stamp(mine.updated_at) if mine else None}
    rd = _role_default(db, current_user.role_id)
    if rd and rd.template_id:
        t = db.get(DashboardTemplate, rd.template_id)
        layout = layout_from_json(t.layout) if t and t.visibility == "shared" else None
        if layout is not None:
            return {**base, "source": "role", "layout": layout, "template_id": t.id, "builtin_key": None}
    if rd and rd.builtin_key:
        return {**base, "source": "role", "layout": None, "template_id": None, "builtin_key": rd.builtin_key}
    return {**base, "source": "builtin", "layout": None, "template_id": None, "builtin_key": None}


@router.put("/me")
async def save_my_board(data: LayoutSave, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    items = _check_known(data.layout)
    items, stripped = strip_unusable(current_user, items)
    mine = db.query(DashboardLayout).filter(DashboardLayout.user_id == current_user.id).first()
    current_stamp = _stamp(mine.updated_at) if mine else None
    if current_stamp != data.base_updated_at:
        raise HTTPException(status_code=409, detail={
            "message": "This dashboard was changed on another screen since you opened it.",
            "updated_at": current_stamp,
        })
    before = _summary(json.loads(mine.layout).get("items", [])) if mine else None
    if data.source_template_id is not None and not db.get(DashboardTemplate, data.source_template_id):
        data.source_template_id = None
    payload = json.dumps({"schema_version": 1, "items": items}, separators=(",", ":"))
    if mine is None:
        mine = DashboardLayout(user_id=current_user.id)
        db.add(mine)
    mine.layout = payload
    mine.schema_version = 1
    mine.source_template_id = data.source_template_id
    mine.updated_at = datetime.utcnow()
    db.commit()
    db.refresh(mine)
    log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "dashboard_layouts", mine.id,
              before_state=before, after_state=_summary(items),
              reason=f"Saved own dashboard ({len(items)} widgets)", ip_address=request.client.host if request.client else None)
    return {"source": "personal", "layout": {"schema_version": 1, "items": items},
            "updated_at": _stamp(mine.updated_at), "template_id": mine.source_template_id, "stripped": stripped}


@router.delete("/me")
async def reset_my_board(request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    mine = db.query(DashboardLayout).filter(DashboardLayout.user_id == current_user.id).first()
    if mine:
        before = _summary(json.loads(mine.layout).get("items", []))
        lid = mine.id
        db.delete(mine)
        db.commit()
        log_audit(db, current_user.id, current_user.full_name, AuditAction.SOFT_DELETE, "dashboard_layouts", lid,
                  before_state=before, reason="Reset own dashboard to default",
                  ip_address=request.client.host if request.client else None)
    return await get_my_board(db=db, current_user=current_user)


# ---------------------------------------------------------------- templates

@router.get("/templates")
async def list_templates(db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    rows = db.query(DashboardTemplate).filter(
        (DashboardTemplate.owner_id == current_user.id) | (DashboardTemplate.visibility == "shared")
    ).order_by(DashboardTemplate.name).all()
    owners = {u.id: u.full_name for u in db.query(User).filter(User.id.in_({t.owner_id for t in rows})).all()} if rows else {}
    defaults = []
    if check_permission(current_user, "dashboards", "approve"):
        roles = {r.id: r.name for r in db.query(Role).all()}
        defaults = [{"role_id": d.role_id, "role_name": roles.get(d.role_id), "template_id": d.template_id, "builtin_key": d.builtin_key}
                    for d in db.query(DashboardRoleDefault).all()]
    return {
        "templates": [_template_out(t, current_user, owners) for t in rows],
        "role_defaults": defaults,
        "can_share": check_permission(current_user, "dashboards", "edit"),
        "can_set_role_defaults": check_permission(current_user, "dashboards", "approve"),
    }


@router.post("/templates")
async def create_template(data: TemplateCreate, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    items = _check_known(data.layout)
    if db.query(DashboardTemplate).filter(DashboardTemplate.owner_id == current_user.id).count() >= MAX_TEMPLATES_PER_USER:
        raise HTTPException(status_code=400, detail=f"You can keep up to {MAX_TEMPLATES_PER_USER} templates - delete one first")
    t = DashboardTemplate(name=data.name.strip(), description=(data.description or "").strip() or None,
                          layout=json.dumps({"schema_version": 1, "items": items}, separators=(",", ":")),
                          owner_id=current_user.id, visibility="private")
    db.add(t)
    db.commit()
    db.refresh(t)
    log_audit(db, current_user.id, current_user.full_name, AuditAction.CREATE, "dashboard_templates", t.id,
              after_state={"name": t.name, **_summary(items)}, ip_address=request.client.host if request.client else None)
    return _template_out(t, current_user, {current_user.id: current_user.full_name})


def _owned(db: Session, template_id: int, current_user, allow_moderator: bool = False) -> DashboardTemplate:
    t = db.get(DashboardTemplate, template_id)
    visible = t and (t.owner_id == current_user.id or t.visibility == "shared")
    if not visible:
        raise HTTPException(status_code=404, detail="Template not found")
    moderator = allow_moderator and t.visibility == "shared" and check_permission(current_user, "dashboards", "approve")
    if t.owner_id != current_user.id and not moderator:
        raise HTTPException(status_code=403, detail="Only the template's owner can change it")
    return t


@router.patch("/templates/{template_id}")
async def update_template(template_id: int, data: TemplateUpdate, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    t = _owned(db, template_id, current_user)
    before = {"name": t.name, **_summary(json.loads(t.layout).get("items", []))}
    if data.name is not None:
        t.name = data.name.strip()
    if data.description is not None:
        t.description = data.description.strip() or None
    if data.layout is not None:
        t.layout = json.dumps({"schema_version": 1, "items": _check_known(data.layout)}, separators=(",", ":"))
    db.commit()
    db.refresh(t)
    log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "dashboard_templates", t.id,
              before_state=before, after_state={"name": t.name, **_summary(json.loads(t.layout)["items"])},
              ip_address=request.client.host if request.client else None)
    return _template_out(t, current_user, {t.owner_id: current_user.full_name} if t.owner_id == current_user.id else {})


@router.delete("/templates/{template_id}")
async def delete_template(template_id: int, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    t = _owned(db, template_id, current_user, allow_moderator=True)
    cleared = _clear_defaults_using(db, t.id)
    db.query(DashboardLayout).filter(DashboardLayout.source_template_id == t.id).update({"source_template_id": None})
    name = t.name
    db.delete(t)
    db.commit()
    log_audit(db, current_user.id, current_user.full_name, AuditAction.SOFT_DELETE, "dashboard_templates", template_id,
              before_state={"name": name}, reason=f"Deleted template; role defaults cleared: {', '.join(cleared) or 'none'}",
              ip_address=request.client.host if request.client else None)
    return {"deleted": template_id, "cleared_role_defaults": cleared}


@router.post("/templates/{template_id}/share")
async def share_template(template_id: int, data: TemplateShare, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    if not check_permission(current_user, "dashboards", "edit"):
        raise HTTPException(status_code=403, detail="Your role can't share dashboard templates")
    t = _owned(db, template_id, current_user, allow_moderator=not data.shared)
    t.visibility = "shared" if data.shared else "private"
    cleared = [] if data.shared else _clear_defaults_using(db, t.id)
    db.commit()
    db.refresh(t)
    log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "dashboard_templates", t.id,
              after_state={"name": t.name, "visibility": t.visibility},
              reason=f"{'Shared' if data.shared else 'Unshared'} template" + (f"; role defaults cleared: {', '.join(cleared)}" if cleared else ""),
              ip_address=request.client.host if request.client else None)
    owners = {u.id: u.full_name for u in db.query(User).filter(User.id == t.owner_id).all()}
    return {**_template_out(t, current_user, owners), "cleared_role_defaults": cleared}


# ---------------------------------------------------------------- role defaults

@router.put("/role-defaults/{role_id}")
async def set_role_default(role_id: int, data: RoleDefaultSet, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """Pick what a role's members start from. Both fields empty = back to the
    built-in board. Only affects people who haven't saved their own board."""
    if not check_permission(current_user, "dashboards", "approve"):
        raise HTTPException(status_code=403, detail="Your role can't set role default dashboards")
    role = db.get(Role, role_id)
    if not role:
        raise HTTPException(status_code=404, detail="Role not found")
    if data.template_id is not None:
        t = db.get(DashboardTemplate, data.template_id)
        if not t or t.visibility != "shared":
            raise HTTPException(status_code=400, detail="Share the template first - a role default must be a shared template")
        # A board the role can't see any of would leave its members with an
        # empty page - refuse it with the reason.
        visible, _ = strip_unusable(SimpleNamespace(role=role), [
            i for i in json.loads(t.layout).get("items", []) if i["look"] in CATALOG.get(i["widget"], {})])
        if not visible:
            raise HTTPException(status_code=400, detail=f"{role.name} can't see any widget on this board - pick one with widgets their role allows")
    row = _role_default(db, role_id)
    before = {"template_id": row.template_id, "builtin_key": row.builtin_key} if row else None
    if data.template_id is None and data.builtin_key is None:
        if row:
            db.delete(row)
    else:
        if row is None:
            row = DashboardRoleDefault(role_id=role_id)
            db.add(row)
        row.template_id, row.builtin_key, row.set_by = data.template_id, data.builtin_key, current_user.id
    db.commit()
    log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "dashboard_role_defaults", role_id,
              before_state=before, after_state={"template_id": data.template_id, "builtin_key": data.builtin_key},
              reason=f"Default dashboard for role '{role.name}'", ip_address=request.client.host if request.client else None)
    # Tell the Manager how much of the board this role can actually see, so a
    # board full of manager-only widgets isn't handed to the desk unnoticed.
    seen = total = None
    if data.template_id is not None:
        items = json.loads(t.layout).get("items", [])
        known = [i for i in items if i["look"] in CATALOG.get(i["widget"], {})]
        kept, _ = strip_unusable(SimpleNamespace(role=role), known)
        seen, total = len(kept), len(items)
    return {"role_id": role_id, "role_name": role.name, "template_id": data.template_id, "builtin_key": data.builtin_key,
            "visible_items": seen, "total_items": total}


@router.get("/roles")
async def list_roles_for_defaults(db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """Roles for the "Default for role..." picker - approve only. Each role's
    permissions come along so the picker can say how much of a built-in board
    (defined client-side) that role would actually see."""
    if not check_permission(current_user, "dashboards", "approve"):
        raise HTTPException(status_code=403, detail="Permission denied")
    return [{"id": r.id, "name": r.name, "is_supervisor": bool(r.is_supervisor),
             "permissions": [{"module": p.module, "action": p.action} for p in r.permissions]}
            for r in db.query(Role).order_by(Role.name).all()]


@router.get("/catalog")
async def catalog(current_user=Depends(get_current_user)):
    return CATALOG

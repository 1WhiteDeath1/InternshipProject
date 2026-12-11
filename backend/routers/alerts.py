"""Alerts router."""
import json
from datetime import date
from typing import Optional
from backend.date_filters import filter_datetime
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from backend.database import get_db
from backend.models import Alert, AlertStatus
from backend.auth import PermissionChecker

router = APIRouter()


@router.get("")
async def list_alerts(
    status: str = "", severity: str = "", module: str = "",
    page: int = Query(1, ge=1), page_size: int = Query(25, ge=1),
    date_from: Optional[date] = None, date_to: Optional[date] = None,
    db: Session = Depends(get_db), current_user=Depends(PermissionChecker("alerts", "view")),
):
    query = filter_datetime(db.query(Alert), Alert.created_at, date_from, date_to)
    if status:
        query = query.filter(Alert.status == status)
    if severity:
        query = query.filter(Alert.severity == severity)
    if module:
        query = query.filter(Alert.module == module)

    total = query.count()
    alerts = query.order_by(Alert.created_at.desc()).offset((page - 1) * page_size).limit(page_size).all()
    return {"items": [
        {"id": a.id, "title": a.title, "message": a.message,
         "severity": a.severity.value, "status": a.status.value,
         "module": a.module, "entity_type": a.entity_type,
         # detail is opaque JSON produced by anomaly_engine.py (value/mean/stdev/z/series) -
         # None for every non-anomaly alert (low stock, expiry...), which never set it.
         "detail": json.loads(a.detail) if a.detail else None,
         "created_at": a.created_at} for a in alerts], "total": total}


@router.get("/unread-count")
async def unread_count(db: Session = Depends(get_db), current_user=Depends(PermissionChecker("alerts", "view"))):
    count = db.query(Alert).filter(Alert.status == AlertStatus.NEW).count()
    return {"count": count}


@router.post("/{alert_id}/acknowledge")
async def acknowledge_alert(alert_id: int, db: Session = Depends(get_db), current_user=Depends(PermissionChecker("alerts", "edit"))):
    alert = db.query(Alert).filter(Alert.id == alert_id).first()
    if not alert:
        raise HTTPException(status_code=404, detail="Alert not found")
    alert.status = AlertStatus.ACKNOWLEDGED
    alert.acknowledged_by = current_user.id
    from datetime import datetime
    alert.acknowledged_at = datetime.utcnow()
    db.commit()
    return {"message": "Alert acknowledged"}


@router.post("/{alert_id}/resolve")
async def resolve_alert(alert_id: int, db: Session = Depends(get_db), current_user=Depends(PermissionChecker("alerts", "edit"))):
    alert = db.query(Alert).filter(Alert.id == alert_id).first()
    if not alert:
        raise HTTPException(status_code=404, detail="Alert not found")
    alert.status = AlertStatus.RESOLVED
    alert.resolved_by = current_user.id
    from datetime import datetime
    alert.resolved_at = datetime.utcnow()
    db.commit()
    return {"message": "Alert resolved"}


@router.post("/run-checks")
async def run_checks(db: Session = Depends(get_db), current_user=Depends(PermissionChecker("alerts", "edit"))):
    from backend.alerts import run_all_checks
    from backend.services.anomaly_engine import run_anomaly_checks
    result = run_all_checks(db)
    result.update(run_anomaly_checks(db))
    return result

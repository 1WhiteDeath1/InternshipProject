"""Kitchen production orders - what everyone (member or guest) is eating,
aggregated into suggested production quantities, and the actual
prepare/serve workflow. Also the custom a la carte order lifecycle
(Pending -> Cooking -> Completed/Late) with SLA timers; the editable Menu
(Kitchen NCO proposes, Manager approves); the Gas Charge percentage rate
Kitchen NCO sets directly for guest bills; and the mess-charges overview +
order-history views (Extra Messing itself is always computed from actual
orders, see backend/services/mess_charge_calc.py)."""
from datetime import datetime, date, timedelta
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import func, or_
from sqlalchemy.orm import Session
from backend.database import get_db
from backend.models import (
    KitchenBillHandoff, Guest, SystemSetting, SPECIAL_ORDER_ITEM_NAME,
    KitchenOrder, MenuItem, MenuItemEditRequest, GasChargeRate, GasChargeRateHistory,
    MealAttendance, Member, MemberStatus, Booking, AlertSeverity, EditRequestStatus, FeatureFlag,
)
from backend.models.enums import MealType, AttendanceStatus
from backend.schemas import (
    KitchenOrderCreate, KitchenOrderPrepareRequest, DishPricingSet, CopyLastMealRequest,
    MenuItemProposal, EditRequestReject, GasChargeRateUpdate,
    WalkInCreate, KitchenHandoffCreate, MenuCookedUpdate, MiscRateUpdate,
)
from backend.auth import get_current_user, check_permission, PermissionChecker
from backend.audit import log_audit, serialize_model, AuditAction
from backend.logging_config import get_logger
from backend.services.mess_billing_calc import get_setting_float
from backend.services.meal_cutoff import get_meal_cutoff_time, is_locked
from backend.services.mess_charge_calc import (
    compute_unbilled_mess_total, compute_unbilled_gas_total, get_order_history, meal_multiplier_for_booking,
    get_member_gas_total, gas_percentage as _policy_gas_percentage, misc_percentage, misc_charge,
    order_unit_price, order_is_cooked,
)
from backend.alerts import create_alert

logger = get_logger("app")
# No router-level permission dependency: KitchenOrder endpoints below need
# "kitchen" (Kitchen NCO only), but Menu/Mess-Gas-Rate endpoints are also
# reached by Manager/Deputy (who never get "kitchen" access) via their own
# "menu"/"mess_rates" permissions - each endpoint checks the module it owns.
router = APIRouter()


def _is_feature_enabled(db: Session, key: str) -> bool:
    flag = db.query(FeatureFlag).filter(FeatureFlag.key == key).first()
    return bool(flag and flag.enabled)


def _recompute_ala_carte_status(db: Session, order: KitchenOrder) -> None:
    """Lazy, on-read recomputation of an a la carte order's SLA state - there is
    no background scheduler in this app, so this (plus light frontend polling)
    is the entire "timer" mechanism. Only touches is_ala_carte orders still in
    pending/cooking. Flips to 'late' once due_at passes, and posts exactly one
    CRITICAL admin alert once escalation_minutes further overdue, guarded by
    escalated_at so repeated reads never duplicate-alert."""
    if not order.is_ala_carte or order.status in ("served", "cancelled") or not order.due_at:
        return
    now = datetime.utcnow()
    if now <= order.due_at:
        return
    if order.status in ("pending", "cooking"):
        order.status = "late"
        db.commit()
    escalation_minutes = get_setting_float(db, "ala_carte_escalation_minutes", 15)
    if order.escalated_at is None and now > order.due_at + timedelta(minutes=escalation_minutes):
        item_name = order.menu_item.name if order.menu_item else "Order"
        create_alert(
            db, f"Kitchen order #{order.id} critically overdue",
            f"{item_name} for {_consumer_name(order) or 'a guest'} is over {escalation_minutes:.0f} min past its SLA deadline.",
            AlertSeverity.CRITICAL, "kitchen", "kitchen_order", order.id,
        )
        order.escalated_at = now
        db.commit()


def _aggregate_suggestions(db: Session, order_date: str, meal_type: str):
    # Member and guest consumption rows combine identically here - the query
    # never discriminates on member_id vs booking_id - this is what makes the
    # suggestion reflect everyone eating that meal, not just members. Returns a
    # list of (menu_item_id, headcount) rows.
    return db.query(
        MealAttendance.menu_item_id, func.count(MealAttendance.id).label("headcount"),
    ).filter(
        MealAttendance.date == order_date,
        MealAttendance.meal_type == meal_type,
        MealAttendance.status.in_(["booked", "attended"]),
        MealAttendance.menu_item_id.isnot(None),
    ).group_by(MealAttendance.menu_item_id).all()


def _attendance_person(row: MealAttendance) -> dict | None:
    """Who this attendance row belongs to, shaped for the Meals board's
    'who's eating this' list. Exactly one of member/booking/guest is set (see
    MealAttendance's model docstring)."""
    if row.member_id:
        return {"kind": "member", "id": row.member_id,
                "name": row.member.full_name if row.member else f"Member #{row.member_id}"}
    if row.booking_id:
        return {"kind": "booking", "id": row.booking_id,
                "name": row.booking.guest_name if row.booking else f"Booking #{row.booking_id}"}
    if row.guest_id:
        return {"kind": "guest", "id": row.guest_id,
                "name": row.guest.full_name if row.guest else f"Guest #{row.guest_id}"}
    return None


def _find_or_create_batch_order(db: Session, meal_date: date, meal_type: str, menu_item_id: int, current_user):
    """The routine (non-ala-carte) batch order for one date+meal+dish, created
    on demand if the Kitchen NCO never ran "Generate from bookings" for it -
    the Meals board lets them cook or price a dish directly, so the order has
    to be able to come into existence from either action. Returns
    (order, before_state) where before_state is None for a fresh one, so the
    caller can log the right audit action."""
    order = db.query(KitchenOrder).filter(
        KitchenOrder.is_ala_carte == False, KitchenOrder.meal_date == meal_date,
        KitchenOrder.meal_type == meal_type, KitchenOrder.menu_item_id == menu_item_id,
        KitchenOrder.status != "cancelled",
    ).order_by(KitchenOrder.created_at.desc()).first()
    if order is not None:
        return order, serialize_model(order)

    headcount = db.query(MealAttendance).filter(
        MealAttendance.date == meal_date, MealAttendance.meal_type == meal_type,
        MealAttendance.menu_item_id == menu_item_id, MealAttendance.status.in_(["booked", "attended"]),
    ).count()
    order = KitchenOrder(
        menu_item_id=menu_item_id, quantity_ordered=max(headcount, 1), status="pending",
        meal_date=meal_date, meal_type=meal_type, source="manual", ordered_by=current_user.id,
    )
    db.add(order)
    return order, None


@router.post("/meal-board/dish-cooked")
async def mark_dish_cooked(data: DishPricingSet, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """One-tap "this dish is done" from the Meals board. Routine batch dishes
    are a two-state flow (pending -> served; the 'prepared' state only exists
    for the older cook/serve pair), so this is the single bump a dish needs.

    Reuses DishPricingSet purely for its date+meal_type+menu_item_id shape -
    the price/gas fields are ignored here. Creates the batch order first if
    the NCO never generated one, so a dish can be cooked straight off the
    board without a separate "Generate from bookings" step."""
    if not check_permission(current_user, "kitchen", "edit"):
        raise HTTPException(status_code=403, detail="Permission denied")
    try:
        MealType(data.meal_type)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid meal_type '{data.meal_type}'")
    if not db.query(MenuItem).filter(MenuItem.id == data.menu_item_id).first():
        raise HTTPException(status_code=404, detail="Menu item not found")

    order, before = _find_or_create_batch_order(db, data.date, data.meal_type, data.menu_item_id, current_user)
    order.status = "served"
    db.commit()
    db.refresh(order)
    log_audit(db, current_user.id, current_user.full_name,
              AuditAction.UPDATE if before else AuditAction.CREATE, "kitchen_orders", order.id,
              before_state=before, after_state=serialize_model(order),
              reason="Marked cooked from the Meals board", ip_address=request.client.host)
    return {"id": order.id, "status": order.status}


@router.get("/meal-board")
async def meal_board(
    order_date: str = Query(..., alias="date"), meal_type: str = Query(...),
    db: Session = Depends(get_db), current_user=Depends(get_current_user),
):
    """Everything the merged Meals board needs for one date+meal in one call:
    each dish with who's eating it and its production/pricing state, the
    special (off-menu) orders running alongside, that day's actual menu, and
    whether the booking cutoff has passed.

    Deliberately does NOT re-derive the attendance roster - who's *present*
    (including dining members present by default with no stored row) stays
    attendance.py's /matrix, which the board fetches alongside this. This
    endpoint only answers "what is being cooked, for whom"."""
    if not check_permission(current_user, "kitchen", "view"):
        raise HTTPException(status_code=403, detail="Permission denied")
    try:
        meal_date = date.fromisoformat(order_date)
    except ValueError:
        raise HTTPException(status_code=400, detail="date must be an ISO date (YYYY-MM-DD)")
    try:
        MealType(meal_type)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid meal_type '{meal_type}'")

    # Everyone with a dish assigned for this meal, grouped by dish.
    assigned_rows = db.query(MealAttendance).filter(
        MealAttendance.date == meal_date, MealAttendance.meal_type == meal_type,
        MealAttendance.status.in_(["booked", "attended"]),
        MealAttendance.menu_item_id.isnot(None),
    ).all()
    eaters_by_dish: dict[int, list] = {}
    for row in assigned_rows:
        person = _attendance_person(row)
        if person:
            eaters_by_dish.setdefault(row.menu_item_id, []).append(person)

    # Routine batch orders already raised for this meal, keyed by dish - this
    # is where a dish's cook status and its price/gas override live.
    orders = db.query(KitchenOrder).filter(
        KitchenOrder.is_ala_carte == False, KitchenOrder.meal_date == meal_date,
        KitchenOrder.meal_type == meal_type, KitchenOrder.status != "cancelled",
    ).order_by(KitchenOrder.created_at.desc()).all()
    order_by_dish = {}
    for o in orders:
        order_by_dish.setdefault(o.menu_item_id, o)

    item_ids = set(eaters_by_dish) | set(order_by_dish)
    items_by_id = {i.id: i for i in db.query(MenuItem).filter(MenuItem.id.in_(item_ids)).all()} if item_ids else {}

    dishes = []
    for item_id in item_ids:
        item = items_by_id.get(item_id)
        o = order_by_dish.get(item_id)
        eaters = eaters_by_dish.get(item_id, [])
        dishes.append({
            "menu_item_id": item_id,
            "name": item.name if item else f"Item #{item_id}",
            "menu_price": float(item.price) if item else 0.0,
            "headcount": len(eaters),
            "eaters": sorted(eaters, key=lambda p: p["name"]),
            "order_id": o.id if o else None,
            "status": o.status if o else None,
            "quantity_ordered": o.quantity_ordered if o else None,
            "price_override": float(o.price_override) if o and o.price_override is not None else None,
            "gas_amount": float(o.gas_amount) if o and o.gas_amount is not None else None,
        })
    dishes.sort(key=lambda d: (-d["headcount"], d["name"]))

    # Special (off-menu) orders - the same KitchenOrder.is_ala_carte records,
    # surfaced on this board instead of a separate queue.
    special = db.query(KitchenOrder).filter(
        KitchenOrder.is_ala_carte == True, KitchenOrder.status != "cancelled",
    ).order_by(KitchenOrder.created_at.desc()).all()
    for o in special:
        _recompute_ala_carte_status(db, o)
    special_out = [{
        "id": o.id, "menu_item_id": o.menu_item_id,
        "name": o.menu_item.name if o.menu_item else f"Item #{o.menu_item_id}",
        "consumer_name": _consumer_name(o), "quantity_ordered": o.quantity_ordered,
        "status": o.status, "due_at": o.due_at, "cooking_started_at": o.cooking_started_at,
    } for o in special]

    weekday = meal_date.strftime("%A").lower()
    menu_options = db.query(MenuItem).filter(
        MenuItem.is_active == True, MenuItem.meal_type == _parse_meal_type(meal_type),
        or_(MenuItem.day_of_week.is_(None), MenuItem.day_of_week == weekday),
    ).order_by(MenuItem.name).all()

    cutoff = get_meal_cutoff_time(db, meal_type)
    return {
        "date": meal_date, "meal_type": meal_type,
        "locked": is_locked(meal_date, cutoff), "cutoff": cutoff.strftime("%H:%M"),
        "dishes": dishes,
        "special_orders": special_out,
        "menu_options": [{"id": m.id, "name": m.name, "price": float(m.price)} for m in menu_options],
    }


@router.post("/meal-board/copy-last")
async def copy_last_meal(data: CopyLastMealRequest, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """Roll the previous occurrence of this meal forward: everyone present
    today who has no dish yet gets whatever they ate the last time this meal
    ran. The institutional-catering default - the roster carries over and
    staff only touch the exceptions - instead of rebuilding the same
    assignment from scratch every service.

    `entries` is who's present, supplied by the caller rather than re-derived
    here: a dining member is present by DEFAULT with no stored row at all
    (see attendance.py's _matrix_row), so a server-side "rows with no dish"
    query would skip exactly the common case. The board already holds that
    roster from /attendance/matrix, so it says who to fill.

    Only ever fills blanks - a dish already chosen for today is never
    overwritten, and nobody is marked present who wasn't already."""
    if not check_permission(current_user, "attendance", "create"):
        raise HTTPException(status_code=403, detail="Permission denied")
    cutoff = get_meal_cutoff_time(db, data.meal_type)
    if is_locked(data.date, cutoff):
        raise HTTPException(status_code=400, detail=f"{data.meal_type} on {data.date} is final - booking closed at {cutoff.strftime('%H:%M')}")

    # The most recent earlier day this meal actually had dishes assigned.
    source_date = db.query(MealAttendance.date).filter(
        MealAttendance.meal_type == data.meal_type, MealAttendance.date < data.date,
        MealAttendance.menu_item_id.isnot(None),
        MealAttendance.status.in_(["booked", "attended"]),
    ).order_by(MealAttendance.date.desc()).limit(1).scalar()
    if source_date is None:
        return {"filled": 0, "source_date": None}

    def key_of(member_id, booking_id, guest_id):
        if member_id:
            return ("member", member_id)
        if booking_id:
            return ("booking", booking_id)
        return ("guest", guest_id)

    dish_for = {
        key_of(r.member_id, r.booking_id, r.guest_id): r.menu_item_id
        for r in db.query(MealAttendance).filter(
            MealAttendance.date == source_date, MealAttendance.meal_type == data.meal_type,
            MealAttendance.menu_item_id.isnot(None),
        ).all()
    }

    existing = {
        key_of(r.member_id, r.booking_id, r.guest_id): r
        for r in db.query(MealAttendance).filter(
            MealAttendance.date == data.date, MealAttendance.meal_type == data.meal_type,
        ).all()
    }

    filled = 0
    for entry in data.entries:
        if entry.kind not in ("member", "booking", "guest"):
            continue
        key = (entry.kind, entry.id)
        dish = dish_for.get(key)
        if dish is None:
            continue
        row = existing.get(key)
        if row is None:
            row = MealAttendance(
                member_id=entry.id if entry.kind == "member" else None,
                booking_id=entry.id if entry.kind == "booking" else None,
                guest_id=entry.id if entry.kind == "guest" else None,
                date=data.date, meal_type=data.meal_type, method="manual",
                menu_item_id=dish,
            )
            db.add(row)
            filled += 1
        elif row.menu_item_id is None and row.status in (AttendanceStatus.BOOKED, AttendanceStatus.ATTENDED):
            row.menu_item_id = dish
            filled += 1

    if filled:
        db.commit()
        log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "meal_attendance", None,
                  after_state={"date": str(data.date), "meal_type": data.meal_type, "copied_from": str(source_date), "filled": filled},
                  reason="Copied dish assignments from the previous meal",
                  ip_address=request.client.host)
    return {"filled": filled, "source_date": source_date}


@router.get("/orders")
async def list_kitchen_orders(
    status: str = "", order_date: str = Query("", alias="date"),
    page: int = Query(1, ge=1), page_size: int = Query(50, ge=1, le=100),
    db: Session = Depends(get_db), current_user=Depends(get_current_user),
):
    if not check_permission(current_user, "kitchen", "view"):
        raise HTTPException(status_code=403, detail="Permission denied")
    query = db.query(KitchenOrder)
    if status:
        query = query.filter(KitchenOrder.status == status)
    if order_date:
        try:
            parsed = date.fromisoformat(order_date)
        except ValueError:
            raise HTTPException(status_code=400, detail="date must be an ISO date (YYYY-MM-DD)")
        day_start = datetime.combine(parsed, datetime.min.time())
        day_end = datetime.combine(parsed, datetime.max.time())
        query = query.filter(KitchenOrder.created_at >= day_start, KitchenOrder.created_at <= day_end)

    total = query.count()
    orders = query.order_by(KitchenOrder.created_at.desc()).offset((page - 1) * page_size).limit(page_size).all()
    for o in orders:
        _recompute_ala_carte_status(db, o)
    return {"items": [
        {"id": o.id, "menu_item_id": o.menu_item_id, "menu_item_name": o.menu_item.name if o.menu_item else None,
         "quantity_ordered": o.quantity_ordered, "actual_portions": o.actual_portions,
         "status": o.status, "notes": o.notes, "meal_date": o.meal_date, "meal_type": o.meal_type,
         "source": o.source, "ordered_by": o.ordered_by, "created_at": o.created_at,
         "is_ala_carte": bool(o.is_ala_carte), "consumer_type": o.consumer_type,
         "member_id": o.member_id, "booking_id": o.booking_id, "consumer_name": _consumer_name(o),
         "sla_minutes": o.sla_minutes, "due_at": o.due_at, "cooking_started_at": o.cooking_started_at,
         "gas_amount": float(o.gas_amount) if o.gas_amount is not None else None,
         "price_override": float(o.price_override) if o.price_override is not None else None,
         } for o in orders], "total": total}


@router.get("/checked-in-guests")
async def checked_in_guests(db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """Minimal checked-in-guest list (id/name/room) for the a la carte order
    dialog's "Guest" picker. Kitchen NCO has no bookings/rooms_overview
    permission at all (see the Kitchen NCO block in migrations/access.py) -
    GET /bookings would 403 for them - so this is a kitchen:view-gated slice
    of the same Booking data mess_charges_overview/_departure_bookings
    already read directly in this file, just shaped for a dropdown."""
    if not check_permission(current_user, "kitchen", "view"):
        raise HTTPException(status_code=403, detail="Permission denied")
    bookings = db.query(Booking).filter(Booking.status == "checked_in").order_by(Booking.guest_name).all()
    return [{"id": b.id, "guest_name": b.guest_name, "room_number": b.room.room_number if b.room else None} for b in bookings]


def _consumer_name(order: KitchenOrder) -> str | None:
    if order.member_id and order.member:
        return order.member.full_name
    if order.booking_id and order.booking:
        return order.booking.guest_name
    if order.guest_id and order.guest:
        return order.guest.full_name
    return None


@router.post("/orders")
async def create_kitchen_order(data: KitchenOrderCreate, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    if not check_permission(current_user, "kitchen", "create"):
        raise HTTPException(status_code=403, detail="Permission denied")
    if data.menu_item_id:
        menu_item = db.query(MenuItem).filter(MenuItem.id == data.menu_item_id).first()
        if not menu_item:
            raise HTTPException(status_code=404, detail="Menu item not found")
        unit_price = float(menu_item.price)
    else:
        if not data.is_ala_carte:
            raise HTTPException(status_code=400, detail="A dish that isn't on the menu can only be a special order for a customer")
        menu_item = _special_order_item(db)
        unit_price = float(data.custom_price or 0)
    if data.is_ala_carte:
        if data.member_id and not db.query(Member).filter(Member.id == data.member_id).first():
            raise HTTPException(status_code=404, detail="Member not found")
        if data.booking_id and not db.query(Booking).filter(Booking.id == data.booking_id).first():
            raise HTTPException(status_code=404, detail="Booking not found")
        if data.guest_id and not db.query(Guest).filter(Guest.id == data.guest_id).first():
            raise HTTPException(status_code=404, detail="Walk-in guest not found")

    order = KitchenOrder(menu_item_id=menu_item.id, quantity_ordered=data.quantity_ordered, notes=data.notes, status="pending", source="manual", ordered_by=current_user.id)
    if data.is_ala_carte:
        order.unit_price = unit_price
        if not data.menu_item_id:
            order.custom_name = data.custom_name.strip()
            order.is_cooked = True if data.is_cooked is None else data.is_cooked
        order.guest_id = data.guest_id
        sla_minutes = data.sla_minutes or int(get_setting_float(db, "ala_carte_default_sla_minutes", 45))
        order.is_ala_carte = True
        order.consumer_type = data.consumer_type
        order.member_id = data.member_id
        order.booking_id = data.booking_id
        order.sla_minutes = sla_minutes
        order.due_at = datetime.utcnow() + timedelta(minutes=sla_minutes)
    db.add(order)
    db.commit()
    db.refresh(order)

    log_audit(db, current_user.id, current_user.full_name, AuditAction.CREATE, "kitchen_orders", order.id, after_state=serialize_model(order), ip_address=request.client.host)
    return _desk_order_out(db, order)


@router.get("/suggested-orders")
async def suggested_orders(
    order_date: str = Query(..., alias="date"), meal_type: str = Query(...),
    db: Session = Depends(get_db), current_user=Depends(get_current_user),
):
    if not check_permission(current_user, "kitchen", "view"):
        raise HTTPException(status_code=403, detail="Permission denied")
    rows = _aggregate_suggestions(db, order_date, meal_type)
    menu_item_ids = [r.menu_item_id for r in rows]
    items_by_id = {i.id: i for i in db.query(MenuItem).filter(MenuItem.id.in_(menu_item_ids)).all()} if menu_item_ids else {}

    return [{"menu_item_id": r.menu_item_id, "menu_item_name": items_by_id[r.menu_item_id].name if r.menu_item_id in items_by_id else None,
             "suggested_quantity": r.headcount} for r in rows]


@router.post("/orders/generate")
async def generate_orders_from_bookings(
    order_date: str = Query(..., alias="date"), meal_type: str = Query(...),
    request: Request = None, db: Session = Depends(get_db), current_user=Depends(get_current_user),
):
    """Promote a date/meal's combined member+guest bookings into pending kitchen
    orders in one shot. Idempotent: a menu item that already has a non-cancelled
    order for the same meal_date/meal_type is skipped rather than duplicated."""
    if not check_permission(current_user, "kitchen", "create"):
        raise HTTPException(status_code=403, detail="Permission denied")
    try:
        meal_date = date.fromisoformat(order_date)  # Date column needs a real date, not the raw query string
    except ValueError:
        raise HTTPException(status_code=400, detail="date must be an ISO date (YYYY-MM-DD)")

    rows = _aggregate_suggestions(db, order_date, meal_type)
    menu_item_ids = [r.menu_item_id for r in rows]
    items_by_id = {i.id: i for i in db.query(MenuItem).filter(MenuItem.id.in_(menu_item_ids)).all()} if menu_item_ids else {}

    # Existing non-cancelled orders already covering this meal_date/meal_type.
    already_ordered = {
        o.menu_item_id for o in db.query(KitchenOrder).filter(
            KitchenOrder.meal_date == meal_date,
            KitchenOrder.meal_type == meal_type,
            KitchenOrder.status != "cancelled",
        ).all()
    }

    created, skipped = [], []
    for r in rows:
        item_name = items_by_id[r.menu_item_id].name if r.menu_item_id in items_by_id else None
        if r.menu_item_id in already_ordered:
            skipped.append({"menu_item_id": r.menu_item_id, "menu_item_name": item_name})
            continue
        order = KitchenOrder(
            menu_item_id=r.menu_item_id, quantity_ordered=r.headcount, status="pending",
            meal_date=meal_date, meal_type=meal_type, source="auto_from_bookings",
            ordered_by=current_user.id,
        )
        db.add(order)
        db.commit()
        db.refresh(order)
        created.append({"id": order.id, "menu_item_id": r.menu_item_id, "menu_item_name": item_name, "quantity_ordered": r.headcount})

    log_audit(db, current_user.id, current_user.full_name, AuditAction.CREATE, "kitchen_orders", None,
              after_state={"date": order_date, "meal_type": meal_type, "created": len(created), "skipped": len(skipped)},
              ip_address=request.client.host if request else None)
    return {"created": created, "skipped": skipped}


@router.post("/orders/{order_id}/prepare")
async def prepare_kitchen_order(order_id: int, data: KitchenOrderPrepareRequest, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    if not check_permission(current_user, "kitchen", "edit"):
        raise HTTPException(status_code=403, detail="Permission denied")
    order = db.query(KitchenOrder).filter(KitchenOrder.id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="Kitchen order not found")
    if order.status != "pending":
        raise HTTPException(status_code=400, detail="Only a pending order can be prepared")

    before = serialize_model(order)
    if _is_feature_enabled(db, "portion_tracking") and data.actual_portions is not None:
        order.actual_portions = data.actual_portions
    order.status = "prepared"
    db.commit()
    db.refresh(order)

    log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "kitchen_orders", order.id, before_state=before, after_state=serialize_model(order), ip_address=request.client.host)
    return order


@router.post("/orders/{order_id}/cook")
async def cook_kitchen_order(order_id: int, data: KitchenOrderPrepareRequest, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """One-tap 'Mark Cooked' - collapses prepare+serve, straight to served.
    Only a pending order can be cooked."""
    if not check_permission(current_user, "kitchen", "edit"):
        raise HTTPException(status_code=403, detail="Permission denied")
    order = db.query(KitchenOrder).filter(KitchenOrder.id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="Kitchen order not found")
    if order.status != "pending":
        raise HTTPException(status_code=400, detail="Only a pending order can be cooked")

    before = serialize_model(order)
    if _is_feature_enabled(db, "portion_tracking") and data.actual_portions is not None:
        order.actual_portions = data.actual_portions
    order.status = "served"
    db.commit()
    db.refresh(order)

    log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "kitchen_orders", order.id, before_state=before, after_state=serialize_model(order), ip_address=request.client.host)
    return order


@router.post("/orders/{order_id}/serve")
async def serve_kitchen_order(order_id: int, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    if not check_permission(current_user, "kitchen", "edit"):
        raise HTTPException(status_code=403, detail="Permission denied")
    order = db.query(KitchenOrder).filter(KitchenOrder.id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="Kitchen order not found")
    if order.status != "prepared":
        raise HTTPException(status_code=400, detail="Only a prepared order can be served")

    before = serialize_model(order)
    order.status = "served"
    db.commit()
    db.refresh(order)

    log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "kitchen_orders", order.id, before_state=before, after_state=serialize_model(order), ip_address=request.client.host)
    return order


@router.post("/orders/{order_id}/start-cooking")
async def start_cooking_kitchen_order(order_id: int, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """A la carte only: Pending/Late -> Cooking."""
    if not check_permission(current_user, "kitchen", "edit"):
        raise HTTPException(status_code=403, detail="Permission denied")
    order = db.query(KitchenOrder).filter(KitchenOrder.id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="Kitchen order not found")
    if not order.is_ala_carte:
        raise HTTPException(status_code=400, detail="Only an a la carte order uses this transition")
    _recompute_ala_carte_status(db, order)
    if order.status not in ("pending", "late"):
        raise HTTPException(status_code=400, detail="Only a pending or late order can start cooking")

    before = serialize_model(order)
    order.status = "cooking"
    order.cooking_started_at = datetime.utcnow()
    db.commit()
    db.refresh(order)

    log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "kitchen_orders", order.id, before_state=before, after_state=serialize_model(order), ip_address=request.client.host)
    return order


@router.post("/orders/{order_id}/complete")
async def complete_ala_carte_order(order_id: int, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """A la carte only: Cooking/Late -> Completed. Maps onto the existing
    terminal 'served' status string - no new terminal value needed."""
    if not check_permission(current_user, "kitchen", "edit"):
        raise HTTPException(status_code=403, detail="Permission denied")
    order = db.query(KitchenOrder).filter(KitchenOrder.id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="Kitchen order not found")
    if not order.is_ala_carte:
        raise HTTPException(status_code=400, detail="Only an a la carte order uses this transition")
    _recompute_ala_carte_status(db, order)
    if order.status not in ("pending", "cooking", "late"):
        raise HTTPException(status_code=400, detail="Only an open order can be marked served")

    before = serialize_model(order)
    order.status = "served"
    db.commit()
    db.refresh(order)

    log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "kitchen_orders", order.id, before_state=before, after_state=serialize_model(order), ip_address=request.client.host)
    return order


@router.get("/orders/late-summary")
async def late_orders_summary(db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """Cheap count+list backing the Kitchen Production tab's late-orders banner."""
    if not check_permission(current_user, "kitchen", "view"):
        raise HTTPException(status_code=403, detail="Permission denied")
    candidates = db.query(KitchenOrder).filter(
        KitchenOrder.is_ala_carte == True, KitchenOrder.status.in_(["pending", "cooking", "late"]),
    ).all()
    for o in candidates:
        _recompute_ala_carte_status(db, o)
    late = [o for o in candidates if o.status == "late"]
    return {"count": len(late), "items": [
        {"id": o.id, "menu_item_name": o.menu_item.name if o.menu_item else None,
         "consumer_name": _consumer_name(o), "due_at": o.due_at} for o in late]}


@router.post("/orders/{order_id}/cancel")
async def cancel_kitchen_order(order_id: int, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    if not check_permission(current_user, "kitchen", "edit"):
        raise HTTPException(status_code=403, detail="Permission denied")
    order = db.query(KitchenOrder).filter(KitchenOrder.id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="Kitchen order not found")
    if order.status not in ("pending", "prepared", "cooking", "late"):
        raise HTTPException(status_code=400, detail="Only a pending, prepared, cooking, or late order can be cancelled")

    before = serialize_model(order)
    order.status = "cancelled"
    db.commit()
    db.refresh(order)

    log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "kitchen_orders", order.id, before_state=before, after_state=serialize_model(order), ip_address=request.client.host)
    return order


@router.put("/dish-pricing")
async def set_dish_pricing(data: DishPricingSet, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """Sets the per-head food price override and/or gas charge for one
    routine date+meal+dish, entered once and automatically applied to
    everyone with an 'attended' MealAttendance row for that same date+meal+
    dish - see KitchenOrder.price_override/gas_amount's model docstrings and
    mess_charge_calc.py's _dish_pricing_order/_effective_dish_price. Finds
    the matching non-ala-carte batch order for this triple, or creates one
    (source='manual') if none exists yet, so the Kitchen NCO can price a
    dish straight from a person's breakdown table without first needing to
    "Generate from bookings" for that date/meal. Same mess_rates:edit gate
    as the mess-wide Gas Charge Rate."""
    if not check_permission(current_user, "mess_rates", "edit"):
        raise HTTPException(status_code=403, detail="Permission denied")
    try:
        MealType(data.meal_type)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid meal_type '{data.meal_type}'")
    if not db.query(MenuItem).filter(MenuItem.id == data.menu_item_id).first():
        raise HTTPException(status_code=404, detail="Menu item not found")

    order, before = _find_or_create_batch_order(db, data.date, data.meal_type, data.menu_item_id, current_user)

    order.price_override = data.price_override
    order.gas_amount = data.gas_amount
    db.commit()
    db.refresh(order)

    log_audit(db, current_user.id, current_user.full_name,
              AuditAction.UPDATE if before else AuditAction.CREATE, "kitchen_orders", order.id,
              before_state=before, after_state=serialize_model(order), ip_address=request.client.host)
    return {
        "id": order.id,
        "price_override": float(order.price_override) if order.price_override is not None else None,
        "gas_amount": float(order.gas_amount) if order.gas_amount is not None else None,
    }


# --- Menu: Kitchen NCO proposes, Manager approves (mirrors billing.py's
# InvoiceEditRequest flow exactly) ---

def _menu_item_edit_request_out(db: Session, req: MenuItemEditRequest) -> dict:
    from backend.models import User
    requester = db.query(User).filter(User.id == req.requested_by).first() if req.requested_by else None
    original = req.menu_item
    return {
        "id": req.id, "menu_item_id": req.menu_item_id, "is_new_item": bool(req.is_new_item),
        "original_name": original.name if original else None,
        "original_price": float(original.price) if original else None,
        "proposed_name": req.proposed_name, "proposed_price": float(req.proposed_price),
        "proposed_meal_type": req.proposed_meal_type.value if hasattr(req.proposed_meal_type, "value") else req.proposed_meal_type,
        "proposed_day_of_week": req.proposed_day_of_week,
        "reason": req.reason, "status": req.status.value,
        "requested_by_name": requester.full_name if requester else None,
        "requested_at": req.requested_at, "decision_reason": req.decision_reason,
    }


def _parse_meal_type(value: str) -> MealType:
    try:
        return MealType(value)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"meal_type must be one of {[m.value for m in MealType]}")


@router.get("/menu")
async def list_menu_items(meal_type: str = "", for_date: str = Query("", alias="date"),
                          db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """Open to any authenticated user - Billing/Attendance need to read
    prices/items without operating the Kitchen module (same as the old
    menu_prices GET).

    `date` narrows to what's actually on the menu that day: items pinned to
    that weekday plus everyday (day_of_week NULL) items. Without it a single
    meal slot returns the whole week's items at once (~27 for Lunch), which
    is unusable as a dish picker."""
    query = db.query(MenuItem).filter(MenuItem.is_active == True)
    if meal_type:
        query = query.filter(MenuItem.meal_type == _parse_meal_type(meal_type))
    if for_date:
        try:
            weekday = date.fromisoformat(for_date).strftime("%A").lower()
        except ValueError:
            raise HTTPException(status_code=400, detail="date must be an ISO date (YYYY-MM-DD)")
        query = query.filter(or_(MenuItem.day_of_week.is_(None), MenuItem.day_of_week == weekday))
    items = query.order_by(MenuItem.day_of_week, MenuItem.name).all()
    return [{"id": i.id, "name": i.name, "meal_type": i.meal_type.value, "day_of_week": i.day_of_week,
             "price": float(i.price), "is_active": i.is_active,
             "is_cooked": True if i.is_cooked is None else bool(i.is_cooked)} for i in items]


@router.post("/menu")
async def propose_new_menu_item(data: MenuItemProposal, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    if not check_permission(current_user, "menu", "create"):
        raise HTTPException(status_code=403, detail="Permission denied")
    req = MenuItemEditRequest(
        is_new_item=True, proposed_name=data.name, proposed_price=data.price,
        proposed_meal_type=_parse_meal_type(data.meal_type), proposed_day_of_week=data.day_of_week,
        reason=data.reason, requested_by=current_user.id,
    )
    db.add(req)
    db.commit()
    db.refresh(req)
    log_audit(db, current_user.id, current_user.full_name, AuditAction.CREATE, "menu_item_edit_requests", req.id,
              after_state=serialize_model(req), ip_address=request.client.host)
    return _menu_item_edit_request_out(db, req)


@router.put("/menu/{item_id}")
async def propose_menu_item_edit(item_id: int, data: MenuItemProposal, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    if not check_permission(current_user, "menu", "edit"):
        raise HTTPException(status_code=403, detail="Permission denied")
    item = db.query(MenuItem).filter(MenuItem.id == item_id).first()
    if not item:
        raise HTTPException(status_code=404, detail="Menu item not found")
    existing = db.query(MenuItemEditRequest).filter(
        MenuItemEditRequest.menu_item_id == item_id, MenuItemEditRequest.status == EditRequestStatus.PENDING,
    ).first()
    if existing:
        raise HTTPException(status_code=400, detail="This item already has a change pending approval")

    req = MenuItemEditRequest(
        menu_item_id=item_id, is_new_item=False, proposed_name=data.name, proposed_price=data.price,
        proposed_meal_type=_parse_meal_type(data.meal_type), proposed_day_of_week=data.day_of_week,
        reason=data.reason, requested_by=current_user.id,
    )
    db.add(req)
    db.commit()
    db.refresh(req)
    log_audit(db, current_user.id, current_user.full_name, AuditAction.CREATE, "menu_item_edit_requests", req.id,
              after_state=serialize_model(req), ip_address=request.client.host)
    return _menu_item_edit_request_out(db, req)


@router.get("/menu/edit-requests")
async def list_menu_edit_requests(status: str = "pending", db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """Used both by the Kitchen NCO (their own submitted requests) and the
    Manager (the approval queue)."""
    if not (check_permission(current_user, "menu", "create") or check_permission(current_user, "menu", "edit")
            or check_permission(current_user, "menu", "approve")):
        raise HTTPException(status_code=403, detail="Permission denied")
    query = db.query(MenuItemEditRequest)
    if status:
        try:
            query = query.filter(MenuItemEditRequest.status == EditRequestStatus(status))
        except ValueError:
            raise HTTPException(status_code=400, detail="status must be pending, approved, or rejected")
    reqs = query.order_by(MenuItemEditRequest.requested_at.desc()).all()
    return [_menu_item_edit_request_out(db, r) for r in reqs]


@router.post("/menu/edit-requests/{request_id}/approve")
async def approve_menu_edit_request(request_id: int, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    if not check_permission(current_user, "menu", "approve"):
        raise HTTPException(status_code=403, detail="Permission denied")
    req = db.query(MenuItemEditRequest).filter(MenuItemEditRequest.id == request_id).first()
    if not req:
        raise HTTPException(status_code=404, detail="Edit request not found")
    if req.status != EditRequestStatus.PENDING:
        raise HTTPException(status_code=400, detail=f"Request already {req.status.value}")

    if req.is_new_item:
        item = MenuItem(name=req.proposed_name, price=req.proposed_price,
                         meal_type=req.proposed_meal_type, day_of_week=req.proposed_day_of_week)
        db.add(item)
        db.flush()
        after_state = serialize_model(item)
        before_state = None
    else:
        item = req.menu_item
        if not item:
            raise HTTPException(status_code=404, detail="Menu item no longer exists")
        before_state = serialize_model(item)
        item.name = req.proposed_name
        item.price = req.proposed_price
        item.meal_type = req.proposed_meal_type
        item.day_of_week = req.proposed_day_of_week
        after_state = serialize_model(item)

    req.status = EditRequestStatus.APPROVED
    req.decided_by = current_user.id
    req.decided_at = datetime.utcnow()
    db.commit()
    db.refresh(item)
    db.refresh(req)

    log_audit(db, current_user.id, current_user.full_name,
              AuditAction.CREATE if req.is_new_item else AuditAction.UPDATE, "menu_items", item.id,
              before_state=before_state, after_state=after_state, reason=req.reason, ip_address=request.client.host)
    return _menu_item_edit_request_out(db, req)


@router.post("/menu/edit-requests/{request_id}/reject")
async def reject_menu_edit_request(request_id: int, data: EditRequestReject, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    if not check_permission(current_user, "menu", "approve"):
        raise HTTPException(status_code=403, detail="Permission denied")
    req = db.query(MenuItemEditRequest).filter(MenuItemEditRequest.id == request_id).first()
    if not req:
        raise HTTPException(status_code=404, detail="Edit request not found")
    if req.status != EditRequestStatus.PENDING:
        raise HTTPException(status_code=400, detail=f"Request already {req.status.value}")

    before = serialize_model(req)
    req.status = EditRequestStatus.REJECTED
    req.decided_by = current_user.id
    req.decided_at = datetime.utcnow()
    req.decision_reason = data.reason
    db.commit()
    db.refresh(req)

    log_audit(db, current_user.id, current_user.full_name, AuditAction.OVERRIDE, "menu_item_edit_requests", req.id,
              before_state=before, after_state=serialize_model(req), reason=data.reason, ip_address=request.client.host)
    return _menu_item_edit_request_out(db, req)


# --- Gas charge rate: Kitchen NCO sets this percentage directly (no
# approval gate, unlike menu pricing above) - every change is logged to
# GasChargeRateHistory for the Manager's trend graph. Extra Messing itself
# is never a settable rate - see mess_charge_calc.py, it's always computed
# from actual orders. ---

@router.get("/gas-rate")
async def get_gas_rate(db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    if not (check_permission(current_user, "mess_rates", "view") or check_permission(current_user, "mess_rates", "edit")):
        raise HTTPException(status_code=403, detail="Permission denied")
    row = db.query(GasChargeRate).first()
    return {"percentage": float(row.percentage) if row else 0.0, "updated_at": row.updated_at if row else None}


@router.put("/gas-rate")
async def upsert_gas_rate(data: GasChargeRateUpdate, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    if not check_permission(current_user, "mess_rates", "edit"):
        raise HTTPException(status_code=403, detail="Permission denied")

    row = db.query(GasChargeRate).first()
    old_percentage = float(row.percentage) if row else 0.0
    if row:
        row.percentage = data.percentage
        row.updated_by = current_user.id
    else:
        row = GasChargeRate(percentage=data.percentage, updated_by=current_user.id)
        db.add(row)
    db.add(GasChargeRateHistory(old_percentage=old_percentage, new_percentage=data.percentage, changed_by=current_user.id))
    db.commit()
    db.refresh(row)

    log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "gas_charge_rate", row.id,
              before_state={"percentage": old_percentage}, after_state={"percentage": float(row.percentage)}, ip_address=request.client.host)
    return {"percentage": float(row.percentage), "updated_at": row.updated_at}


@router.get("/gas-rate/history")
async def gas_rate_history(db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    if not (check_permission(current_user, "mess_rates", "view") or check_permission(current_user, "mess_rates", "edit")):
        raise HTTPException(status_code=403, detail="Permission denied")
    rows = db.query(GasChargeRateHistory).order_by(GasChargeRateHistory.changed_at).all()
    return [{"old_percentage": float(r.old_percentage), "new_percentage": float(r.new_percentage),
             "changed_at": r.changed_at} for r in rows]


# --- Mess charges overview + order history: replaces the old one-guest-at-a-
# time picker. Covers active Members and currently checked-in Guests
# together - see mess_charge_calc.py for what "unbilled mess total" means
# for each consumer type. ---

def _can_view_mess_overview(current_user) -> bool:
    return (check_permission(current_user, "kitchen", "view") or check_permission(current_user, "members", "view")
            or check_permission(current_user, "clerk_desk", "view") or check_permission(current_user, "billing", "view"))


def _gas_percentage(db: Session) -> float:
    return _policy_gas_percentage(db)


@router.get("/mess-charges-overview")
async def mess_charges_overview(consumer_type: str = "all", db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    if not _can_view_mess_overview(current_user):
        raise HTTPException(status_code=403, detail="Permission denied")
    if consumer_type not in ("all", "member", "guest"):
        raise HTTPException(status_code=400, detail="consumer_type must be 'all', 'member', or 'guest'")

    rows = []
    fallback_percentage = _gas_percentage(db)
    # HRA members currently occupying a room are shown once, as the richer
    # "guest" row (with room number) - not double-counted as a member row too.
    hra_member_ids = {b.member_id for b in db.query(Booking).filter(
        Booking.status == "checked_in", Booking.nature_of_duty == "hra", Booking.member_id.isnot(None),
    ).all()}

    today = date.today()
    if consumer_type in ("all", "member"):
        for m in db.query(Member).filter(Member.status == MemberStatus.ACTIVE).all():
            if m.id in hra_member_ids:
                continue
            total, _, _, _ = compute_unbilled_mess_total(db, member_id=m.id)
            # A live preview of what this month's generate_bills run would
            # charge this member for gas so far (per-dish amount where the
            # NCO has set one, mess-wide percentage fallback otherwise) - see
            # get_member_gas_total. Not itself "unbilled" in the row-level
            # sense guests use, since member routine dining is only ever
            # actually billed monthly.
            gas_total = get_member_gas_total(db, m.id, today.month, today.year, fallback_percentage=fallback_percentage)
            rows.append({"consumer_type": "member", "consumer_id": m.id, "name": m.full_name,
                         "sub_label": f"{m.rank} · {m.unit}" if m.unit else m.rank,
                         "unbilled_mess_total": total, "unbilled_gas_total": gas_total})

    if consumer_type in ("all", "guest"):
        from backend.models import User
        checked_in_bookings = db.query(Booking).filter(Booking.status == "checked_in").all()
        finalizer_ids = {b.kitchen_finalized_by for b in checked_in_bookings if b.kitchen_finalized_by} | \
            {b.booking_finalized_by for b in checked_in_bookings if b.booking_finalized_by}
        names_by_id = {u.id: u.full_name for u in db.query(User).filter(User.id.in_(finalizer_ids)).all()} if finalizer_ids else {}
        for b in checked_in_bookings:
            meal_multiplier = meal_multiplier_for_booking(db, b)
            total, _, attendance_rows, _ = compute_unbilled_mess_total(db, booking_id=b.id, meal_multiplier=meal_multiplier)
            gas_total = compute_unbilled_gas_total(db, attendance_rows, meal_multiplier=meal_multiplier, fallback_percentage=fallback_percentage)
            rows.append({
                "consumer_type": "guest", "consumer_id": b.id, "name": b.guest_name,
                "sub_label": b.room.room_number if b.room else None,
                # An HRA member occupying a room appears ONLY as a guest row
                # (see hra_member_ids above), but their meals are recorded
                # against member_id - without this the UI has no way to look
                # up their history and silently shows an empty one.
                "member_id": b.member_id,
                "unbilled_mess_total": total, "unbilled_gas_total": gas_total,
                # Checking-out context (see Booking.kitchen_finalized_at's model
                # docstring) so the breakdown dialog can surface a "checking
                # out" banner + the same Finalize action Departures offers,
                # without a second fetch.
                "is_departing": b.check_out <= today and b.nature_of_duty != "hra",
                "kitchen_finalized_by_name": names_by_id.get(b.kitchen_finalized_by),
                "booking_finalized_by_name": names_by_id.get(b.booking_finalized_by),
            })

    return rows


@router.get("/order-history")
async def order_history(member_id: int = 0, booking_id: int = 0, guest_id: int = 0, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    if not _can_view_mess_overview(current_user):
        raise HTTPException(status_code=403, detail="Permission denied")
    if sum(bool(x) for x in (member_id, booking_id, guest_id)) != 1:
        raise HTTPException(status_code=400, detail="Provide exactly one of member_id, booking_id, guest_id")
    return get_order_history(db, member_id=member_id or None, booking_id=booking_id or None, guest_id=guest_id or None)


# --- Departures: a narrow, Kitchen-scoped view of today's/overdue checkouts
# (guest name + room + unbilled mess/gas total only, not the full Bookings
# module) so the Kitchen NCO can see who's leaving and finalize their
# mess/gas charges before they check out - see Booking.kitchen_finalized_at's
# model docstring. Booking NCO's equivalent lives in bookings.py, stamping
# the same booking's booking_finalized_at instead. Neither stamp blocks
# checkout - the Clerk sees both statuses at checkout time as context. ---

def _departure_bookings(db: Session):
    today = date.today()
    return today, db.query(Booking).filter(
        Booking.check_out <= today, Booking.status == "checked_in",
        or_(Booking.nature_of_duty.is_(None), Booking.nature_of_duty != "hra"),
    ).order_by(Booking.check_out.asc()).all()


@router.get("/departures")
async def kitchen_departures(db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    if not check_permission(current_user, "kitchen", "view"):
        raise HTTPException(status_code=403, detail="Permission denied")
    from backend.models import User
    today, bookings = _departure_bookings(db)

    fallback_percentage = _gas_percentage(db)
    finalizer_ids = {b.kitchen_finalized_by for b in bookings if b.kitchen_finalized_by} | \
        {b.booking_finalized_by for b in bookings if b.booking_finalized_by}
    names_by_id = {u.id: u.full_name for u in db.query(User).filter(User.id.in_(finalizer_ids)).all()} if finalizer_ids else {}

    out = []
    for b in bookings:
        meal_multiplier = meal_multiplier_for_booking(db, b)
        total, _, attendance_rows, _ = compute_unbilled_mess_total(db, booking_id=b.id, meal_multiplier=meal_multiplier)
        gas_total = compute_unbilled_gas_total(db, attendance_rows, meal_multiplier=meal_multiplier, fallback_percentage=fallback_percentage)
        out.append({
            "booking_id": b.id, "guest_name": b.guest_name, "room_number": b.room.room_number if b.room else None,
            "overdue": b.check_out < today, "days_overdue": (today - b.check_out).days,
            "unbilled_mess_total": total, "unbilled_gas_total": gas_total,
            "kitchen_finalized_at": b.kitchen_finalized_at, "kitchen_finalized_by_name": names_by_id.get(b.kitchen_finalized_by),
            "booking_finalized_at": b.booking_finalized_at, "booking_finalized_by_name": names_by_id.get(b.booking_finalized_by),
        })
    return out


@router.post("/departures/{booking_id}/finalize")
async def finalize_kitchen_departure(booking_id: int, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    if not check_permission(current_user, "kitchen", "edit"):
        raise HTTPException(status_code=403, detail="Permission denied")
    booking = db.query(Booking).filter(Booking.id == booking_id).first()
    if not booking:
        raise HTTPException(status_code=404, detail="Booking not found")
    if booking.status.value != "checked_in":
        raise HTTPException(status_code=400, detail="Only a checked-in guest can be finalized for checkout")

    before = serialize_model(booking)
    booking.kitchen_finalized_at = datetime.utcnow()
    booking.kitchen_finalized_by = current_user.id
    db.commit()
    db.refresh(booking)

    log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "bookings", booking.id,
              before_state=before, after_state=serialize_model(booking), ip_address=request.client.host)
    create_alert(
        db, f"Mess charges finalized: {booking.guest_name}",
        f"{current_user.full_name} confirmed {booking.guest_name}'s (Room {booking.room.room_number if booking.room else '-'}) "
        f"mess/gas charges are final - ready to check out.",
        AlertSeverity.LOW, "kitchen", "booking", booking.id,
    )
    return {"kitchen_finalized_at": booking.kitchen_finalized_at, "kitchen_finalized_by_name": current_user.full_name}



# ======================================================================
# Order desk - take a customer's order fast, see what's pending / done,
# know who is checking out, and send the food bill to the Clerk.
# ======================================================================

def _special_order_item(db: Session) -> MenuItem:
    """The hidden, inactive menu row every off-menu special order points at
    (keeps kitchen_orders.menu_item_id NOT NULL); created on first use."""
    item = db.query(MenuItem).filter(MenuItem.name == SPECIAL_ORDER_ITEM_NAME).first()
    if not item:
        item = MenuItem(name=SPECIAL_ORDER_ITEM_NAME, meal_type=MealType.LUNCH, price=0, is_active=False, is_cooked=True)
        db.add(item)
        db.flush()
    return item


def _desk_order_out(db: Session, o: KitchenOrder) -> dict:
    if o.is_ala_carte:
        _recompute_ala_carte_status(db, o)
    unit = order_unit_price(o)
    return {
        "id": o.id, "name": o.dish_name, "is_special": bool(o.custom_name), "quantity": o.quantity_ordered,
        "unit_price": unit, "amount": round(unit * o.quantity_ordered, 2), "is_cooked": order_is_cooked(o),
        "status": o.status, "notes": o.notes, "created_at": o.created_at, "due_at": o.due_at,
        "cooking_started_at": o.cooking_started_at, "billed": o.invoiced_at is not None,
    }


def _customer_filter(kind: str, cid: int):
    if kind == "room":
        return KitchenOrder.booking_id == cid
    if kind == "walk_in":
        return KitchenOrder.guest_id == cid
    if kind == "member":
        return KitchenOrder.member_id == cid
    raise HTTPException(status_code=400, detail="Unknown customer type")


def _latest_handoff(db: Session, kind: str, cid: int, month: int | None = None, year: int | None = None):
    q = db.query(KitchenBillHandoff)
    if kind == "room":
        q = q.filter(KitchenBillHandoff.booking_id == cid)
    elif kind == "walk_in":
        q = q.filter(KitchenBillHandoff.guest_id == cid)
    else:
        q = q.filter(KitchenBillHandoff.member_id == cid)
        if month and year:
            q = q.filter(KitchenBillHandoff.month == month, KitchenBillHandoff.year == year)
    return q.order_by(KitchenBillHandoff.sent_at.desc()).first()


def _food_charges(db: Session, kind: str, cid: int) -> dict:
    """What the kitchen has put on this customer's tab and not yet been
    billed: food, gas (cooked food only) and misc - the same figures the
    Clerk's bill will compute. Members: this month's special orders only
    (their routine messing is priced at month end from attendance)."""
    gas_pct = _gas_percentage(db)
    if kind == "room":
        booking = db.query(Booking).filter(Booking.id == cid).first()
        mult = meal_multiplier_for_booking(db, booking)
        food, unpriced, att, ala = compute_unbilled_mess_total(db, booking_id=cid, meal_multiplier=mult)
        gas = compute_unbilled_gas_total(db, att, meal_multiplier=mult, fallback_percentage=gas_pct, ala_carte_orders=ala)
    elif kind == "walk_in":
        from backend.services.mess_charge_calc import walkin_meal_multiplier
        mult = walkin_meal_multiplier(db)
        food, unpriced, att, ala = compute_unbilled_mess_total(db, guest_id=cid, meal_multiplier=mult)
        gas = compute_unbilled_gas_total(db, att, meal_multiplier=mult, fallback_percentage=gas_pct, ala_carte_orders=ala)
    else:
        food, unpriced, att, ala = compute_unbilled_mess_total(db, member_id=cid)
        gas = compute_unbilled_gas_total(db, [], fallback_percentage=gas_pct, ala_carte_orders=ala)
    food = round(food, 2)
    misc = misc_charge(db, food)
    return {"food": food, "gas": round(gas, 2), "misc": misc, "total": round(food + gas + misc, 2),
            "unpriced": unpriced, "meals_count": len(att), "special_count": len(ala),
            "gas_percentage": gas_pct, "misc_percentage": misc_percentage(db)}


def _open_counts(db: Session) -> dict:
    """{(kind, id): (pending, done_today)} for every customer with special
    orders - one query instead of one per customer row."""
    today_start = datetime.combine(date.today(), datetime.min.time())
    rows = db.query(KitchenOrder).filter(
        KitchenOrder.is_ala_carte == True,
        or_(KitchenOrder.status.in_(["pending", "cooking", "late", "prepared"]),
            (KitchenOrder.status == "served") & (KitchenOrder.created_at >= today_start)),
    ).all()
    out: dict = {}
    for o in rows:
        key = ("room", o.booking_id) if o.booking_id else ("walk_in", o.guest_id) if o.guest_id else ("member", o.member_id)
        p, d = out.get(key, (0, 0))
        if o.status == "served":
            d += 1
        else:
            p += 1
        out[key] = (p, d)
    return out


@router.get("/desk/customers")
async def desk_customers(db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """Everyone the kitchen can take an order for right now: checked-in room
    guests (departing ones flagged), walk-ins with an open food tab, and
    active members - each with pending / done-today counts and whether the
    kitchen has already sent their bill to the Clerk."""
    if not check_permission(current_user, "kitchen", "view"):
        raise HTTPException(status_code=403, detail="Permission denied")
    today = date.today()
    counts = _open_counts(db)
    out = []

    hra_member_by_booking = {}
    for b in db.query(Booking).filter(Booking.status == "checked_in").all():
        if b.nature_of_duty == "hra" and b.member_id:
            hra_member_by_booking[b.member_id] = b.room.room_number if b.room else None
            continue
        p, d = counts.get(("room", b.id), (0, 0))
        out.append({
            "kind": "room", "id": b.id, "name": b.guest_name, "rank": b.rank,
            "sub": f"Room {b.room.room_number}" if b.room else "Room guest",
            "checking_out": b.check_out <= today, "overdue": b.check_out < today,
            "pending": p, "done_today": d,
            "sent_at": b.kitchen_finalized_at,
        })

    checked_in_guest_ids = {b.guest_id for b in db.query(Booking).filter(Booking.status == "checked_in", Booking.guest_id.isnot(None)).all()}
    walkin_ids = {gid for (gid,) in db.query(KitchenOrder.guest_id).filter(
        KitchenOrder.guest_id.isnot(None), KitchenOrder.invoiced_at.is_(None), KitchenOrder.status != "cancelled").all()}
    walkin_ids |= {gid for (gid,) in db.query(MealAttendance.guest_id).filter(
        MealAttendance.guest_id.isnot(None), MealAttendance.invoiced_at.is_(None)).all()}
    # walk-ins registered at the desk today, even before their first order
    walkin_ids |= {g.id for g in db.query(Guest).filter(Guest.created_at >= datetime.combine(today, datetime.min.time())).all()
                   if not db.query(Booking).filter(Booking.guest_id == g.id).first()}
    walkin_ids -= checked_in_guest_ids
    for g in db.query(Guest).filter(Guest.id.in_(walkin_ids or [0])).all():
        p, d = counts.get(("walk_in", g.id), (0, 0))
        h = _latest_handoff(db, "walk_in", g.id)
        out.append({"kind": "walk_in", "id": g.id, "name": g.full_name, "rank": None, "sub": g.phone or "Walk-in",
                    "checking_out": False, "overdue": False, "pending": p, "done_today": d,
                    "sent_at": h.sent_at if h else None})

    for m in db.query(Member).filter(Member.status == MemberStatus.ACTIVE).all():
        p, d = counts.get(("member", m.id), (0, 0))
        h = _latest_handoff(db, "member", m.id, today.month, today.year)
        room = hra_member_by_booking.get(m.id)
        out.append({"kind": "member", "id": m.id, "name": m.full_name, "rank": m.rank,
                    "sub": f"{m.service_number}{f' · Room {room}' if room else ''}",
                    "checking_out": False, "overdue": False, "pending": p, "done_today": d,
                    "sent_at": h.sent_at if h else None})

    order = {"room": 0, "walk_in": 1, "member": 2}
    out.sort(key=lambda r: (not r["checking_out"], -r["pending"], order[r["kind"]], (r["name"] or "").lower()))
    return out


@router.get("/desk/{kind}/{cid}")
async def desk_customer(kind: str, cid: int, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """One customer's kitchen view: their orders (open first, then today's
    and anything not yet billed), running food/gas/misc, checkout status and
    whether their bill has gone to the Clerk."""
    if not check_permission(current_user, "kitchen", "view"):
        raise HTTPException(status_code=403, detail="Permission denied")
    today = date.today()
    info = {"kind": kind, "id": cid}
    if kind == "room":
        b = db.query(Booking).filter(Booking.id == cid).first()
        if not b:
            raise HTTPException(status_code=404, detail="Booking not found")
        info.update(name=b.guest_name, rank=b.rank, sub=f"Room {b.room.room_number}" if b.room else "Room guest",
                    check_out=b.check_out, checking_out=b.check_out <= today and b.status.value == "checked_in",
                    checked_out=b.status.value == "checked_out",
                    booking_finalized=bool(b.booking_finalized_at))
    elif kind == "walk_in":
        g = db.query(Guest).filter(Guest.id == cid).first()
        if not g:
            raise HTTPException(status_code=404, detail="Guest not found")
        info.update(name=g.full_name, rank=None, sub=g.phone or "Walk-in", checking_out=False)
    elif kind == "member":
        m = db.query(Member).filter(Member.id == cid).first()
        if not m:
            raise HTTPException(status_code=404, detail="Member not found")
        info.update(name=m.full_name, rank=m.rank, sub=m.service_number, checking_out=False)
    else:
        raise HTTPException(status_code=400, detail="Unknown customer type")

    recent = datetime.combine(today - timedelta(days=2), datetime.min.time())
    orders = db.query(KitchenOrder).filter(
        KitchenOrder.is_ala_carte == True, _customer_filter(kind, cid),
        or_(KitchenOrder.invoiced_at.is_(None), KitchenOrder.created_at >= recent),
    ).order_by(KitchenOrder.created_at.desc()).limit(100).all()
    h = _latest_handoff(db, kind, cid, today.month, today.year) if kind == "member" else _latest_handoff(db, kind, cid)
    if kind == "room":
        b = db.query(Booking).filter(Booking.id == cid).first()
        sent_at = b.kitchen_finalized_at
    else:
        sent_at = h.sent_at if h else None
    return {"customer": info, "orders": [_desk_order_out(db, o) for o in orders],
            "charges": _food_charges(db, kind, cid), "sent_at": sent_at,
            "sent_by": None if not h else h.sent_by}


@router.post("/walk-ins")
async def create_walk_in(data: WalkInCreate, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """Register a walk-in diner straight from the order desk (no room). Re-
    uses an existing Guest with the same phone number."""
    if not check_permission(current_user, "kitchen", "create"):
        raise HTTPException(status_code=403, detail="Permission denied")
    phone = (data.phone or "").strip() or None
    g = db.query(Guest).filter(Guest.phone == phone).first() if phone else None
    if not g:
        g = Guest(full_name=data.full_name.strip(), phone=phone)
        db.add(g)
        db.commit()
        db.refresh(g)
        log_audit(db, current_user.id, current_user.full_name, AuditAction.CREATE, "guests", g.id, after_state=serialize_model(g), ip_address=request.client.host)
    return {"kind": "walk_in", "id": g.id, "name": g.full_name, "sub": g.phone or "Walk-in"}


@router.post("/desk/{kind}/{cid}/send-to-clerk")
async def send_to_clerk(kind: str, cid: int, data: KitchenHandoffCreate, request: Request,
                        db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """The kitchen's "this customer's food bill is final" - for a room
    guest it's the same sign-off as the departures Finalize (stamps the
    booking, which the Clerk's checkout screen shows); for a walk-in or a
    member (one billing month) it's recorded as a handoff. Every send alerts
    the Clerk. Orders still open block it - finish or cancel them first."""
    if not check_permission(current_user, "kitchen", "edit"):
        raise HTTPException(status_code=403, detail="Permission denied")
    open_orders = db.query(KitchenOrder).filter(
        KitchenOrder.is_ala_carte == True, _customer_filter(kind, cid),
        KitchenOrder.status.in_(["pending", "cooking", "late", "prepared"]),
    ).count()
    if open_orders:
        raise HTTPException(status_code=400, detail=f"{open_orders} order(s) still open - mark them served or cancel them before sending the bill")

    charges = _food_charges(db, kind, cid)
    today = date.today()
    handoff = KitchenBillHandoff(food_total=charges["food"], gas_total=charges["gas"], misc_total=charges["misc"],
                                 note=(data.note or "").strip() or None, sent_by=current_user.id)
    if kind == "room":
        b = db.query(Booking).filter(Booking.id == cid).first()
        if not b or b.status.value != "checked_in":
            raise HTTPException(status_code=400, detail="Only a checked-in guest's bill can be sent")
        b.kitchen_finalized_at = datetime.utcnow()
        b.kitchen_finalized_by = current_user.id
        handoff.booking_id = cid
        who = f"{b.guest_name} (Room {b.room.room_number if b.room else '-'})"
    elif kind == "walk_in":
        g = db.query(Guest).filter(Guest.id == cid).first()
        if not g:
            raise HTTPException(status_code=404, detail="Guest not found")
        handoff.guest_id = cid
        who = f"{g.full_name} (walk-in)"
    elif kind == "member":
        m = db.query(Member).filter(Member.id == cid).first()
        if not m:
            raise HTTPException(status_code=404, detail="Member not found")
        handoff.member_id, handoff.month, handoff.year = cid, data.month or today.month, data.year or today.year
        who = f"{m.rank} {m.full_name} ({date(handoff.year, handoff.month, 1):%B %Y})"
    else:
        raise HTTPException(status_code=400, detail="Unknown customer type")
    db.add(handoff)
    db.commit()
    db.refresh(handoff)
    log_audit(db, current_user.id, current_user.full_name, AuditAction.CREATE, "kitchen_bill_handoffs", handoff.id,
              after_state=serialize_model(handoff), ip_address=request.client.host)
    create_alert(
        db, f"Kitchen bill ready: {who}",
        f"{current_user.full_name} sent {who}'s food bill to the Clerk - food Rs {charges['food']:,.0f}, "
        f"gas Rs {charges['gas']:,.0f}, misc Rs {charges['misc']:,.0f}." + (f" Note: {handoff.note}" if handoff.note else ""),
        AlertSeverity.LOW, "kitchen", {"room": "booking", "walk_in": "guest", "member": "member"}[kind], cid,
    )
    return {"sent_at": handoff.sent_at, "charges": charges}


@router.put("/menu/{item_id}/cooked")
async def set_menu_item_cooked(item_id: int, data: MenuCookedUpdate, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """Whether a dish is cooked (gas is charged on cooked food only). Not a
    price change, so it doesn't go through the Manager's menu approval."""
    if not check_permission(current_user, "kitchen", "edit"):
        raise HTTPException(status_code=403, detail="Permission denied")
    item = db.query(MenuItem).filter(MenuItem.id == item_id).first()
    if not item:
        raise HTTPException(status_code=404, detail="Menu item not found")
    before = serialize_model(item)
    item.is_cooked = data.is_cooked
    db.commit()
    log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "menu_items", item.id, before_state=before, after_state=serialize_model(item), ip_address=request.client.host)
    return {"id": item.id, "is_cooked": item.is_cooked}


@router.get("/misc-rate")
async def get_misc_rate(db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    return {"percentage": misc_percentage(db), "gas_percentage": _gas_percentage(db)}


@router.put("/misc-rate")
async def set_misc_rate(data: MiscRateUpdate, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    if not check_permission(current_user, "mess_rates", "edit"):
        raise HTTPException(status_code=403, detail="Permission denied")
    row = db.query(SystemSetting).filter(SystemSetting.key == "mess_misc_charge_percentage").first()
    old = row.value if row else None
    if not row:
        row = SystemSetting(key="mess_misc_charge_percentage", description="Miscellaneous charge, % of all food")
        db.add(row)
    row.value = str(data.percentage)
    row.updated_by = current_user.id
    db.commit()
    log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "system_settings", row.id,
              before_state={"mess_misc_charge_percentage": old}, after_state={"mess_misc_charge_percentage": row.value}, ip_address=request.client.host)
    return {"percentage": data.percentage}

"""Customer accounts: one place for the Clerk to see what every customer
(guest identity or member) has been billed, paid and still owes, to take a
payment split across modes and bills, to hold advance credit, and to edit a
bill as a spreadsheet before it's printed.

Money flow this models (how the mess actually works):
  bill generated -> Clerk reviews/edits it on the Bill Sheet -> Make Bill
  locks it -> printed and handed over -> the customer decides how to pay ->
  Clerk records the settlement (any mix of cash / online / bank, any amount:
  part-payment leaves the rest outstanding, overpayment becomes advance
  credit) -> one receipt is printed for that settlement.

Cross-cutting on purpose: it reads and writes both billing pipelines
(Invoice for guests, MessBill for members) - see docs/MODULES.md."""
import json
from datetime import datetime, date
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import or_
from sqlalchemy.orm import Session, joinedload
from backend.database import get_db
from backend.auth import get_current_user, check_permission
from backend.audit import log_audit, serialize_model, AuditAction
from backend.alerts import create_alert
from backend.models import (
    Invoice, InvoiceItem, InvoicePayment, InvoiceStatus, Booking, Guest, Member,
    MessBill, MessBillCharge, MessBillPayment, MessBillStatus, AlertSeverity,
    PaymentReceipt, CustomerCredit, BillTemplate,
)
from backend.schemas import SettlementCreate, SheetSave, BillTemplateSave
from backend.services.ledger import ag_branch_fee, PAYMENT_METHOD_CREDIT
from backend.services.master_bill import (
    MASTER_BILL_LINE_ITEMS, MESS_SIDE_HEADS, DEFAULT_TEMPLATE_ROWS, paper_head_for_description,
)
from backend.services.mess_billing_calc import get_setting_str
from backend.routers.billing import _apply_invoice_payment_status, _guest_display_name, _invoice_qr_svg
from backend.routers.mess_billing import recompute_mess_bill_total

router = APIRouter()

# Who a template can be the default for. Derived per bill by
# _invoice_customer_type / _member_customer_type below.
CUSTOMER_TYPES = [
    {"value": "any", "label": "Any customer"},
    {"value": "walk_in_guest", "label": "Walk-in room guest"},
    {"value": "online_guest", "label": "Online-booked room guest"},
    {"value": "mess_only_guest", "label": "Mess-only walk-in"},
    {"value": "event", "label": "Event / hall booking"},
    {"value": "member_officers", "label": "Member - Officer"},
    {"value": "member_jcos", "label": "Member - JCO"},
    {"value": "member_ors", "label": "Member - OR"},
]
_CUSTOMER_TYPE_LABELS = {c["value"]: c["label"] for c in CUSTOMER_TYPES} | {"guest_no_bill": "Guest - no bills yet"}


def _can_view(user) -> bool:
    """Read-only access to customer accounts. accounts_overview:view is the
    Manager's oversight grant - it must only ever gate GET endpoints; every
    write here checks billing/clerk_desk/mess_billing directly."""
    return (check_permission(user, "billing", "view") or check_permission(user, "clerk_desk", "view")
            or check_permission(user, "accounts_overview", "view"))


def _require(ok: bool):
    if not ok:
        raise HTTPException(status_code=403, detail="Permission denied")


# ---------------------------------------------------------------- owners --

def _invoice_owner(inv: Invoice) -> Optional[tuple[str, int]]:
    """('guest', id) when the bill is tied to a persistent Guest identity;
    ('booking', id) for an older stay whose booking never got one - it still
    shows in the customer list, it just can't hold advance credit."""
    gid = (inv.booking.guest_id if inv.booking else None) or inv.guest_id
    if gid:
        return ("guest", gid)
    if inv.booking_id:
        return ("booking", inv.booking_id)
    return None


def _invoice_customer_type(inv: Invoice) -> str:
    if inv.event_id:
        return "event"
    if inv.booking:
        return "online_guest" if inv.booking.source == "online" else "walk_in_guest"
    return "mess_only_guest"


def _member_customer_type(member: Optional[Member]) -> str:
    cat = getattr(getattr(member, "mess_category", None), "value", None)
    return f"member_{cat}" if cat else "any"


def _owner_invoices(db: Session, kind: str, oid: int) -> list[Invoice]:
    q = db.query(Invoice).outerjoin(Booking, Invoice.booking_id == Booking.id).filter(Invoice.status != InvoiceStatus.VOID)
    if kind == "guest":
        q = q.filter(or_(Invoice.guest_id == oid, Booking.guest_id == oid))
    elif kind == "booking":
        q = q.filter(Invoice.booking_id == oid)
    else:
        return []
    return q.order_by(Invoice.issue_date, Invoice.id).all()


def _owner_mess_bills(db: Session, kind: str, oid: int) -> list[MessBill]:
    if kind != "member":
        return []
    return db.query(MessBill).filter(MessBill.member_id == oid).order_by(MessBill.year, MessBill.month).all()


def _credit_balance(db: Session, kind: str, oid: int) -> float:
    if kind not in ("guest", "member"):
        return 0.0
    col = CustomerCredit.guest_id if kind == "guest" else CustomerCredit.member_id
    rows = db.query(CustomerCredit.amount).filter(col == oid).all()
    return round(sum(float(r[0]) for r in rows), 2)


def _credit_owner_kwargs(kind: str, oid: int) -> dict:
    return {"guest_id": oid} if kind == "guest" else {"member_id": oid}


def _owner_identity(db: Session, kind: str, oid: int) -> dict:
    if kind == "guest":
        g = db.query(Guest).filter(Guest.id == oid).first()
        if not g:
            raise HTTPException(status_code=404, detail="Customer not found")
        last_booking = db.query(Booking).filter(Booking.guest_id == oid).order_by(Booking.id.desc()).first()
        return {"kind": kind, "id": oid, "name": g.full_name, "rank": last_booking.rank if last_booking else None,
                "identifier": g.id_number or g.phone, "phone": g.phone, "address": g.unit_address,
                "service_no": last_booking.pa_number if last_booking else None}
    if kind == "member":
        m = db.query(Member).filter(Member.id == oid).first()
        if not m:
            raise HTTPException(status_code=404, detail="Member not found")
        return {"kind": kind, "id": oid, "name": m.full_name, "rank": m.rank, "identifier": m.service_number,
                "phone": m.phone, "address": m.unit, "service_no": m.service_number}
    if kind == "booking":
        b = db.query(Booking).filter(Booking.id == oid).first()
        if not b:
            raise HTTPException(status_code=404, detail="Booking not found")
        return {"kind": kind, "id": oid, "name": b.guest_name, "rank": b.rank, "identifier": b.guest_id_number or b.guest_phone,
                "phone": b.guest_phone, "address": b.unit_address, "service_no": b.pa_number}
    raise HTTPException(status_code=400, detail="Unknown customer kind")


def _invoice_bill_out(inv: Invoice) -> dict:
    total, paid = float(inv.total_amount or 0), float(inv.amount_paid or 0)
    labels = {"room": "Room bill", "mess": "Mess bill", "combined": "Bill", "event": "Event bill"}
    return {
        "type": "invoice", "id": inv.id, "number": inv.invoice_number, "serial": inv.bill_serial_number,
        "label": labels.get(inv.bill_type or "combined", "Bill"), "bill_type": inv.bill_type or "combined",
        "date": inv.issue_date, "total": round(total, 2), "paid": round(paid, 2), "balance": round(max(total - paid, 0), 2),
        "status": inv.status.value, "made": inv.bill_made_at is not None, "booking_id": inv.booking_id,
        "room": inv.booking.room.room_number if inv.booking and inv.booking.room else None,
        "customer_type": _invoice_customer_type(inv),
        "lines": [{"label": it.head or paper_head_for_description(it.description),
                   "note": it.description if it.description != (it.head or paper_head_for_description(it.description)) else None,
                   "amount": round(float(it.total_price or 0), 2)} for it in inv.items if float(it.total_price or 0)],
        "discount": round(float(inv.discount or 0), 2),
    }


def _mess_bill_lines(bill: MessBill) -> list[dict]:
    """What a member's monthly bill is made of - dining, kitchen extras,
    room/HRA, gas and every ad-hoc mess charge - so a member's statement is
    as itemised as a guest's."""
    lines = [
        {"label": "Messing attendance", "note": f"{bill.man_days} days @ Rs {float(bill.per_head_rate or 0):,.0f}/day", "amount": float(bill.base_menu_amount or 0)},
        {"label": "Extra Messing (guest meals)", "note": None, "amount": float(bill.extra_meals_amount or 0)},
        {"label": "Extra Messing (special orders)", "note": None, "amount": float(bill.ala_carte_amount or 0)},
        {"label": "Sui Gas Charges on Messing", "note": "on cooked food", "amount": float(bill.gas_amount or 0)},
        {"label": "Miscellaneous Charges", "note": "on all food", "amount": float(bill.misc_amount or 0)},
        {"label": "Guest Room / HRA Charges", "note": None, "amount": float(bill.stay_amount or 0)},
    ]
    lines += [{"label": c.head, "note": c.reason, "amount": float(c.amount)} for c in bill.charges]
    return [dict(ln, amount=round(ln["amount"], 2)) for ln in lines if ln["amount"]]


def _mess_bill_out(bill: MessBill) -> dict:
    total, paid = float(bill.total_amount or 0), float(bill.amount_paid or 0)
    return {
        "type": "mess_bill", "id": bill.id, "number": f"MB-{bill.year}{bill.month:02d}-{bill.id:05d}", "serial": bill.bill_serial_number,
        "label": f"Mess bill {date(bill.year, bill.month, 1).strftime('%b %Y')}", "bill_type": "member",
        "date": bill.generated_at.date() if bill.generated_at else None,
        "total": round(total, 2), "paid": round(paid, 2), "balance": round(max(total - paid, 0), 2),
        "status": bill.status.value, "made": bill.bill_made_at is not None, "booking_id": None, "room": None,
        "customer_type": _member_customer_type(bill.member),
        "lines": _mess_bill_lines(bill),
        "discount": round(float(bill.discount_amount or 0), 2),
    }


# -------------------------------------------------------------- customers --

@router.get("/customer-types")
async def customer_types(current_user=Depends(get_current_user)):
    return CUSTOMER_TYPES


@router.get("/customers")
async def list_customers(
    search: str = "", status: str = Query("all", pattern="^(all|outstanding|credit|settled)$"),
    type: str = Query("all", pattern="^(all|guest|member)$"),
    page: int = Query(1, ge=1), page_size: int = Query(25, ge=1, le=100),
    date_from: Optional[date] = None, date_to: Optional[date] = None,
    db: Session = Depends(get_db), current_user=Depends(get_current_user),
):
    """Customer Billing History - every guest identity and member with their
    billed / paid / outstanding / advance-credit position, aggregated here
    server-side so the list's totals never depend on what page is loaded."""
    _require(_can_view(current_user))
    acc: dict[tuple, dict] = {}

    def row(kind, oid, **ident):
        key = (kind, oid)
        if key not in acc:
            acc[key] = {"kind": kind, "id": oid, "name": None, "rank": None, "identifier": None, "customer_type": None,
                        "bills_count": 0, "total_billed": 0.0, "total_paid": 0.0, "outstanding": 0.0, "credit": 0.0,
                        "last_activity": None, "search_blob": "", "dates": set()}
        r = acc[key]
        for k, v in ident.items():
            if v and not r.get(k):
                r[k] = v
        return r

    def touch(r, when):
        if when:
            r["dates"].add(when)
        if when and (r["last_activity"] is None or when > r["last_activity"]):
            r["last_activity"] = when

    if type in ("all", "guest"):
        invoices = db.query(Invoice).options(joinedload(Invoice.booking).joinedload(Booking.room), joinedload(Invoice.guest)).filter(
            Invoice.status != InvoiceStatus.VOID).all()
        guest_cache: dict[int, Guest] = {}
        for inv in invoices:
            owner = _invoice_owner(inv)
            if not owner:
                continue
            b = inv.booking
            g = None
            if owner[0] == "guest":
                g = guest_cache.get(owner[1]) or db.query(Guest).filter(Guest.id == owner[1]).first()
                guest_cache[owner[1]] = g
            r = row(owner[0], owner[1], name=(g.full_name if g else (b.guest_name if b else None)),
                    rank=b.rank if b else None, identifier=(g.id_number or g.phone) if g else (b.guest_id_number if b else None))
            r["customer_type"] = _invoice_customer_type(inv)
            total, paid = float(inv.total_amount or 0), float(inv.amount_paid or 0)
            r["bills_count"] += 1
            r["total_billed"] += total
            r["total_paid"] += paid
            r["outstanding"] += max(total - paid, 0)
            touch(r, inv.issue_date)
            r["search_blob"] += f" {inv.invoice_number} {inv.bill_serial_number or ''} {(b.pa_number or '') if b else ''} {b.room.room_number if b and b.room else ''}"

    if type in ("all", "guest"):
        # Every guest identity, not only those with a bill - this list is also
        # the customer directory (it replaced the separate Guests page), so a
        # guest who is checked in but not yet billed must still be findable.
        for g in db.query(Guest).all():
            r = row("guest", g.id, name=g.full_name, identifier=g.id_number or g.phone)
            if r["customer_type"] is None:
                r["customer_type"] = "guest_no_bill"
                touch(r, g.created_at.date() if g.created_at else None)
            r["search_blob"] += f" {g.phone or ''} {g.id_number or ''}"

    if type in ("all", "member"):
        for m in db.query(Member).all():
            r = row("member", m.id, name=m.full_name, rank=m.rank, identifier=m.service_number)
            r["customer_type"] = _member_customer_type(m)
        for bill in db.query(MessBill).all():
            r = acc.get(("member", bill.member_id))
            if not r:
                continue
            total, paid = float(bill.total_amount or 0), float(bill.amount_paid or 0)
            r["bills_count"] += 1
            r["total_billed"] += total
            r["total_paid"] += paid
            r["outstanding"] += max(total - paid, 0)
            touch(r, bill.generated_at.date() if bill.generated_at else None)
            r["search_blob"] += f" {bill.bill_serial_number or ''}"

    for c in db.query(CustomerCredit).all():
        if c.guest_id and type in ("all", "guest"):
            r = acc.get(("guest", c.guest_id))
            if not r:
                g = db.query(Guest).filter(Guest.id == c.guest_id).first()
                r = row("guest", c.guest_id, name=g.full_name if g else None, identifier=(g.id_number or g.phone) if g else None)
            r["credit"] += float(c.amount)
            touch(r, c.created_at.date() if c.created_at else None)
        elif c.member_id and type in ("all", "member"):
            r = acc.get(("member", c.member_id))
            if r:
                r["credit"] += float(c.amount)
                touch(r, c.created_at.date() if c.created_at else None)

    # Payments are activity too - "who paid in November" is a time-frame search.
    if date_from or date_to:
        for rc in db.query(PaymentReceipt).all():
            key = ("guest", rc.guest_id) if rc.guest_id else (("member", rc.member_id) if rc.member_id else None)
            if key and key in acc and rc.created_at:
                acc[key]["dates"].add(rc.created_at.date())

    items = list(acc.values())
    if date_from or date_to:
        # Time frame: customers with a bill, payment or advance in the period
        # (a guest with no bills: when they were first recorded). The figures
        # stay whole-account, so the outstanding shown is what they owe now.
        lo, hi = date_from or date.min, date_to or date.max
        items = [r for r in items if any(lo <= d <= hi for d in r["dates"])]
    for r in items:
        for k in ("total_billed", "total_paid", "outstanding", "credit"):
            r[k] = round(r[k], 2)
        r["status"] = "outstanding" if r["outstanding"] > 0.01 else ("credit" if r["credit"] > 0.01 else "settled")
        r["customer_type_label"] = _CUSTOMER_TYPE_LABELS.get(r["customer_type"] or "", "")
    if search:
        q = search.lower().strip()
        items = [r for r in items if q in f"{r['name'] or ''} {r['rank'] or ''} {r['identifier'] or ''} {r['search_blob']}".lower()]
    if status != "all":
        items = [r for r in items if r["status"] == status]
    items.sort(key=lambda r: (-r["outstanding"], -(r["last_activity"].toordinal() if r["last_activity"] else 0), r["name"] or ""))
    summary = {
        "customers": len(items),
        "outstanding": round(sum(r["outstanding"] for r in items), 2),
        "credit": round(sum(r["credit"] for r in items), 2),
        "with_outstanding": sum(1 for r in items if r["status"] == "outstanding"),
    }
    page_items = items[(page - 1) * page_size: page * page_size]
    for r in page_items:
        r.pop("search_blob", None)
        r.pop("dates", None)
    return {"items": page_items, "total": len(items), "summary": summary}


@router.get("/customers/{kind}/{oid}")
async def customer_statement(kind: str, oid: int, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """One customer's full account: every bill (both pipelines), every
    receipt, every advance-credit movement, and the running position."""
    _require(_can_view(current_user))
    identity = _owner_identity(db, kind, oid)
    bills = [_invoice_bill_out(inv) for inv in _owner_invoices(db, kind, oid)] + [_mess_bill_out(b) for b in _owner_mess_bills(db, kind, oid)]
    bills.sort(key=lambda b: (b["date"] or date.min, b["id"]))

    receipts_q = db.query(PaymentReceipt)
    if kind == "guest":
        receipts_q = receipts_q.filter(PaymentReceipt.guest_id == oid)
    elif kind == "member":
        receipts_q = receipts_q.filter(PaymentReceipt.member_id == oid)
    else:
        inv_ids = [b["id"] for b in bills if b["type"] == "invoice"]
        rids = [r[0] for r in db.query(InvoicePayment.receipt_id).filter(InvoicePayment.invoice_id.in_(inv_ids or [0]), InvoicePayment.receipt_id.isnot(None)).distinct().all()]
        receipts_q = receipts_q.filter(PaymentReceipt.id.in_(rids or [0]))
    receipts = [{"id": r.id, "receipt_number": r.receipt_number, "date": r.created_at, "cash_received": float(r.cash_received),
                 "credit_used": float(r.credit_used), "applied_to_bills": float(r.applied_to_bills),
                 "added_to_credit": float(r.added_to_credit), "notes": r.notes}
                for r in receipts_q.order_by(PaymentReceipt.created_at.desc()).all()]

    # Payments recorded the old way (no receipt group) still need to show.
    loose = []
    for b in bills:
        if b["type"] == "invoice":
            rows = db.query(InvoicePayment).filter(InvoicePayment.invoice_id == b["id"], InvoicePayment.receipt_id.is_(None)).all()
        else:
            rows = db.query(MessBillPayment).filter(MessBillPayment.mess_bill_id == b["id"], MessBillPayment.receipt_id.is_(None)).all()
        loose.extend({"id": p.id, "kind": b["type"], "bill_number": b["number"], "amount": float(p.amount), "method": p.method,
                      "voucher_number": p.voucher_number, "date": p.created_at} for p in rows)
    loose.sort(key=lambda p: p["date"] or datetime.min, reverse=True)

    credits = []
    if kind in ("guest", "member"):
        col = CustomerCredit.guest_id if kind == "guest" else CustomerCredit.member_id
        credits = [{"id": c.id, "entry_type": c.entry_type, "amount": float(c.amount), "method": c.method,
                    "voucher_number": c.voucher_number, "receipt_id": c.receipt_id, "notes": c.notes, "date": c.created_at}
                   for c in db.query(CustomerCredit).filter(col == oid).order_by(CustomerCredit.created_at.desc()).all()]

    totals = {
        "billed": round(sum(b["total"] for b in bills), 2),
        "paid": round(sum(b["paid"] for b in bills), 2),
        "outstanding": round(sum(b["balance"] for b in bills), 2),
        "credit": _credit_balance(db, kind, oid),
    }
    totals["net_position"] = round(totals["outstanding"] - totals["credit"], 2)
    return {"customer": identity, "can_hold_credit": kind in ("guest", "member"), "bills": bills,
            "receipts": receipts, "legacy_payments": loose, "credits": credits, "totals": totals}


# ------------------------------------------------------------- settlement --

def _resolve_bill(db: Session, ref, kind: str, oid: int):
    if ref.type == "invoice":
        inv = db.query(Invoice).filter(Invoice.id == ref.id).first()
        if not inv or inv.status == InvoiceStatus.VOID:
            raise HTTPException(status_code=404, detail=f"Bill {ref.id} not found")
        if _invoice_owner(inv) != (kind, oid):
            raise HTTPException(status_code=400, detail=f"Bill {inv.invoice_number} doesn't belong to this customer")
        return inv
    bill = db.query(MessBill).filter(MessBill.id == ref.id).first()
    if not bill or kind != "member" or bill.member_id != oid:
        raise HTTPException(status_code=400, detail="Mess bill doesn't belong to this customer")
    return bill


def _bill_balance(bill) -> float:
    return max(float(bill.total_amount or 0) - float(bill.amount_paid or 0), 0.0)


def _add_bill_payment(db: Session, bill, amount: float, method: str, voucher: Optional[str], receipt_id: int, user_id: int):
    if isinstance(bill, Invoice):
        db.add(InvoicePayment(invoice_id=bill.id, amount=amount, method=method, voucher_number=voucher,
                              ag_branch_fee=ag_branch_fee(db, method, amount), receipt_id=receipt_id, received_by=user_id))
        bill.amount_paid = float(bill.amount_paid or 0) + amount
        _apply_invoice_payment_status(bill)
    else:
        db.add(MessBillPayment(mess_bill_id=bill.id, amount=amount, method=method, voucher_number=voucher,
                               ag_branch_fee=ag_branch_fee(db, method, amount), receipt_id=receipt_id, received_by=user_id))
        bill.amount_paid = float(bill.amount_paid or 0) + amount
        if bill.status == MessBillStatus.DRAFT:
            bill.status = MessBillStatus.ISSUED
        bill.status = MessBillStatus.PAID if float(bill.amount_paid) >= float(bill.total_amount) - 0.01 else MessBillStatus.PARTIALLY_PAID


@router.post("/customers/{kind}/{oid}/settle")
async def settle(kind: str, oid: int, data: SettlementCreate, request: Request,
                 db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """Record what the customer actually paid after seeing the printed bill.
    Any mix of modes, any amount: bills are cleared in the order given,
    advance credit first if asked; a shortfall stays outstanding; anything
    over what the listed bills need becomes advance credit. Produces ONE
    receipt covering every mode and bill."""
    _require(check_permission(current_user, "clerk_desk", "create"))
    identity = _owner_identity(db, kind, oid)
    if not data.parts and data.use_credit <= 0:
        raise HTTPException(status_code=400, detail="Enter at least one payment amount")

    bills, seen = [], set()
    for ref in data.bills:
        if (ref.type, ref.id) in seen:
            continue
        seen.add((ref.type, ref.id))
        b = _resolve_bill(db, ref, kind, oid)
        if _bill_balance(b) > 0.005:
            bills.append(b)
    total_due = round(sum(_bill_balance(b) for b in bills), 2)

    available_credit = _credit_balance(db, kind, oid)
    if data.use_credit > available_credit + 0.01:
        raise HTTPException(status_code=400, detail=f"Only Rs {available_credit:,.2f} advance credit is available")
    credit_pool = min(data.use_credit, total_due)
    money = round(sum(p.amount for p in data.parts), 2)
    leftover = round(money + credit_pool - total_due, 2)
    if leftover > 0.005 and kind not in ("guest", "member"):
        raise HTTPException(status_code=400, detail="This guest has no saved identity (CNIC/phone), so an overpayment can't be kept as advance credit - reduce the amount to the bill balance.")

    receipt = PaymentReceipt(receipt_number=f"TMP-{datetime.utcnow().timestamp()}", customer_name=f"{identity['rank'] + ' ' if identity.get('rank') and not (identity['name'] or '').lower().startswith(identity['rank'].lower()) else ''}{identity['name'] or '-'}",
                             notes=(data.notes or "").strip() or None, received_by=current_user.id,
                             **({"guest_id": oid} if kind == "guest" else {"member_id": oid} if kind == "member" else {}))
    db.add(receipt)
    db.flush()
    receipt.receipt_number = f"RCT-{datetime.utcnow().strftime('%Y%m')}-{receipt.id:05d}"

    parts = [{"method": p.method, "voucher": (p.voucher_number or "").strip() or None, "left": round(p.amount, 2)} for p in data.parts]
    applied_total = 0.0
    for bill in bills:
        due = round(_bill_balance(bill), 2)
        if credit_pool > 0.005 and due > 0.005:
            amt = round(min(credit_pool, due), 2)
            _add_bill_payment(db, bill, amt, PAYMENT_METHOD_CREDIT, None, receipt.id, current_user.id)
            db.add(CustomerCredit(entry_type="applied", amount=-amt, receipt_id=receipt.id, created_by=current_user.id,
                                  invoice_id=bill.id if isinstance(bill, Invoice) else None,
                                  mess_bill_id=bill.id if isinstance(bill, MessBill) else None,
                                  notes="Advance credit used", **_credit_owner_kwargs(kind, oid)))
            credit_pool = round(credit_pool - amt, 2)
            due = round(due - amt, 2)
            applied_total += amt
        for part in parts:
            if due <= 0.005:
                break
            if part["left"] <= 0.005:
                continue
            amt = round(min(part["left"], due), 2)
            _add_bill_payment(db, bill, amt, part["method"], part["voucher"], receipt.id, current_user.id)
            part["left"] = round(part["left"] - amt, 2)
            due = round(due - amt, 2)
            applied_total += amt

    added_to_credit = 0.0
    for part in parts:
        if part["left"] > 0.005:
            db.add(CustomerCredit(entry_type="deposit", amount=part["left"], method=part["method"], voucher_number=part["voucher"],
                                  ag_branch_fee=ag_branch_fee(db, part["method"], part["left"]), receipt_id=receipt.id,
                                  created_by=current_user.id, notes="Advance / excess payment", **_credit_owner_kwargs(kind, oid)))
            added_to_credit += part["left"]

    receipt.cash_received = money
    receipt.credit_used = round(min(data.use_credit, total_due), 2)
    receipt.applied_to_bills = round(applied_total, 2)
    receipt.added_to_credit = round(added_to_credit, 2)
    db.flush()
    for b in bills:
        db.refresh(b)
    receipt.outstanding_after = round(sum(_bill_balance(b) for b in [*_owner_invoices(db, kind, oid), *_owner_mess_bills(db, kind, oid)]), 2)
    receipt.credit_after = _credit_balance(db, kind, oid) if kind in ("guest", "member") else None
    db.commit()
    db.refresh(receipt)
    log_audit(db, current_user.id, current_user.full_name, AuditAction.CREATE, "payment_receipts", receipt.id,
              after_state=serialize_model(receipt),
              reason=f"Settlement: Rs {money:,.2f} received ({', '.join(f'{p.method} {p.amount:,.0f}' for p in data.parts) or 'credit only'})",
              ip_address=request.client.host)
    return {"receipt_id": receipt.id, "receipt_number": receipt.receipt_number, "applied_to_bills": float(receipt.applied_to_bills),
            "added_to_credit": float(receipt.added_to_credit), "credit_used": float(receipt.credit_used)}


@router.get("/receipts/{receipt_id}")
async def receipt_data(receipt_id: int, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """Print data for one settlement receipt - every mode and every bill it
    covered, plus where the customer's account stands afterwards."""
    _require(_can_view(current_user))
    r = db.query(PaymentReceipt).filter(PaymentReceipt.id == receipt_id).first()
    if not r:
        raise HTTPException(status_code=404, detail="Receipt not found")

    inv_pays = db.query(InvoicePayment).filter(InvoicePayment.receipt_id == r.id).all()
    mb_pays = db.query(MessBillPayment).filter(MessBillPayment.receipt_id == r.id).all()
    deposits = db.query(CustomerCredit).filter(CustomerCredit.receipt_id == r.id, CustomerCredit.entry_type == "deposit").all()

    modes: dict[tuple, float] = {}
    for p in [*inv_pays, *mb_pays, *deposits]:
        if p.method == PAYMENT_METHOD_CREDIT:
            continue
        key = (p.method or "Cash Deposit", p.voucher_number)
        modes[key] = modes.get(key, 0.0) + float(p.amount)
    allocations: dict[str, float] = {}
    for p in inv_pays:
        allocations[p.invoice.invoice_number] = allocations.get(p.invoice.invoice_number, 0.0) + float(p.amount)
    for p in mb_pays:
        b = p.mess_bill
        label = f"Mess bill {date(b.year, b.month, 1).strftime('%b %Y')}"
        allocations[label] = allocations.get(label, 0.0) + float(p.amount)

    mess = {"name": get_setting_str(db, "mess_name", "EME Officers Mess"),
            "address": get_setting_str(db, "mess_address", "204 Firdousi Road, Rawalpindi"),
            "phone": get_setting_str(db, "mess_phone", "Tele No. G.H.Q 31725")}
    total_in_hand = float(r.cash_received)
    return {
        "id": r.id, "receipt_number": r.receipt_number, "date": r.created_at, "received_from": r.customer_name,
        "cash_received": total_in_hand, "credit_used": float(r.credit_used), "applied_to_bills": float(r.applied_to_bills),
        "added_to_credit": float(r.added_to_credit), "notes": r.notes,
        "modes": [{"method": m, "voucher_number": v, "amount": round(a, 2)} for (m, v), a in modes.items()],
        "allocations": [{"bill": k, "amount": round(a, 2)} for k, a in allocations.items()],
        "outstanding_after": float(r.outstanding_after) if r.outstanding_after is not None else None,
        "credit_after": float(r.credit_after) if r.credit_after is not None else None,
        "mess": mess,
        "qr_svg": _invoice_qr_svg(f"{mess['name']}\nReceipt: {r.receipt_number}\nFrom: {r.customer_name}\nRs {total_in_hand:,.0f}\n{r.created_at:%d-%m-%Y}"),
    }


# ------------------------------------------------------------- templates --

_STANDARD_GUEST_ROWS = [
    "Guest Room Charges", "Extra Messing", "Sui Gas Charges on Messing / Extra Messing", "Hot Water / Heater / AC Charges",
    "Generator Charges", "Normal Electric Charges", "Sui Gas Bill", "Extra Mettress", "Dhobi", "Breakage",
]


def _ensure_templates(db: Session) -> None:
    """Seed the two starting templates the first time anyone looks: the full
    mess bill-book layout (default for everyone) and a short room-guest one."""
    if db.query(BillTemplate).count():
        return
    db.add(BillTemplate(name="EME Officers Mess bill (full bill book)", customer_type="any", is_default=True,
                        rows=json.dumps([{"label": h, "default_amount": 0} for h in DEFAULT_TEMPLATE_ROWS])))
    db.add(BillTemplate(name="Room guest bill (short)", customer_type="walk_in_guest", is_default=True,
                        rows=json.dumps([{"label": h, "default_amount": 0} for h in _STANDARD_GUEST_ROWS])))
    db.add(BillTemplate(name="Online guest bill (short)", customer_type="online_guest", is_default=True,
                        rows=json.dumps([{"label": h, "default_amount": 0} for h in _STANDARD_GUEST_ROWS])))
    db.commit()


def _template_out(t: BillTemplate) -> dict:
    try:
        rows = json.loads(t.rows or "[]")
    except ValueError:
        rows = []
    return {"id": t.id, "name": t.name, "customer_type": t.customer_type,
            "customer_type_label": _CUSTOMER_TYPE_LABELS.get(t.customer_type, t.customer_type),
            "rows": rows, "is_default": bool(t.is_default), "updated_at": t.updated_at}


def _pick_template(db: Session, customer_type: str) -> Optional[BillTemplate]:
    _ensure_templates(db)
    active = db.query(BillTemplate).filter(BillTemplate.is_active == True)  # noqa: E712
    return (active.filter(BillTemplate.customer_type == customer_type, BillTemplate.is_default == True).first()  # noqa: E712
            or active.filter(BillTemplate.customer_type == "any", BillTemplate.is_default == True).first()  # noqa: E712
            or active.order_by(BillTemplate.id).first())


@router.get("/templates")
async def list_templates(db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    _require(_can_view(current_user))
    _ensure_templates(db)
    return {"templates": [_template_out(t) for t in db.query(BillTemplate).filter(BillTemplate.is_active == True).order_by(BillTemplate.id).all()],  # noqa: E712
            "customer_types": CUSTOMER_TYPES, "standard_heads": MASTER_BILL_LINE_ITEMS[1:]}


def _save_template(db: Session, t: BillTemplate, data: BillTemplateSave, user_id: int):
    if data.customer_type not in _CUSTOMER_TYPE_LABELS:
        raise HTTPException(status_code=400, detail="Unknown customer type")
    seen, rows = set(), []
    for r in data.rows:
        label = r.label.strip()
        if label.lower() in seen or label == "Last Debit Balance":
            continue
        seen.add(label.lower())
        rows.append({"label": label, "default_amount": r.default_amount})
    if not rows:
        raise HTTPException(status_code=400, detail="A template needs at least one row")
    t.name, t.customer_type, t.rows, t.is_default = data.name.strip(), data.customer_type, json.dumps(rows), data.is_default
    if data.is_default:
        db.query(BillTemplate).filter(BillTemplate.customer_type == data.customer_type, BillTemplate.id != (t.id or 0)).update({"is_default": False})
    if not t.id:
        t.created_by = user_id
        db.add(t)


@router.post("/templates")
async def create_template(data: BillTemplateSave, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    _require(check_permission(current_user, "billing", "edit") or check_permission(current_user, "clerk_desk", "edit"))
    t = BillTemplate()
    _save_template(db, t, data, current_user.id)
    db.commit()
    db.refresh(t)
    log_audit(db, current_user.id, current_user.full_name, AuditAction.CREATE, "bill_templates", t.id, after_state=serialize_model(t), ip_address=request.client.host)
    return _template_out(t)


@router.put("/templates/{template_id}")
async def update_template(template_id: int, data: BillTemplateSave, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    _require(check_permission(current_user, "billing", "edit") or check_permission(current_user, "clerk_desk", "edit"))
    t = db.query(BillTemplate).filter(BillTemplate.id == template_id, BillTemplate.is_active == True).first()  # noqa: E712
    if not t:
        raise HTTPException(status_code=404, detail="Template not found")
    before = serialize_model(t)
    _save_template(db, t, data, current_user.id)
    db.commit()
    log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "bill_templates", t.id, before_state=before, after_state=serialize_model(t), ip_address=request.client.host)
    return _template_out(t)


@router.delete("/templates/{template_id}")
async def delete_template(template_id: int, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    _require(check_permission(current_user, "billing", "edit") or check_permission(current_user, "clerk_desk", "edit"))
    t = db.query(BillTemplate).filter(BillTemplate.id == template_id, BillTemplate.is_active == True).first()  # noqa: E712
    if not t:
        raise HTTPException(status_code=404, detail="Template not found")
    if db.query(BillTemplate).filter(BillTemplate.is_active == True).count() <= 1:  # noqa: E712
        raise HTTPException(status_code=400, detail="Keep at least one template")
    t.is_active = False
    t.is_default = False
    db.commit()
    log_audit(db, current_user.id, current_user.full_name, AuditAction.SOFT_DELETE, "bill_templates", t.id, ip_address=request.client.host)
    return {"message": "Template removed"}


# ------------------------------------------------------------ bill sheet --

def _load_invoices(db: Session, ids: list[int]) -> list[Invoice]:
    invs = db.query(Invoice).filter(Invoice.id.in_(ids), Invoice.status != InvoiceStatus.VOID).order_by(Invoice.id).all()
    if not invs:
        raise HTTPException(status_code=404, detail="Bill not found")
    owners = {_invoice_owner(i) for i in invs}
    if len(owners) > 1:
        raise HTTPException(status_code=400, detail="These bills belong to different customers")
    return invs


def _other_outstanding(db: Session, owner, exclude_invoice_ids=(), exclude_mess_bill_ids=()) -> float:
    if not owner:
        return 0.0
    kind, oid = owner
    total = sum(_bill_balance(i) for i in _owner_invoices(db, kind, oid) if i.id not in exclude_invoice_ids)
    total += sum(_bill_balance(b) for b in _owner_mess_bills(db, kind, oid) if b.id not in exclude_mess_bill_ids)
    return round(total, 2)


def _mess_identity(db: Session) -> dict:
    return {"name": get_setting_str(db, "mess_name", "EME Officers Mess"),
            "address": get_setting_str(db, "mess_address", "204 Firdousi Road, Rawalpindi"),
            "phone": get_setting_str(db, "mess_phone", "Tele No. G.H.Q 31725")}


@router.get("/sheet")
async def get_sheet(invoice_ids: str = "", mess_bill_id: int = 0, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """The Bill Sheet: a bill (or a stay's room + mess bills together) as
    editable lines in the paper bill-book's vocabulary, plus everything the
    spreadsheet needs around them - header, the customer's other unpaid
    bills (Last Debit Balance), what's already been paid (Adv Credits), the
    customer's spare advance credit, and the template to lay it out with."""
    _require(_can_view(current_user))
    mess = _mess_identity(db)
    if invoice_ids:
        ids = [int(x) for x in invoice_ids.split(",") if x.strip().isdigit()]
        invs = _load_invoices(db, ids)
        owner = _invoice_owner(invs[0])
        b = next((i.booking for i in invs if i.booking), None)
        g = invs[0].guest
        lines = []
        for inv in invs:
            for it in inv.items:
                amount = float(it.unit_price) * float(it.quantity or 1)
                lines.append({"key": f"ii:{it.id}", "head": it.head or paper_head_for_description(it.description),
                              "description": it.description, "amount": round(amount, 2), "editable": inv.bill_made_at is None,
                              "bill": {"type": "invoice", "id": inv.id, "bill_type": inv.bill_type}})
        ctype = _invoice_customer_type(invs[0])
        stay = None
        if b:
            co = b.actual_check_out.date() if b.actual_check_out else b.check_out
            stay = f"{b.check_in:%d %b} to {co:%d %b %Y}"
        header = {
            "name": _guest_display_name(b) if b else (g.full_name if g else "-"), "rank": b.rank if b else None,
            "no": b.pa_number if b else (g.id_number if g else None), "address": b.unit_address if b else (g.unit_address if g else None),
            "room": b.room.room_number if b and b.room else None, "bill_for": stay, "date": invs[0].issue_date,
            "serial": next((i.bill_serial_number for i in invs if i.bill_serial_number), None),
        }
        bills = [_invoice_bill_out(i) for i in invs]
        paid = sum(float(i.amount_paid or 0) for i in invs)
        discount = sum(float(i.discount or 0) for i in invs)
        ldb = _other_outstanding(db, owner, exclude_invoice_ids={i.id for i in invs})
        locked = all(i.bill_made_at is not None for i in invs)
        source = "invoice"
    elif mess_bill_id:
        bill = db.query(MessBill).filter(MessBill.id == mess_bill_id).first()
        if not bill:
            raise HTTPException(status_code=404, detail="Bill not found")
        m = bill.member
        owner = ("member", bill.member_id)
        lines = [
            {"key": "f:base_menu_amount", "head": "Messing attendance", "amount": float(bill.base_menu_amount or 0), "editable": True,
             "description": f"{bill.man_days} days @ Rs {float(bill.per_head_rate or 0):,.0f} per day"},
            {"key": "x:extra", "head": "Extra Messing", "amount": round(float(bill.extra_meals_amount or 0) + float(bill.ala_carte_amount or 0), 2),
             "editable": False, "description": "Guest meals + special orders (from Kitchen)"},
            {"key": "f:stay_amount", "head": "Guest Room Charges", "amount": float(bill.stay_amount or 0), "editable": True, "description": None},
            {"key": "f:gas_amount", "head": "Sui Gas Charges on Messing / Extra Messing", "amount": float(bill.gas_amount or 0), "editable": True, "description": None},
            {"key": "f:misc_amount", "head": "Miscellaneous Charges", "amount": float(bill.misc_amount or 0), "editable": True, "description": "on all food"},
        ]
        for c in db.query(MessBillCharge).filter(MessBillCharge.mess_bill_id == bill.id).order_by(MessBillCharge.id).all():
            lines.append({"key": f"c:{c.id}", "head": c.head, "description": c.reason, "amount": float(c.amount), "editable": True})
        for ln in lines:
            ln["bill"] = {"type": "mess_bill", "id": bill.id, "bill_type": "member"}
        ctype = _member_customer_type(m)
        header = {"name": m.full_name if m else "-", "rank": m.rank if m else None, "no": m.service_number if m else None,
                  "address": m.unit if m else None, "room": None, "bill_for": date(bill.year, bill.month, 1).strftime("%B %Y"),
                  "date": bill.generated_at.date() if bill.generated_at else None, "serial": bill.bill_serial_number}
        bills = [_mess_bill_out(bill)]
        paid = float(bill.amount_paid or 0)
        discount = float(bill.discount_amount or 0)
        ldb = _other_outstanding(db, owner, exclude_mess_bill_ids={bill.id})
        locked = bill.bill_made_at is not None
        source = "mess_bill"
    else:
        raise HTTPException(status_code=400, detail="Provide invoice_ids or mess_bill_id")

    tmpl = _pick_template(db, ctype)
    return {
        "source": source, "bills": bills, "customer": {"kind": owner[0], "id": owner[1]} if owner else None,
        "can_hold_credit": bool(owner and owner[0] in ("guest", "member")),
        "customer_type": ctype, "customer_type_label": _CUSTOMER_TYPE_LABELS.get(ctype, ctype),
        "header": header, "mess": mess, "lines": lines,
        "last_debit_balance": ldb, "paid": round(paid, 2), "discount": round(discount, 2),
        "credit_balance": _credit_balance(db, *owner) if owner else 0.0,
        "locked": locked, "template_id": tmpl.id if tmpl else None, "standard_heads": MASTER_BILL_LINE_ITEMS[1:],
    }


def _sync_overpayment_credit(db: Session, owner, bill, user_id: int):
    """If an edit pushed a bill's total below what's already been paid, the
    excess becomes advance credit (entry_type 'transfer' - not new cash).
    Idempotent: compares against what this bill has already transferred, so
    editing the bill back up claws the credit back."""
    if not owner or owner[0] not in ("guest", "member"):
        return
    excess = max(float(bill.amount_paid or 0) - float(bill.total_amount or 0), 0.0)
    col = CustomerCredit.invoice_id if isinstance(bill, Invoice) else CustomerCredit.mess_bill_id
    already = sum(float(c.amount) for c in db.query(CustomerCredit).filter(col == bill.id, CustomerCredit.entry_type == "transfer").all())
    diff = round(excess - already, 2)
    if abs(diff) > 0.005:
        db.add(CustomerCredit(entry_type="transfer", amount=diff, created_by=user_id,
                              invoice_id=bill.id if isinstance(bill, Invoice) else None,
                              mess_bill_id=bill.id if isinstance(bill, MessBill) else None,
                              notes="Bill edited below amount already paid" if diff > 0 else "Bill edited back up - excess reclaimed",
                              **_credit_owner_kwargs(*owner)))


@router.put("/sheet")
async def save_sheet(data: SheetSave, request: Request, db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    """Save the whole Bill Sheet in one go. Rows keep the record they came
    from (edited in place, never deleted-and-recreated, since correction
    requests point at invoice items); typed-in rows become new lines on the
    right side of the stay (mess heads -> mess bill, the rest -> room bill).
    One audit entry per bill and one summary alert to the Manager per save -
    not one per cell - when an already-computed amount was changed."""
    changes: list[str] = []
    if data.invoice_ids:
        _require(check_permission(current_user, "billing", "create"))
        invs = _load_invoices(db, data.invoice_ids)
        # A stay can be billed one side at a time, so lock is per invoice: a
        # made (printed) invoice's lines can't change here, the other side's can.
        open_invs = [i for i in invs if i.bill_made_at is None]
        if not open_invs:
            raise HTTPException(status_code=400, detail="This bill has been made (locked) - use Request Correction for changes now")
        owner = _invoice_owner(invs[0])
        befores = {i.id: serialize_model(i) for i in invs}
        items = {it.id: (it, inv) for inv in invs for it in inv.items}

        def side_for(head: str) -> Invoice:
            want = {"mess"} if head in MESS_SIDE_HEADS else {"room", "combined", "event"}
            return next((i for i in open_invs if (i.bill_type or "combined") in want), open_invs[0])

        for ln in data.lines:
            head = ln.head.strip()
            if ln.key and ln.key.startswith("ii:"):
                pair = items.get(int(ln.key[3:]))
                if not pair:
                    raise HTTPException(status_code=400, detail=f"Line {ln.key} is not on this bill")
                it, owner_inv = pair
                old = float(it.unit_price) * float(it.quantity or 1)
                if owner_inv.bill_made_at is not None:
                    if abs(old - ln.amount) > 0.005:
                        raise HTTPException(status_code=400, detail=f"{owner_inv.invoice_number} is already made - {head} can't be changed here")
                    continue
                if abs(old - ln.amount) > 0.005:
                    changes.append(f"{head}: Rs {old:,.0f} -> Rs {ln.amount:,.0f}")
                it.head = head
                if ln.description is not None and ln.description.strip():
                    it.description = ln.description.strip()[:255]
                it.quantity = 1
                it.unit_price = ln.amount
                it.total_price = ln.amount
            elif ln.amount > 0:
                inv = side_for(head)
                db.add(InvoiceItem(invoice_id=inv.id, description=(ln.description or head).strip()[:255], head=head, quantity=1,
                                   unit_price=ln.amount, total_price=ln.amount, reason="Added on bill sheet"))
                changes.append(f"{head}: added Rs {ln.amount:,.0f}")
        db.flush()
        for inv in open_invs:
            db.refresh(inv)
            inv.subtotal = round(sum(float(it.total_price or 0) for it in inv.items), 2)
            inv.total_amount = float(inv.subtotal) + float(inv.tax_amount or 0) - float(inv.discount or 0)
            _apply_invoice_payment_status(inv)
            if data.bill_serial_number is not None:
                inv.bill_serial_number = data.bill_serial_number.strip() or None
            _sync_overpayment_credit(db, owner, inv, current_user.id)
        db.commit()
        for inv in invs:
            log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "invoices", inv.id,
                      before_state=befores[inv.id], after_state=serialize_model(inv), reason="Bill Sheet saved", ip_address=request.client.host)
        subject, entity_type, entity_id = invs[0].invoice_number, "invoice", invs[0].id
    else:
        _require(check_permission(current_user, "mess_billing", "create"))
        bill = db.query(MessBill).filter(MessBill.id == data.mess_bill_id).first()
        if not bill:
            raise HTTPException(status_code=404, detail="Bill not found")
        if bill.bill_made_at is not None:
            raise HTTPException(status_code=400, detail="This bill has been made (locked)")
        before = serialize_model(bill)
        charges = {c.id: c for c in db.query(MessBillCharge).filter(MessBillCharge.mess_bill_id == bill.id).all()}
        for ln in data.lines:
            head = ln.head.strip()
            if ln.key in ("f:base_menu_amount", "f:stay_amount", "f:gas_amount", "f:misc_amount"):
                field = ln.key[2:]
                old = float(getattr(bill, field) or 0)
                if abs(old - ln.amount) > 0.005:
                    changes.append(f"{head}: Rs {old:,.0f} -> Rs {ln.amount:,.0f}")
                setattr(bill, field, ln.amount)
            elif ln.key == "x:extra":
                continue  # computed from Kitchen orders - read-only
            elif ln.key and ln.key.startswith("c:"):
                c = charges.get(int(ln.key[2:]))
                if not c:
                    raise HTTPException(status_code=400, detail=f"Line {ln.key} is not on this bill")
                if abs(float(c.amount) - ln.amount) > 0.005:
                    changes.append(f"{head}: Rs {float(c.amount):,.0f} -> Rs {ln.amount:,.0f}")
                if ln.amount <= 0:
                    db.delete(c)
                    continue
                c.head, c.amount = head, ln.amount
                if ln.description and ln.description.strip():
                    c.reason = ln.description.strip()[:255]
            elif ln.amount > 0:
                db.add(MessBillCharge(mess_bill_id=bill.id, head=head, amount=ln.amount,
                                      reason=(ln.description or "Added on bill sheet").strip()[:255], created_by=current_user.id))
                changes.append(f"{head}: added Rs {ln.amount:,.0f}")
        if data.bill_serial_number is not None:
            bill.bill_serial_number = data.bill_serial_number.strip() or None
        recompute_mess_bill_total(db, bill)
        _sync_overpayment_credit(db, ("member", bill.member_id), bill, current_user.id)
        db.commit()
        log_audit(db, current_user.id, current_user.full_name, AuditAction.UPDATE, "mess_bills", bill.id,
                  before_state=before, after_state=serialize_model(bill), reason="Bill Sheet saved", ip_address=request.client.host)
        subject, entity_type, entity_id = f"{bill.member.full_name if bill.member else 'member'}'s mess bill", "mess_bill", bill.id

    edits = [c for c in changes if "->" in c]
    if edits:
        create_alert(
            db, title=f"Bill edited: {subject}",
            message=f"{current_user.full_name} changed {len(edits)} amount(s) on {subject}: " + "; ".join(edits[:8]) + ("…" if len(edits) > 8 else ""),
            severity=AlertSeverity.MEDIUM, module="billing", entity_type=entity_type, entity_id=entity_id,
            detail={"changes": changes, "edited_by": current_user.full_name},
        )
    return {"message": "Bill saved", "changes": changes}

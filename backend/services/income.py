"""One definition of "income" and "cost" for every money report - the
Manager's dashboard/Reports and the Clerk's Finance page read from here, so
the two can never disagree again.

Income (accrual - what was billed in the period):
- Guest/walk-in/event invoices that are live: issued, partially paid or
  paid. Drafts and voids don't count; a part-paid bill is still billed
  income (partial payment is the normal flow now).
- Members' monthly mess bills (also issued / partially paid / paid). A
  member bill's room/HRA charge (stay_amount) counts as ROOM income and the
  rest (messing, extras, gas, misc, ad-hoc charges, net of discount) as
  MESS income. Dated by when the bill was generated.

Cost: self-purchased stock (procurement) + logged waste + the hotel
expenses the Clerk logs (gas, electricity, repairs...). There's no payroll
module, so salaries are not in here."""
from datetime import datetime, date
from sqlalchemy import func
from sqlalchemy.orm import Session
from backend.models import Invoice, MessBill, MessBillStatus, StockBatch, WasteLog, Expense

LIVE_INVOICE_STATUSES = ("issued", "partially_paid", "paid")
LIVE_MESS_BILL_STATUSES = (MessBillStatus.ISSUED, MessBillStatus.PARTIALLY_PAID, MessBillStatus.PAID)


def _as_dt(d) -> datetime:
    return d if isinstance(d, datetime) else datetime.combine(d, datetime.min.time())


def period_income(db: Session, start, end, *, invoice_date_field: str = "created_at") -> dict:
    """{room, mess, other, members, total} billed in [start, end). `start`/
    `end` may be dates or datetimes. invoice_date_field picks which invoice
    date the period is matched on ("created_at" or "issue_date")."""
    start_dt, end_dt = _as_dt(start), _as_dt(end)
    col = getattr(Invoice, invoice_date_field)
    if invoice_date_field == "issue_date":
        lo, hi = start_dt.date(), end_dt.date()
    else:
        lo, hi = start_dt, end_dt
    rows = db.query(Invoice.bill_type, func.sum(Invoice.total_amount)).filter(
        col >= lo, col < hi, Invoice.status.in_(LIVE_INVOICE_STATUSES),
    ).group_by(Invoice.bill_type).all()
    room = mess = other = 0.0
    for bill_type, amount in rows:
        amount = float(amount or 0)
        if bill_type == "room":
            room += amount
        elif bill_type == "mess":
            mess += amount
        else:
            other += amount

    member_room = member_mess = 0.0
    for b in db.query(MessBill).filter(
        MessBill.generated_at >= start_dt, MessBill.generated_at < end_dt, MessBill.status.in_(LIVE_MESS_BILL_STATUSES),
    ).all():
        stay = float(b.stay_amount or 0)
        member_room += stay
        member_mess += float(b.total_amount or 0) - stay

    room += member_room
    mess += member_mess
    return {
        "room": round(room, 2), "mess": round(mess, 2), "other": round(other, 2),
        "members": round(member_room + member_mess, 2),
        "total": round(room + mess + other, 2),
    }


def period_cost(db: Session, start, end) -> dict:
    """{procurement, waste, expenses, total} for [start, end)."""
    start_dt, end_dt = _as_dt(start), _as_dt(end)
    procurement = float(db.query(func.sum(StockBatch.quantity * StockBatch.unit_cost)).filter(
        StockBatch.created_at >= start_dt, StockBatch.created_at < end_dt,
    ).scalar() or 0)
    waste = float(db.query(func.sum(WasteLog.cost)).filter(
        WasteLog.created_at >= start_dt, WasteLog.created_at < end_dt,
    ).scalar() or 0)
    expenses = float(db.query(func.sum(Expense.amount)).filter(
        Expense.expense_date >= start_dt.date(), Expense.expense_date < end_dt.date(),
    ).scalar() or 0)
    return {"procurement": round(procurement, 2), "waste": round(waste, 2), "expenses": round(expenses, 2),
            "total": round(procurement + waste + expenses, 2)}


AGE_BANDS = (("0-30", 0, 30), ("31-60", 31, 60), ("61-90", 61, 90), ("90+", 91, None))


def receivables_aging(db: Session, today=None, oldest_limit: int = 5) -> dict:
    """outstanding_receivables() split by how long each bill has been owed,
    plus the accounts owing the longest. Same bills and balances as
    outstanding_receivables, so the band totals always add up to its total.
    Guest invoices age from their issue date, member mess bills from when
    they were generated."""
    from datetime import date as _date
    today = today or _date.today()
    bands = {name: {"band": name, "amount": 0.0, "count": 0} for name, _, _ in AGE_BANDS}
    accounts: dict = {}

    def add(key, name, kind, age, bal):
        for band_name, lo, hi in AGE_BANDS:
            if age >= lo and (hi is None or age <= hi):
                bands[band_name]["amount"] += bal
                bands[band_name]["count"] += 1
                break
        a = accounts.setdefault(key, {"name": name, "kind": kind, "amount": 0.0, "bills": 0, "oldest_days": 0})
        a["amount"] += bal
        a["bills"] += 1
        a["oldest_days"] = max(a["oldest_days"], age)

    for inv in db.query(Invoice).filter(Invoice.status.in_(("draft", "issued", "partially_paid"))).all():
        bal = float(inv.total_amount or 0) - float(inv.amount_paid or 0)
        if bal <= 0.01:
            continue
        age = max((today - inv.issue_date).days, 0) if inv.issue_date else 0
        g = inv.guest
        name = g.full_name if g else (inv.booking.guest_name if inv.booking else inv.invoice_number)
        # Bills on a room booking often have no guest record - group those
        # by the name on the booking so one person isn't listed per bill.
        key = ("g", inv.guest_id) if inv.guest_id else ("gn", (name or "").strip().lower() or f"inv{inv.id}")
        add(key, name, "guest", age, bal)

    for b in db.query(MessBill).filter(MessBill.status.in_((MessBillStatus.ISSUED, MessBillStatus.PARTIALLY_PAID))).all():
        bal = float(b.total_amount or 0) - float(b.amount_paid or 0)
        if bal <= 0.01:
            continue
        age = max((today - b.generated_at.date()).days, 0) if b.generated_at else 0
        m = b.member
        name = f"{m.rank} {m.full_name}" if m else f"Member #{b.member_id}"
        add(("m", b.member_id), name, "member", age, bal)

    out_bands = [{**v, "amount": round(v["amount"], 2)} for v in bands.values()]
    oldest = sorted(accounts.values(), key=lambda a: (-a["oldest_days"], -a["amount"]))[:oldest_limit]
    return {
        "bands": out_bands,
        "total": round(sum(v["amount"] for v in out_bands), 2),
        "oldest": [{**a, "amount": round(a["amount"], 2)} for a in oldest],
        "account_count": len(accounts),
    }


def outstanding_receivables(db: Session) -> dict:
    """Money billed and still owed right now, guests and members alike -
    each bill's own balance (never last_debit_balance, which repeats older
    bills' debt)."""
    guest = 0.0
    guest_count = 0
    for inv in db.query(Invoice).filter(Invoice.status.in_(("draft", "issued", "partially_paid"))).all():
        bal = float(inv.total_amount or 0) - float(inv.amount_paid or 0)
        if bal > 0.01:
            guest += bal
            guest_count += 1
    member = 0.0
    member_count = 0
    for b in db.query(MessBill).filter(MessBill.status.in_((MessBillStatus.ISSUED, MessBillStatus.PARTIALLY_PAID))).all():
        bal = float(b.total_amount or 0) - float(b.amount_paid or 0)
        if bal > 0.01:
            member += bal
            member_count += 1
    return {"guest": round(guest, 2), "member": round(member, 2), "total": round(guest + member, 2),
            "guest_count": guest_count, "member_count": member_count}

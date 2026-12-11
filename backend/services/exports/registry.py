"""Data Export registry - the single allowlist of everything that can be
exported (Data Export page, backend/routers/data_exports.py).

A dataset is either SQL-backed (`base` + outer `joins` + column expressions,
so filters, sorting and summaries run in the database) or Python-backed
(`rows_fn`, for computed figures that must match an existing service
exactly - stock value, income, who owes what).

Sensitivity:
- A column marked restricted (phone, email, ID/CNIC number, address...) or
  a dataset marked restricted (audit log, security, SMS, user accounts)
  needs a Manager-approved request before the Clerk can export it - and
  that includes filtering or sorting on a restricted column.
- Fields that must never leave the app are simply not listed here:
  users.hashed_password, login lockout counters, preferences, system
  settings, feature flags, photo/attachment files, dashboard internals,
  raw audit before/after state.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from sqlalchemy import Boolean, Date, DateTime, Enum as SAEnum, Float, Integer, Numeric, func, select
from sqlalchemy.orm import aliased

from backend.models import (
    AttendantDutyLog, Attendant, AuditLog, Booking, BookingCharge, CustomerCredit, CycleCount, DutyRate, Event,
    EventMenuItem, EventSetMenu, EventSetMenuItem, Expense, Guest, GuestMealCharge, GuestMovement, HraRankRate,
    HraUtilityRate, IncidentReport, InventoryCategory, InventoryItem, Invoice, InvoiceEditRequest, InvoiceItem,
    InvoicePayment, InvoiceStatus, KitchenBillHandoff, KitchenOrder, MealAttendance, MealGasCharge, Member, MemberLeave, MenuItem,
    MessBill, MessBillCharge, MessBillPayment, PaymentReceipt, Role, Room, RoomRate, SecurityLog, SmsMessage,
    StockBatch, StockMovement, TariffRate, User, Vendor, WasteLog, WomensBlocRankRate,
)

TYPES = ("text", "money", "number", "date", "datetime", "enum", "bool")


@dataclass
class Col:
    key: str
    label: str
    expr: Any = None                 # SQLAlchemy expression (SQL datasets)
    type: Optional[str] = None       # inferred from expr when omitted
    restricted: bool = False
    default: bool = True             # ticked when the dataset is first picked
    options: Optional[list[str]] = None   # enum values (inferred from SA Enum)

    def finish(self) -> "Col":
        if self.type is None:
            t = getattr(self.expr, "type", None)
            if isinstance(t, SAEnum):
                self.type = "enum"
            elif isinstance(t, Numeric) and not isinstance(t, Float):
                self.type = "money"
            elif isinstance(t, (Integer, Float)):
                self.type = "number"
            elif isinstance(t, DateTime):
                self.type = "datetime"
            elif isinstance(t, Date):
                self.type = "date"
            elif isinstance(t, Boolean):
                self.type = "bool"
            else:
                self.type = "text"
        if self.type == "enum" and self.options is None:
            t = getattr(self.expr, "type", None)
            cls = getattr(t, "enum_class", None)
            self.options = [e.value for e in cls] if cls else list(getattr(t, "enums", []) or [])
        assert self.type in TYPES, self.type
        return self


@dataclass
class Dataset:
    key: str
    label: str
    category: str
    description: str
    cols: list[Col]
    base: Any = None
    joins: list[tuple] = field(default_factory=list)
    date_expr: Any = None            # what the date range applies to
    date_label: str = ""
    sort: list[tuple[str, str]] = field(default_factory=list)
    restricted: bool = False
    rows_fn: Optional[Callable] = None   # Python datasets: (db, date_from, date_to) -> list[dict]
    date_kind: str = "date"          # "date" | "datetime" | "none"

    def __post_init__(self):
        self.cols = [c.finish() for c in self.cols]
        self.by_key = {c.key: c for c in self.cols}
        assert len(self.by_key) == len(self.cols), f"duplicate column in {self.key}"
        if self.date_expr is not None:
            self.date_kind = "datetime" if isinstance(getattr(self.date_expr, "type", None), DateTime) else "date"
        elif self.rows_fn is None:
            self.date_kind = "none"

    @property
    def is_sql(self) -> bool:
        return self.rows_fn is None


def _user(alias_name: str):
    return aliased(User, name=alias_name)


def _member_name(m):
    """'Maj Ali Khan' - NULL when there's no member, so COALESCE can fall
    through to a guest name."""
    return func.nullif(func.trim(func.coalesce(m.rank, "") + " " + func.coalesce(m.full_name, "")), "")


# ------------------------------------------------------------- billing ---

def _bills() -> Dataset:
    by = _user("bill_by")
    return Dataset(
        "bills", "Bills (rooms, food, events)", "Room & guest bills",
        "Every guest bill with its total, what's been paid and what's still owed.",
        base=Invoice,
        joins=[(Guest, Guest.id == Invoice.guest_id), (Booking, Booking.id == Invoice.booking_id),
               (Room, Room.id == Booking.room_id), (Event, Event.id == Invoice.event_id), (by, by.id == Invoice.created_by)],
        date_expr=Invoice.issue_date, date_label="Issue date",
        sort=[("issue_date", "desc")],
        cols=[
            Col("invoice_number", "Bill #", Invoice.invoice_number),
            Col("bill_serial", "Bill book serial", Invoice.bill_serial_number, default=False),
            Col("bill_type", "Bill type", Invoice.bill_type, type="enum", options=["room", "mess", "event", "other"]),
            Col("customer", "Customer", func.coalesce(Guest.full_name, Booking.guest_name, Event.title)),
            Col("booking_ref", "Booking ref", Booking.booking_reference, default=False),
            Col("room", "Room", Room.room_number),
            Col("event", "Event", Event.title, default=False),
            Col("issue_date", "Issue date", Invoice.issue_date),
            Col("due_date", "Due date", Invoice.due_date, default=False),
            Col("status", "Status", Invoice.status),
            Col("subtotal", "Subtotal", Invoice.subtotal, default=False),
            Col("discount", "Discount", Invoice.discount),
            Col("total", "Total", Invoice.total_amount),
            Col("paid", "Paid", Invoice.amount_paid),
            Col("balance", "Balance", Invoice.total_amount - Invoice.amount_paid, type="money"),
            Col("complimentary", "Complimentary", Invoice.is_complimentary, default=False),
            Col("notes", "Notes", Invoice.notes, default=False),
            Col("made_by", "Made by", by.full_name, default=False),
        ])


def _bill_lines() -> Dataset:
    return Dataset(
        "bill_lines", "Bill lines (what each bill was for)", "Room & guest bills",
        "One row per line on a bill - rent, meals, extras - with the bill it belongs to.",
        base=InvoiceItem,
        joins=[(Invoice, Invoice.id == InvoiceItem.invoice_id), (Guest, Guest.id == Invoice.guest_id),
               (Booking, Booking.id == Invoice.booking_id), (Event, Event.id == Invoice.event_id)],
        date_expr=Invoice.issue_date, date_label="Bill issue date",
        sort=[("issue_date", "desc"), ("invoice_number", "asc")],
        cols=[
            Col("invoice_number", "Bill #", Invoice.invoice_number),
            Col("issue_date", "Issue date", Invoice.issue_date),
            Col("customer", "Customer", func.coalesce(Guest.full_name, Booking.guest_name, Event.title)),
            Col("bill_type", "Bill type", Invoice.bill_type, type="enum", options=["room", "mess", "event", "other"]),
            Col("bill_status", "Bill status", Invoice.status),
            Col("head", "Head", InvoiceItem.head),
            Col("description", "Description", InvoiceItem.description),
            Col("quantity", "Qty", InvoiceItem.quantity),
            Col("unit_price", "Unit price", InvoiceItem.unit_price),
            Col("line_total", "Line total", InvoiceItem.total_price),
            Col("reason", "Reason", InvoiceItem.reason, default=False),
        ])


def _payments() -> Dataset:
    by = _user("pay_by")
    return Dataset(
        "payments", "Bill payments", "Room & guest bills",
        "Money received against guest bills - cash, online/AG Branch and bank.",
        base=InvoicePayment,
        joins=[(Invoice, Invoice.id == InvoicePayment.invoice_id), (Guest, Guest.id == Invoice.guest_id),
               (Booking, Booking.id == Invoice.booking_id), (Room, Room.id == Booking.room_id),
               (Event, Event.id == Invoice.event_id), (by, by.id == InvoicePayment.received_by)],
        date_expr=InvoicePayment.created_at, date_label="Received on",
        sort=[("received_at", "desc")],
        cols=[
            Col("received_at", "Received on", InvoicePayment.created_at),
            Col("invoice_number", "Bill #", Invoice.invoice_number),
            Col("customer", "Customer", func.coalesce(Guest.full_name, Booking.guest_name, Event.title)),
            Col("room", "Room", Room.room_number),
            Col("amount", "Amount", InvoicePayment.amount),
            Col("method", "Method", InvoicePayment.method, type="enum",
                options=["Cash", "Online/AG Branch", "Bank Transfer", "Cash Deposit", "Advance credit"]),
            Col("voucher", "Voucher #", InvoicePayment.voucher_number),
            Col("ag_fee", "AG Branch fee", InvoicePayment.ag_branch_fee, default=False),
            Col("notes", "Notes", InvoicePayment.notes, default=False),
            Col("received_by", "Received by", by.full_name, default=False),
        ])


def _receipts() -> Dataset:
    by = _user("rcpt_by")
    return Dataset(
        "receipts", "Receipts", "Room & guest bills",
        "Each receipt handed to a customer: cash taken, credit used, applied to bills, left as credit.",
        base=PaymentReceipt, joins=[(by, by.id == PaymentReceipt.received_by)],
        date_expr=PaymentReceipt.created_at, date_label="Receipt date", sort=[("created_at", "desc")],
        cols=[
            Col("receipt_number", "Receipt #", PaymentReceipt.receipt_number),
            Col("created_at", "Date", PaymentReceipt.created_at),
            Col("customer", "Customer", PaymentReceipt.customer_name),
            Col("cash_received", "Money received", PaymentReceipt.cash_received),
            Col("credit_used", "Credit used", PaymentReceipt.credit_used),
            Col("applied", "Applied to bills", PaymentReceipt.applied_to_bills),
            Col("to_credit", "Added to credit", PaymentReceipt.added_to_credit),
            Col("outstanding_after", "Still owed after", PaymentReceipt.outstanding_after),
            Col("credit_after", "Credit after", PaymentReceipt.credit_after, default=False),
            Col("notes", "Notes", PaymentReceipt.notes, default=False),
            Col("received_by", "Received by", by.full_name, default=False),
        ])


def _credits() -> Dataset:
    return Dataset(
        "credits", "Advance credit movements", "Room & guest bills",
        "Advance deposits, credit used against bills, and refunds.",
        base=CustomerCredit,
        joins=[(Guest, Guest.id == CustomerCredit.guest_id), (Member, Member.id == CustomerCredit.member_id)],
        date_expr=CustomerCredit.created_at, date_label="Date", sort=[("created_at", "desc")],
        cols=[
            Col("created_at", "Date", CustomerCredit.created_at),
            Col("customer", "Customer", func.coalesce(Guest.full_name, _member_name(Member))),
            Col("entry_type", "Entry", CustomerCredit.entry_type, type="enum", options=["deposit", "applied", "refund", "adjustment"]),
            Col("amount", "Amount", CustomerCredit.amount),
            Col("method", "Method", CustomerCredit.method),
            Col("voucher", "Voucher #", CustomerCredit.voucher_number),
            Col("ag_fee", "AG Branch fee", CustomerCredit.ag_branch_fee, default=False),
            Col("notes", "Notes", CustomerCredit.notes, default=False),
        ])


def _bill_corrections() -> Dataset:
    req, dec = _user("corr_req"), _user("corr_dec")
    return Dataset(
        "bill_corrections", "Bill corrections", "Room & guest bills",
        "Line-item corrections asked for on bills and the Manager's decision.",
        base=InvoiceEditRequest,
        joins=[(Invoice, Invoice.id == InvoiceEditRequest.invoice_id), (req, req.id == InvoiceEditRequest.requested_by),
               (dec, dec.id == InvoiceEditRequest.decided_by)],
        date_expr=InvoiceEditRequest.requested_at, date_label="Asked on", sort=[("requested_at", "desc")],
        cols=[
            Col("requested_at", "Asked on", InvoiceEditRequest.requested_at),
            Col("invoice_number", "Bill #", Invoice.invoice_number),
            Col("from_desc", "Was", InvoiceEditRequest.original_description),
            Col("from_price", "Was (price)", InvoiceEditRequest.original_unit_price),
            Col("to_desc", "Change to", InvoiceEditRequest.proposed_description),
            Col("to_price", "Change to (price)", InvoiceEditRequest.proposed_unit_price),
            Col("reason", "Reason", InvoiceEditRequest.reason),
            Col("status", "Decision", InvoiceEditRequest.status),
            Col("requested_by", "Asked by", req.full_name),
            Col("decided_by", "Decided by", dec.full_name),
            Col("decided_at", "Decided on", InvoiceEditRequest.decided_at, default=False),
            Col("decision_reason", "Decision note", InvoiceEditRequest.decision_reason, default=False),
        ])


def _ag_rows(db, date_from, date_to):
    from backend.routers.billing import _ag_branch_rows, _ag_against
    rows = _ag_branch_rows(db, "", date_from.isoformat() if date_from else None, date_to.isoformat() if date_to else None)
    return [{"date": r["date"], "voucher": r["voucher_number"], "customer": r["customer_name"], "against": _ag_against(r),
             "booking_ref": r["booking_reference"], "gross": r["gross_advance"], "fee": r["ag_branch_fee"], "net": r["net_amount"]}
            for r in rows]


def _ag_branch() -> Dataset:
    return Dataset(
        "ag_branch", "AG Branch report", "Room & guest bills",
        "Every online payment (guest bills, member bills, advance deposits) with AG Branch's fee on the online part.",
        rows_fn=_ag_rows, date_label="Received on", date_kind="datetime", sort=[("date", "desc")],
        cols=[
            Col("date", "Date", type="datetime"), Col("voucher", "Voucher #", type="text"),
            Col("customer", "Customer", type="text"), Col("against", "Against", type="text"),
            Col("booking_ref", "Booking ref", type="text", default=False),
            Col("gross", "Online amount", type="money"), Col("fee", "AG Branch fee", type="money"),
            Col("net", "Net to Mess", type="money"),
        ])


# --------------------------------------------------------- member mess ---

_PERIOD = func.date(func.printf("%04d-%02d-01", MessBill.year, MessBill.month))


def _member_bills() -> Dataset:
    return Dataset(
        "member_bills", "Member bills", "Member mess",
        "Each member's monthly mess bill with every head, discount, total and balance.",
        base=MessBill, joins=[(Member, Member.id == MessBill.member_id)],
        date_expr=_PERIOD, date_label="Bill month", sort=[("period", "desc"), ("member", "asc")],
        cols=[
            Col("period", "Month", func.printf("%04d-%02d", MessBill.year, MessBill.month), type="text"),
            Col("member", "Member", _member_name(Member)),
            Col("service_number", "Service #", Member.service_number, default=False),
            Col("mess_category", "Mess category", Member.mess_category, default=False),
            Col("bill_serial", "Bill book serial", MessBill.bill_serial_number, default=False),
            Col("man_days", "Man-days", MessBill.man_days),
            Col("base_menu", "Messing", MessBill.base_menu_amount),
            Col("stay", "Stay", MessBill.stay_amount),
            Col("extra_meals", "Extra messing", MessBill.extra_meals_amount),
            Col("ala_carte", "A la carte", MessBill.ala_carte_amount),
            Col("gas", "Gas", MessBill.gas_amount),
            Col("misc", "Misc", MessBill.misc_amount),
            Col("discount", "Discount", MessBill.discount_amount),
            Col("total", "Total", MessBill.total_amount),
            Col("paid", "Paid", MessBill.amount_paid),
            Col("balance", "Balance", MessBill.total_amount - MessBill.amount_paid, type="money"),
            Col("previous_debit", "Previous balance", MessBill.last_debit_balance, default=False),
            Col("status", "Status", MessBill.status),
            Col("generated_at", "Generated on", MessBill.generated_at, default=False),
        ])


def _member_bill_charges() -> Dataset:
    return Dataset(
        "member_bill_charges", "Member bill extra charges", "Member mess",
        "Extra heads added to members' bills by hand, with the reason.",
        base=MessBillCharge, joins=[(MessBill, MessBill.id == MessBillCharge.mess_bill_id), (Member, Member.id == MessBill.member_id)],
        date_expr=MessBillCharge.created_at, date_label="Added on", sort=[("created_at", "desc")],
        cols=[
            Col("created_at", "Added on", MessBillCharge.created_at),
            Col("period", "Bill month", func.printf("%04d-%02d", MessBill.year, MessBill.month), type="text"),
            Col("member", "Member", _member_name(Member)),
            Col("head", "Head", MessBillCharge.head), Col("amount", "Amount", MessBillCharge.amount),
            Col("reason", "Reason", MessBillCharge.reason),
        ])


def _member_bill_payments() -> Dataset:
    by = _user("mpay_by")
    return Dataset(
        "member_bill_payments", "Member bill payments", "Member mess",
        "Money received against members' mess bills.",
        base=MessBillPayment,
        joins=[(MessBill, MessBill.id == MessBillPayment.mess_bill_id), (Member, Member.id == MessBill.member_id),
               (by, by.id == MessBillPayment.received_by)],
        date_expr=MessBillPayment.created_at, date_label="Received on", sort=[("received_at", "desc")],
        cols=[
            Col("received_at", "Received on", MessBillPayment.created_at),
            Col("member", "Member", _member_name(Member)),
            Col("period", "Bill month", func.printf("%04d-%02d", MessBill.year, MessBill.month), type="text"),
            Col("amount", "Amount", MessBillPayment.amount),
            Col("method", "Method", MessBillPayment.method, type="enum",
                options=["Cash", "Online/AG Branch", "Bank Transfer", "Cash Deposit", "Advance credit"]),
            Col("voucher", "Voucher #", MessBillPayment.voucher_number),
            Col("ag_fee", "AG Branch fee", MessBillPayment.ag_branch_fee, default=False),
            Col("notes", "Notes", MessBillPayment.notes, default=False),
            Col("received_by", "Received by", by.full_name, default=False),
        ])


def _guest_meal_charges() -> Dataset:
    return Dataset(
        "guest_meal_charges", "Members' guest meals", "Member mess",
        "Meals for guests a member brought in, charged to that member.",
        base=GuestMealCharge, joins=[(Member, Member.id == GuestMealCharge.sponsor_member_id)],
        date_expr=GuestMealCharge.date, date_label="Meal date", sort=[("date", "desc")],
        cols=[
            Col("date", "Date", GuestMealCharge.date), Col("meal", "Meal", GuestMealCharge.meal_type),
            Col("member", "Member", _member_name(Member)), Col("guest", "Guest", GuestMealCharge.guest_name),
            Col("amount", "Amount", GuestMealCharge.amount), Col("notes", "Notes", GuestMealCharge.notes, default=False),
        ])


def _members() -> Dataset:
    return Dataset(
        "members", "Members", "Member mess",
        "The member register: rank, unit, category, dining and HRA status.",
        base=Member, date_expr=None, sort=[("full_name", "asc")],
        cols=[
            Col("service_number", "Service #", Member.service_number),
            Col("rank", "Rank", Member.rank), Col("full_name", "Name", Member.full_name),
            Col("unit", "Unit", Member.unit), Col("mess_category", "Mess category", Member.mess_category),
            Col("client_category", "Client category", Member.client_category, default=False),
            Col("dining", "Dining status", Member.dining_status),
            Col("womens_bloc", "Women's bloc", Member.is_womens_bloc, default=False),
            Col("hra", "HRA", Member.is_hra), Col("hra_stay", "HRA stay", Member.hra_stay_type, default=False),
            Col("dorm", "Dorm / room", Member.dorm_location, default=False),
            Col("discount", "Own discount %", Member.custom_discount_rate, type="number", default=False),
            Col("status", "Status", Member.status),
            Col("phone", "Phone", Member.phone, restricted=True, default=False),
            Col("email", "Email", Member.email, restricted=True, default=False),
            Col("joined", "Added on", Member.created_at, default=False),
        ])


def _member_leaves() -> Dataset:
    return Dataset(
        "member_leaves", "Member leave", "Member mess",
        "Leave periods members were away (affects man-days).",
        base=MemberLeave, joins=[(Member, Member.id == MemberLeave.member_id)],
        date_expr=MemberLeave.start_date, date_label="Leave start", sort=[("start_date", "desc")],
        cols=[
            Col("member", "Member", _member_name(Member)), Col("start_date", "From", MemberLeave.start_date),
            Col("end_date", "To", MemberLeave.end_date),
            Col("days", "Days", func.julianday(MemberLeave.end_date) - func.julianday(MemberLeave.start_date) + 1, type="number"),
            Col("reason", "Reason", MemberLeave.reason), Col("status", "Status", MemberLeave.status),
        ])


# --------------------------------------------------------------- stays ---

def _bookings() -> Dataset:
    by = _user("bk_by")
    return Dataset(
        "bookings", "Room bookings", "Stays",
        "Every room booking: dates, room, category, status, amounts.",
        base=Booking, joins=[(Room, Room.id == Booking.room_id), (by, by.id == Booking.processed_by)],
        date_expr=Booking.check_in, date_label="Check-in date", sort=[("check_in", "desc")],
        cols=[
            Col("reference", "Booking ref", Booking.booking_reference),
            Col("guest", "Guest", Booking.guest_name), Col("rank", "Rank", Booking.rank, default=False),
            Col("room", "Room", Room.room_number), Col("room_type", "Room type", Room.room_type, default=False),
            Col("check_in", "Check-in", Booking.check_in), Col("check_out", "Check-out", Booking.check_out),
            Col("nights", "Nights", func.julianday(Booking.check_out) - func.julianday(Booking.check_in), type="number"),
            Col("actual_in", "Actually arrived", Booking.actual_check_in, default=False),
            Col("actual_out", "Actually left", Booking.actual_check_out, default=False),
            Col("status", "Status", Booking.status), Col("category", "Category", Booking.client_category),
            Col("duty", "Type of guest", Booking.nature_of_duty, default=False),
            Col("source", "Source", Booking.source, default=False),
            Col("adults", "Adults", Booking.adults, default=False), Col("children", "Children", Booking.children, default=False),
            Col("total", "Total", Booking.total_amount), Col("advance", "Advance paid", Booking.advance_payment_amount, default=False),
            Col("discount_rate", "Discount %", Booking.discount_rate, type="number", default=False),
            Col("reference_person", "Reference person", Booking.reference_person, default=False),
            Col("cancel_reason", "Cancel reason", Booking.cancel_reason, default=False),
            Col("processed_by", "Booked by", by.full_name, default=False),
            Col("phone", "Guest phone", Booking.guest_phone, restricted=True, default=False),
            Col("email", "Guest email", Booking.guest_email, restricted=True, default=False),
            Col("id_type", "ID type", Booking.guest_id_type, restricted=True, default=False),
            Col("id_number", "ID / CNIC number", Booking.guest_id_number, restricted=True, default=False),
            Col("pa_number", "PA number", Booking.pa_number, restricted=True, default=False),
            Col("unit_address", "Unit / address", Booking.unit_address, restricted=True, default=False),
        ])


def _booking_charges() -> Dataset:
    return Dataset(
        "booking_charges", "Charges on stays", "Stays",
        "Extra charges added to a guest's stay (laundry, mattress, damages...).",
        base=BookingCharge, joins=[(Booking, Booking.id == BookingCharge.booking_id), (Room, Room.id == Booking.room_id)],
        date_expr=BookingCharge.created_at, date_label="Added on", sort=[("created_at", "desc")],
        cols=[
            Col("created_at", "Added on", BookingCharge.created_at), Col("reference", "Booking ref", Booking.booking_reference),
            Col("guest", "Guest", Booking.guest_name), Col("room", "Room", Room.room_number),
            Col("head", "Head", BookingCharge.head), Col("amount", "Amount", BookingCharge.amount),
            Col("mess", "Mess charge", BookingCharge.is_mess_charge, default=False),
            Col("reason", "Reason", BookingCharge.reason), Col("invoiced_at", "Billed on", BookingCharge.invoiced_at, default=False),
        ])


def _guest_movements() -> Dataset:
    r_from, r_to = aliased(Room, name="mv_from"), aliased(Room, name="mv_to")
    return Dataset(
        "guest_movements", "Guest movements", "Stays",
        "Check-ins, check-outs and room changes as they happened.",
        base=GuestMovement,
        joins=[(Booking, Booking.id == GuestMovement.booking_id), (r_from, r_from.id == GuestMovement.from_room_id),
               (r_to, r_to.id == GuestMovement.to_room_id)],
        date_expr=GuestMovement.timestamp, date_label="When", sort=[("timestamp", "desc")],
        cols=[
            Col("timestamp", "When", GuestMovement.timestamp), Col("type", "Movement", GuestMovement.movement_type),
            Col("reference", "Booking ref", Booking.booking_reference), Col("guest", "Guest", Booking.guest_name),
            Col("from_room", "From room", r_from.room_number), Col("to_room", "To room", r_to.room_number),
            Col("notes", "Notes", GuestMovement.notes, default=False),
        ])


def _guests() -> Dataset:
    return Dataset(
        "guests", "Guests", "Stays",
        "Guest records (one per person who has stayed or been billed).",
        base=Guest, date_expr=Guest.created_at, date_label="First recorded", sort=[("full_name", "asc")],
        cols=[
            Col("full_name", "Name", Guest.full_name), Col("created_at", "First recorded", Guest.created_at),
            Col("phone", "Phone", Guest.phone, restricted=True, default=False),
            Col("id_type", "ID type", Guest.id_type, restricted=True, default=False),
            Col("id_number", "ID / CNIC number", Guest.id_number, restricted=True, default=False),
            Col("unit_address", "Unit / address", Guest.unit_address, restricted=True, default=False),
        ])


def _rooms() -> Dataset:
    att = aliased(Attendant, name="room_att")
    return Dataset(
        "rooms", "Rooms", "Stays",
        "Every room with its type, AC count, base price, status and attendant.",
        base=Room, joins=[(att, att.id == Room.attendant_id)], date_expr=None, sort=[("room_number", "asc")],
        cols=[
            Col("room_number", "Room", Room.room_number), Col("type", "Type", Room.room_type),
            Col("floor", "Floor", Room.floor), Col("capacity", "Capacity", Room.capacity),
            Col("ac_count", "ACs", Room.ac_count), Col("base_price", "Base price", Room.base_price),
            Col("status", "Status", Room.status), Col("housekeeping", "Housekeeping", Room.housekeeping_status),
            Col("attendant", "Attendant", att.full_name), Col("active", "In use", Room.is_active, default=False),
            Col("maintenance_until", "Maintenance until", Room.maintenance_until, default=False),
            Col("notes", "Notes", Room.notes, default=False),
        ])


def _rate_rows(db, date_from, date_to):
    rows = []
    for r in db.query(RoomRate).all():
        total = sum(float(getattr(r, k) or 0) for k in ("rent", "electricity", "generator", "gas", "internet"))
        rows.append({"card": "Room rate", "item": f"{r.room_type} - {r.guest_category}", "amount": total,
                     "detail": f"rent {float(r.rent or 0):g}, electricity {float(r.electricity or 0):g}, generator {float(r.generator or 0):g}, gas {float(r.gas or 0):g}, internet {float(r.internet or 0):g}",
                     "updated_at": r.updated_at})
    for model, card, amt in ((DutyRate, "Duty allowance (DA)", "da_amount"), (HraRankRate, "HRA by rank", "monthly_amount"),
                             (WomensBlocRankRate, "Women's bloc by rank", "monthly_amount")):
        for r in db.query(model).all():
            rows.append({"card": card, "item": r.label or r.rank_band, "amount": float(getattr(r, amt) or 0), "detail": r.rank_band, "updated_at": r.updated_at})
    for r in db.query(HraUtilityRate).all():
        rows.append({"card": "HRA utilities", "item": r.room_type, "amount": float(r.monthly_amount or 0), "detail": "per month", "updated_at": r.updated_at})
    for r in db.query(TariffRate).all():
        rows.append({"card": "Tariff", "item": f"{r.rank} - {r.room_type} - {r.stay_type}", "amount": float(r.nightly_rate or 0), "detail": "per night", "updated_at": r.updated_at})
    return rows


def _rate_cards() -> Dataset:
    return Dataset(
        "rate_cards", "Rate cards", "Stays",
        "All current rates in one sheet: room rates, DA, HRA, women's bloc, utilities, tariffs.",
        rows_fn=_rate_rows, date_kind="none", sort=[("card", "asc"), ("item", "asc")],
        cols=[Col("card", "Rate card", type="text"), Col("item", "Item", type="text"), Col("amount", "Amount", type="money"),
              Col("detail", "Detail", type="text"), Col("updated_at", "Last changed", type="datetime", default=False)])


# ------------------------------------------------------------- kitchen ---

def _kitchen_orders() -> Dataset:
    return Dataset(
        "kitchen_orders", "Kitchen orders", "Kitchen",
        "Every kitchen order - regular and a la carte - with who it was for, price and gas.",
        base=KitchenOrder,
        joins=[(MenuItem, MenuItem.id == KitchenOrder.menu_item_id), (Member, Member.id == KitchenOrder.member_id),
               (Booking, Booking.id == KitchenOrder.booking_id), (Guest, Guest.id == KitchenOrder.guest_id)],
        date_expr=KitchenOrder.meal_date, date_label="Meal date", sort=[("meal_date", "desc")],
        cols=[
            Col("meal_date", "Meal date", KitchenOrder.meal_date), Col("meal", "Meal", KitchenOrder.meal_type),
            Col("dish", "Dish", func.coalesce(KitchenOrder.custom_name, MenuItem.name)),
            Col("for", "For", func.coalesce(_member_name(Member), Booking.guest_name, Guest.full_name)),
            Col("consumer_type", "Diner type", KitchenOrder.consumer_type),
            Col("qty", "Qty", KitchenOrder.quantity_ordered),
            Col("unit_price", "Unit price", func.coalesce(KitchenOrder.price_override, KitchenOrder.unit_price, MenuItem.price), type="money"),
            Col("amount", "Amount", KitchenOrder.quantity_ordered * func.coalesce(KitchenOrder.price_override, KitchenOrder.unit_price, MenuItem.price), type="money"),
            Col("gas", "Gas", KitchenOrder.gas_amount), Col("ala_carte", "A la carte", KitchenOrder.is_ala_carte),
            Col("cooked", "Cooked", KitchenOrder.is_cooked, default=False),
            Col("status", "Status", KitchenOrder.status), Col("source", "Source", KitchenOrder.source, default=False),
            Col("billed_on", "Billed on", KitchenOrder.invoiced_at, default=False),
            Col("notes", "Notes", KitchenOrder.notes, default=False),
        ])


def _meal_attendance() -> Dataset:
    return Dataset(
        "meal_attendance", "Meal attendance", "Kitchen",
        "Who was booked for, ate or missed each meal, and the dish they had.",
        base=MealAttendance,
        joins=[(Member, Member.id == MealAttendance.member_id), (Booking, Booking.id == MealAttendance.booking_id),
               (Guest, Guest.id == MealAttendance.guest_id), (MenuItem, MenuItem.id == MealAttendance.menu_item_id)],
        date_expr=MealAttendance.date, date_label="Meal date", sort=[("date", "desc"), ("meal", "asc")],
        cols=[
            Col("date", "Date", MealAttendance.date), Col("meal", "Meal", MealAttendance.meal_type),
            Col("diner", "Diner", func.coalesce(_member_name(Member), Booking.guest_name, Guest.full_name)),
            Col("diner_type", "Diner type", func.iif(MealAttendance.member_id.isnot(None), "Member",
                                                     func.iif(MealAttendance.booking_id.isnot(None), "Room guest", "Walk-in")),
                type="enum", options=["Member", "Room guest", "Walk-in"]),
            Col("dish", "Dish", MenuItem.name), Col("price", "Dish price", MenuItem.price),
            Col("status", "Status", MealAttendance.status), Col("method", "Marked via", MealAttendance.method, default=False),
            Col("billed_on", "Billed on", MealAttendance.invoiced_at, default=False),
        ])


def _gas_charges() -> Dataset:
    return Dataset(
        "gas_charges", "Gas charges per meal", "Kitchen",
        "The gas amount set for each meal.",
        base=MealGasCharge, date_expr=MealGasCharge.date, date_label="Date", sort=[("date", "desc")],
        cols=[Col("date", "Date", MealGasCharge.date), Col("meal", "Meal", MealGasCharge.meal_type), Col("amount", "Gas", MealGasCharge.amount)])


def _menu() -> Dataset:
    return Dataset(
        "menu", "Menu & prices", "Kitchen",
        "The kitchen menu: each dish, its meal, day and price.",
        base=MenuItem, date_expr=None, sort=[("meal", "asc"), ("name", "asc")],
        cols=[
            Col("name", "Dish", MenuItem.name), Col("meal", "Meal", MenuItem.meal_type), Col("day", "Day", MenuItem.day_of_week),
            Col("price", "Price", MenuItem.price), Col("cooked", "Cooked", MenuItem.is_cooked),
            Col("active", "On the menu", MenuItem.is_active), Col("updated_at", "Last changed", MenuItem.updated_at, default=False),
        ])


def _handoffs() -> Dataset:
    by = _user("ho_by")
    return Dataset(
        "kitchen_handoffs", "Food bills sent to the clerk", "Kitchen",
        "Each time the kitchen sent a food bill to the clerk, with its totals.",
        base=KitchenBillHandoff,
        joins=[(Booking, Booking.id == KitchenBillHandoff.booking_id), (Guest, Guest.id == KitchenBillHandoff.guest_id),
               (Member, Member.id == KitchenBillHandoff.member_id), (by, by.id == KitchenBillHandoff.sent_by)],
        date_expr=KitchenBillHandoff.sent_at, date_label="Sent on", sort=[("sent_at", "desc")],
        cols=[
            Col("sent_at", "Sent on", KitchenBillHandoff.sent_at),
            Col("for", "For", func.coalesce(Booking.guest_name, Guest.full_name, _member_name(Member))),
            Col("food", "Food", KitchenBillHandoff.food_total), Col("gas", "Gas", KitchenBillHandoff.gas_total),
            Col("misc", "Misc", KitchenBillHandoff.misc_total),
            Col("total", "Total", func.coalesce(KitchenBillHandoff.food_total, 0) + func.coalesce(KitchenBillHandoff.gas_total, 0) + func.coalesce(KitchenBillHandoff.misc_total, 0), type="money"),
            Col("sent_by", "Sent by", by.full_name), Col("note", "Note", KitchenBillHandoff.note, default=False),
        ])


# -------------------------------------------------------------- events ---

def _events() -> Dataset:
    heads = func.max(func.coalesce(Event.headcount, 0), func.coalesce(Event.served_count, 0))
    est = (EventMenuItem.estimated_price * func.iif(EventMenuItem.per_head, heads, EventMenuItem.quantity))
    total_sub = (select(func.coalesce(func.sum(est), 0)).where(EventMenuItem.event_id == Event.id)
                 .correlate(Event).scalar_subquery())
    inv = aliased(Invoice, name="ev_inv")
    return Dataset(
        "events", "Events", "Events",
        "Hall bookings and functions: date, headcount, people served, menu total and bill.",
        base=Event, joins=[(Guest, Guest.id == Event.guest_id), (inv, (inv.event_id == Event.id) & (inv.status != InvoiceStatus.VOID))],
        date_expr=Event.event_date, date_label="Event date", sort=[("event_date", "desc")],
        cols=[
            Col("event_date", "Date", Event.event_date), Col("title", "Event", Event.title),
            Col("organizer", "Organizer", Guest.full_name), Col("hall", "Hall", Event.hall_name),
            Col("headcount", "Booked", Event.headcount), Col("served", "Served", Event.served_count),
            Col("billed_for", "Billed for", heads, type="number"), Col("status", "Status", Event.status),
            Col("billing_type", "Billing", Event.billing_type, default=False),
            Col("menu_total", "Menu total", total_sub, type="money"),
            Col("invoice", "Bill #", inv.invoice_number), Col("invoice_total", "Billed", inv.total_amount),
            Col("actual_cost", "Actual cost", Event.actual_cost, default=False),
            Col("organizer_phone", "Organizer phone", Guest.phone, restricted=True, default=False),
        ])


def _event_menu_lines() -> Dataset:
    heads = func.max(func.coalesce(Event.headcount, 0), func.coalesce(Event.served_count, 0))
    qty = func.iif(EventMenuItem.per_head, heads, EventMenuItem.quantity)
    return Dataset(
        "event_menu_lines", "Event menu lines", "Events",
        "Each dish or extra on an event's menu, per head or fixed, with its line total.",
        base=EventMenuItem, joins=[(Event, Event.id == EventMenuItem.event_id)],
        date_expr=Event.event_date, date_label="Event date", sort=[("event_date", "desc")],
        cols=[
            Col("event_date", "Event date", Event.event_date), Col("event", "Event", Event.title),
            Col("dish", "Dish / item", EventMenuItem.dish_name), Col("per_head", "Per head", EventMenuItem.per_head),
            Col("price", "Price", EventMenuItem.estimated_price), Col("qty", "Billed qty", qty, type="number"),
            Col("line_total", "Line total", EventMenuItem.estimated_price * qty, type="money"),
        ])


def _set_menus() -> Dataset:
    return Dataset(
        "set_menus", "Event set menus", "Events",
        "The ready-made event menus and their dishes.",
        base=EventSetMenuItem, joins=[(EventSetMenu, EventSetMenu.id == EventSetMenuItem.set_menu_id)],
        date_expr=None, sort=[("menu", "asc")],
        cols=[
            Col("menu", "Set menu", EventSetMenu.name), Col("offered", "Offered", EventSetMenu.is_active),
            Col("dish", "Dish", EventSetMenuItem.dish_name), Col("price", "Price per head", EventSetMenuItem.price_per_head),
        ])


# -------------------------------------------------------------- stores ---

def _stock_rows(db, date_from, date_to):
    from backend.services.stock_value import stock_value_by_item
    values = stock_value_by_item(db)
    qty = dict(db.query(StockBatch.item_id, func.sum(StockBatch.quantity)).filter(StockBatch.is_active == True).group_by(StockBatch.item_id).all())  # noqa: E712
    rows = []
    for it in db.query(InventoryItem).filter(InventoryItem.is_active == True).all():  # noqa: E712
        q = float(qty.get(it.id) or 0)
        rows.append({"sku": it.sku, "item": it.name, "category": it.category.name if it.category else None, "unit": it.unit,
                     "on_hand": q, "value": round(values.get(it.id, 0.0), 2), "reorder_level": it.reorder_level,
                     "low": q <= float(it.reorder_level or 0)})
    return rows


def _stock_on_hand() -> Dataset:
    return Dataset(
        "stock_on_hand", "Stock on hand with value", "Stores",
        "Every store item with quantity on hand and its value - the same value shown on Reports and Stores.",
        rows_fn=_stock_rows, date_kind="none", sort=[("item", "asc")],
        cols=[Col("sku", "SKU", type="text"), Col("item", "Item", type="text"), Col("category", "Category", type="text"),
              Col("unit", "Unit", type="text"), Col("on_hand", "On hand", type="number"), Col("value", "Value", type="money"),
              Col("reorder_level", "Reorder level", type="number"), Col("low", "Low stock", type="bool")])


def _stock_batches() -> Dataset:
    return Dataset(
        "stock_batches", "Stock purchases (batches)", "Stores",
        "Each batch received: item, quantity, purchase price, vendor, expiry.",
        base=StockBatch, joins=[(InventoryItem, InventoryItem.id == StockBatch.item_id), (Vendor, Vendor.id == StockBatch.vendor_id),
                                (InventoryCategory, InventoryCategory.id == InventoryItem.category_id)],
        date_expr=StockBatch.received_date, date_label="Received on", sort=[("received", "desc")],
        cols=[
            Col("received", "Received on", StockBatch.received_date), Col("item", "Item", InventoryItem.name),
            Col("category", "Category", InventoryCategory.name, default=False), Col("batch", "Batch #", StockBatch.batch_number, default=False),
            Col("quantity_left", "Qty left", StockBatch.quantity), Col("unit", "Unit", InventoryItem.unit),
            Col("unit_cost", "Unit cost", StockBatch.unit_cost),
            Col("value_left", "Value left", StockBatch.quantity * StockBatch.unit_cost, type="money"),
            Col("vendor", "Vendor", Vendor.name), Col("expiry", "Expiry", StockBatch.expiry_date, default=False),
            Col("bin", "Bin", StockBatch.bin_location, default=False), Col("active", "Active", StockBatch.is_active, default=False),
        ])


def _stock_movements() -> Dataset:
    by = _user("mv_by")
    return Dataset(
        "stock_movements", "Stock movements", "Stores",
        "Every stock in/out movement with its reason.",
        base=StockMovement, joins=[(InventoryItem, InventoryItem.id == StockMovement.item_id), (by, by.id == StockMovement.created_by)],
        date_expr=StockMovement.created_at, date_label="When", sort=[("created_at", "desc")],
        cols=[
            Col("created_at", "When", StockMovement.created_at), Col("item", "Item", InventoryItem.name),
            Col("type", "Movement", StockMovement.movement_type), Col("quantity", "Qty", StockMovement.quantity),
            Col("unit", "Unit", InventoryItem.unit), Col("reference", "Reference", StockMovement.reference_type, default=False),
            Col("notes", "Notes", StockMovement.notes, default=False), Col("by", "By", by.full_name, default=False),
        ])


def _waste() -> Dataset:
    return Dataset(
        "waste", "Waste", "Stores",
        "Food and stock written off, with the reason and its cost.",
        base=WasteLog, joins=[(InventoryItem, InventoryItem.id == WasteLog.item_id)],
        date_expr=WasteLog.created_at, date_label="Logged on", sort=[("created_at", "desc")],
        cols=[
            Col("created_at", "Logged on", WasteLog.created_at), Col("item", "Item", InventoryItem.name),
            Col("quantity", "Qty", WasteLog.quantity), Col("unit", "Unit", InventoryItem.unit),
            Col("category", "Reason", WasteLog.category), Col("cost", "Cost", WasteLog.cost), Col("note", "Note", WasteLog.note, default=False),
        ])


def _stock_counts() -> Dataset:
    return Dataset(
        "stock_counts", "Stock counts", "Stores",
        "Physical stock counts against what the system expected.",
        base=CycleCount, joins=[(InventoryItem, InventoryItem.id == CycleCount.item_id)],
        date_expr=CycleCount.created_at, date_label="Counted on", sort=[("created_at", "desc")],
        cols=[
            Col("created_at", "Counted on", CycleCount.created_at), Col("item", "Item", InventoryItem.name),
            Col("expected", "Expected", CycleCount.expected_quantity), Col("actual", "Counted", CycleCount.actual_quantity),
            Col("variance", "Difference", CycleCount.variance), Col("variance_pct", "Difference %", CycleCount.variance_percentage),
            Col("status", "Status", CycleCount.status), Col("notes", "Notes", CycleCount.notes, default=False),
        ])


def _vendors() -> Dataset:
    return Dataset(
        "vendors", "Vendors", "Stores",
        "Suppliers and their payment terms.",
        base=Vendor, date_expr=None, sort=[("name", "asc")],
        cols=[
            Col("name", "Vendor", Vendor.name), Col("contact", "Contact person", Vendor.contact_person),
            Col("terms", "Payment terms", Vendor.payment_terms), Col("tax_id", "Tax ID", Vendor.tax_id, default=False),
            Col("active", "Active", Vendor.is_active),
            Col("phone", "Phone", Vendor.phone, restricted=True, default=False),
            Col("email", "Email", Vendor.email, restricted=True, default=False),
            Col("address", "Address", Vendor.address, restricted=True, default=False),
        ])


def _expenses() -> Dataset:
    by = _user("exp_by")
    return Dataset(
        "expenses", "Expenses", "Stores",
        "Running expenses entered on the Finance page.",
        base=Expense, joins=[(by, by.id == Expense.created_by)],
        date_expr=Expense.expense_date, date_label="Expense date", sort=[("expense_date", "desc")],
        cols=[
            Col("expense_date", "Date", Expense.expense_date), Col("name", "Expense", Expense.name),
            Col("category", "Category", Expense.category), Col("amount", "Amount", Expense.amount),
            Col("bill_ref", "Bill ref", Expense.bill_reference_no), Col("notes", "Notes", Expense.notes, default=False),
            Col("by", "Entered by", by.full_name, default=False),
        ])


# --------------------------------------------------------------- staff ---

def _attendants() -> Dataset:
    return Dataset(
        "attendants", "Attendants", "Staff",
        "Room attendants, their shift and whether they're on duty.",
        base=Attendant, date_expr=None, sort=[("full_name", "asc")],
        cols=[
            Col("full_name", "Name", Attendant.full_name), Col("shift", "Shift", Attendant.shift),
            Col("active", "Active", Attendant.is_active), Col("on_duty", "On duty now", Attendant.on_duty),
            Col("on_duty_since", "On duty since", Attendant.on_duty_since, default=False),
            Col("phone", "Phone", Attendant.phone, restricted=True, default=False),
            Col("email", "Email", Attendant.email, restricted=True, default=False),
        ])


def _duty_log() -> Dataset:
    return Dataset(
        "duty_log", "Attendant duty log", "Staff",
        "Attendants' clock-in and clock-out times.",
        base=AttendantDutyLog, joins=[(Attendant, Attendant.id == AttendantDutyLog.attendant_id)],
        date_expr=AttendantDutyLog.clock_in, date_label="Clock-in", sort=[("clock_in", "desc")],
        cols=[
            Col("attendant", "Attendant", Attendant.full_name), Col("clock_in", "Clock-in", AttendantDutyLog.clock_in),
            Col("clock_out", "Clock-out", AttendantDutyLog.clock_out), Col("minutes", "Minutes", AttendantDutyLog.duration_minutes),
        ])


# ----------------------------------------------- oversight (restricted) ---

def _audit_log() -> Dataset:
    return Dataset(
        "audit_log", "Audit log", "Oversight",
        "Who did what in the app and when. Needs the Manager's approval.",
        base=AuditLog, restricted=True, date_expr=AuditLog.timestamp, date_label="When", sort=[("timestamp", "desc")],
        cols=[
            Col("timestamp", "When", AuditLog.timestamp), Col("user", "User", AuditLog.user_name),
            Col("action", "Action", AuditLog.action), Col("entity", "Record type", AuditLog.entity_type),
            Col("entity_id", "Record #", AuditLog.entity_id), Col("reason", "Reason", AuditLog.reason),
            Col("department", "Department", AuditLog.department, default=False),
            Col("ip", "IP address", AuditLog.ip_address, restricted=True, default=False),
        ])


def _security_log() -> Dataset:
    return Dataset(
        "security_log", "Security log", "Oversight",
        "Gate and guest security entries. Needs the Manager's approval.",
        base=SecurityLog, restricted=True, date_expr=SecurityLog.timestamp, date_label="When", sort=[("timestamp", "desc")],
        cols=[
            Col("timestamp", "When", SecurityLog.timestamp), Col("type", "Entry", SecurityLog.event_type),
            Col("guest", "Guest", SecurityLog.guest_name), Col("room", "Room", SecurityLog.room_number),
            Col("notes", "Notes", SecurityLog.notes),
        ])


def _incidents() -> Dataset:
    by = _user("inc_by")
    return Dataset(
        "incidents", "Incident reports", "Oversight",
        "Reported incidents and how they were resolved. Needs the Manager's approval.",
        base=IncidentReport, restricted=True, joins=[(by, by.id == IncidentReport.reported_by)],
        date_expr=IncidentReport.created_at, date_label="Reported on", sort=[("created_at", "desc")],
        cols=[
            Col("created_at", "Reported on", IncidentReport.created_at), Col("title", "Incident", IncidentReport.title),
            Col("category", "Category", IncidentReport.category), Col("severity", "Severity", IncidentReport.severity),
            Col("location", "Location", IncidentReport.location), Col("status", "Status", IncidentReport.status),
            Col("description", "Description", IncidentReport.description, default=False),
            Col("resolution", "Resolution", IncidentReport.resolution, default=False),
            Col("resolved_at", "Resolved on", IncidentReport.resolved_at, default=False),
            Col("reported_by", "Reported by", by.full_name),
        ])


def _sms() -> Dataset:
    return Dataset(
        "sms", "SMS messages", "Oversight",
        "Text messages sent to guests. Needs the Manager's approval.",
        base=SmsMessage, restricted=True, joins=[(Booking, Booking.id == SmsMessage.booking_id)],
        date_expr=SmsMessage.created_at, date_label="Created on", sort=[("created_at", "desc")],
        cols=[
            Col("created_at", "Created on", SmsMessage.created_at), Col("reference", "Booking ref", Booking.booking_reference),
            Col("guest", "Guest", Booking.guest_name), Col("status", "Status", SmsMessage.status),
            Col("sent_at", "Sent on", SmsMessage.sent_at, default=False),
            Col("phone", "Phone", SmsMessage.phone, restricted=True, default=False),
            Col("body", "Message", SmsMessage.body, restricted=True, default=False),
        ])


def _users() -> Dataset:
    return Dataset(
        "users", "User accounts", "Oversight",
        "Who has an account, their role and status. Passwords are never exported. Needs the Manager's approval.",
        base=User, restricted=True, joins=[(Role, Role.id == User.role_id)], date_expr=None, sort=[("full_name", "asc")],
        cols=[
            Col("full_name", "Name", User.full_name), Col("username", "Username", User.username),
            Col("role", "Role", Role.name), Col("status", "Status", User.status),
            Col("last_login", "Last sign-in", User.last_login), Col("created_at", "Created on", User.created_at, default=False),
            Col("email", "Email", User.email, restricted=True, default=False),
        ])


# ------------------------------------------------------------ summaries ---

def _month_starts(date_from, date_to):
    from datetime import date
    if date_from is None or date_to is None:
        today = date.today()
        date_to = date_to or today
        date_from = date_from or date(date_to.year, 1, 1)
    y, m = date_from.year, date_from.month
    while (y, m) <= (date_to.year, date_to.month):
        yield date(y, m, 1), (date(y + (m == 12), m % 12 + 1, 1))
        y, m = y + (m == 12), m % 12 + 1


def _income_rows(db, date_from, date_to):
    from backend.services.income import period_cost, period_income
    rows = []
    for start, end in _month_starts(date_from, date_to):
        inc, cost = period_income(db, start, end), period_cost(db, start, end)
        rows.append({"month": start.strftime("%Y-%m"), "room": inc["room"], "mess": inc["mess"], "other": inc["other"],
                     "members": inc["members"], "income": inc["total"], "procurement": cost["procurement"],
                     "waste": cost["waste"], "expenses": cost["expenses"], "cost": cost["total"],
                     "net": round(inc["total"] - cost["total"], 2)})
    return rows


def _income_by_month() -> Dataset:
    return Dataset(
        "income_by_month", "Income & cost by month", "Summaries",
        "Billed income (rooms, mess, other, members) against purchases, waste and expenses - same figures as Finance.",
        rows_fn=_income_rows, date_kind="date", date_label="Months", sort=[("month", "asc")],
        cols=[Col("month", "Month", type="text"), Col("room", "Room income", type="money"), Col("mess", "Mess income", type="money"),
              Col("other", "Other income", type="money"), Col("members", "Of which members", type="money", default=False),
              Col("income", "Total income", type="money"), Col("procurement", "Purchases", type="money"),
              Col("waste", "Waste", type="money"), Col("expenses", "Expenses", type="money"),
              Col("cost", "Total cost", type="money"), Col("net", "Net", type="money")])


def _owes_rows(db, date_from, date_to):
    from backend.services.income import receivables_aging
    data = receivables_aging(db, oldest_limit=100000)
    return [{"name": a["name"], "kind": "Member" if a["kind"] == "member" else "Guest", "amount": a["amount"],
             "bills": a["bills"], "oldest_days": a["oldest_days"]} for a in data["oldest"]]


def _who_owes() -> Dataset:
    return Dataset(
        "who_owes", "Who owes what", "Summaries",
        "Everyone with money still owed - guests and members - with how long the oldest bill has been waiting.",
        rows_fn=_owes_rows, date_kind="none", sort=[("amount", "desc")],
        cols=[Col("name", "Customer", type="text"), Col("kind", "Type", type="enum", options=["Guest", "Member"]),
              Col("amount", "Owed", type="money"), Col("bills", "Bills", type="number"),
              Col("oldest_days", "Oldest bill (days)", type="number")])


def _collection_rows(db, date_from, date_to):
    from datetime import datetime, timedelta
    lo = datetime.combine(date_from, datetime.min.time()) if date_from else None
    hi = datetime.combine(date_to, datetime.min.time()) + timedelta(days=1) if date_to else None
    out: dict = {}
    for model, kind in ((InvoicePayment, "Guest bills"), (MessBillPayment, "Member bills")):
        q = db.query(func.date(model.created_at), model.method, func.sum(model.amount), func.count(model.id),
                     func.sum(func.coalesce(model.ag_branch_fee, 0)))
        if lo:
            q = q.filter(model.created_at >= lo)
        if hi:
            q = q.filter(model.created_at < hi)
        for day, method, amount, n, fee in q.group_by(func.date(model.created_at), model.method).all():
            r = out.setdefault((day, method or "Unknown", kind), {"date": day, "method": method or "Unknown", "from": kind,
                                                                   "amount": 0.0, "payments": 0, "ag_fee": 0.0})
            r["amount"] += float(amount or 0)
            r["payments"] += n
            r["ag_fee"] += float(fee or 0)
    from datetime import date as _d
    rows = list(out.values())
    for r in rows:
        r["date"] = _d.fromisoformat(r["date"]) if isinstance(r["date"], str) else r["date"]
        r["amount"], r["ag_fee"] = round(r["amount"], 2), round(r["ag_fee"], 2)
    return rows


def _collections() -> Dataset:
    return Dataset(
        "collections", "Collections by day and method", "Summaries",
        "Money received each day, split by method and by guest or member bills.",
        rows_fn=_collection_rows, date_kind="date", date_label="Received on", sort=[("date", "desc")],
        cols=[Col("date", "Date", type="date"), Col("method", "Method", type="text"), Col("from", "From", type="enum", options=["Guest bills", "Member bills"]),
              Col("amount", "Amount", type="money"), Col("payments", "Payments", type="number"), Col("ag_fee", "AG Branch fee", type="money", default=False)])


# ------------------------------------------------------------------------

_BUILDERS = [
    _bills, _bill_lines, _payments, _receipts, _credits, _bill_corrections, _ag_branch,
    _member_bills, _member_bill_charges, _member_bill_payments, _guest_meal_charges, _members, _member_leaves,
    _bookings, _booking_charges, _guest_movements, _guests, _rooms, _rate_cards,
    _kitchen_orders, _meal_attendance, _gas_charges, _menu, _handoffs,
    _events, _event_menu_lines, _set_menus,
    _stock_on_hand, _stock_batches, _stock_movements, _waste, _stock_counts, _vendors, _expenses,
    _attendants, _duty_log,
    _income_by_month, _who_owes, _collections,
    _audit_log, _security_log, _incidents, _sms, _users,
]

DATASETS: dict[str, Dataset] = {}
for _b in _BUILDERS:
    _d = _b()
    assert _d.key not in DATASETS, _d.key
    DATASETS[_d.key] = _d

CATEGORY_ORDER = ["Room & guest bills", "Member mess", "Stays", "Kitchen", "Events", "Stores", "Staff", "Summaries", "Oversight"]

# Never exported, whatever the dataset - a guard the engine re-checks.
NEVER_EXPORT = {"hashed_password", "login_attempts", "locked_until", "preferences", "before_state", "after_state",
                "photo_file_name", "attachment_path"}

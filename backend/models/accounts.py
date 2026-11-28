"""Customer accounts domain: the money side that sits across BOTH billing
pipelines (guest Invoice and member MessBill) - payment receipts that group
a split-mode settlement, each customer's advance-credit ledger, and the
Clerk's reusable bill templates.

A customer is either a persistent Guest identity (guest_id) or a Member
(member_id) - exactly one is set on every row that carries an owner."""
from datetime import datetime
from sqlalchemy import Column, Integer, String, DateTime, Text, ForeignKey, Numeric, Boolean, Index
from sqlalchemy.orm import relationship
from backend.database import Base


class PaymentReceipt(Base):
    """One visit to the counter: the customer handed over money (possibly
    part cash, part online, part bank) and/or used advance credit, and it
    was allocated across one or more bills, with anything left over parked
    as advance credit. The InvoicePayment/MessBillPayment/CustomerCredit rows
    it produced all point back here via receipt_id, so a single printed
    receipt can list every mode and every bill it covered."""
    __tablename__ = "payment_receipts"

    id = Column(Integer, primary_key=True)
    receipt_number = Column(String(50), nullable=False, unique=True)
    guest_id = Column(Integer, ForeignKey("guests.id"), nullable=True)
    member_id = Column(Integer, ForeignKey("members.id"), nullable=True)
    # Snapshot for printing - a walk-in whose booking never got a Guest
    # identity still gets a named receipt.
    customer_name = Column(String(200), nullable=False)
    cash_received = Column(Numeric(12, 2), nullable=False, default=0)   # sum of the money modes (cash+online+bank)
    credit_used = Column(Numeric(12, 2), nullable=False, default=0)     # existing advance credit applied
    applied_to_bills = Column(Numeric(12, 2), nullable=False, default=0)
    added_to_credit = Column(Numeric(12, 2), nullable=False, default=0)  # leftover parked as advance
    # Account position right after this settlement - snapshotted so a
    # reprinted receipt still shows what was true on the day.
    outstanding_after = Column(Numeric(12, 2), nullable=True)
    credit_after = Column(Numeric(12, 2), nullable=True)
    notes = Column(Text)
    received_by = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime, default=datetime.utcnow)

    guest = relationship("Guest")
    member = relationship("Member")

    __table_args__ = (
        Index("idx_receipt_guest", "guest_id"),
        Index("idx_receipt_member", "member_id"),
    )


class CustomerCredit(Base):
    """Advance-credit ledger. Positive rows add credit, negative rows use it;
    the balance is the plain sum. entry_type:
      deposit  - real money received with no bill to pay yet (an advance, or
                 the leftover of a settlement). Counts as cash collected.
      applied  - credit consumed against a bill (negative). NOT cash - the
                 matching bill payment row uses method 'Advance Credit' and
                 is excluded from collections, so money is never counted twice.
      transfer - an overpayment moved into credit after a bill was edited
                 down below what was already paid. Not new cash either."""
    __tablename__ = "customer_credits"

    id = Column(Integer, primary_key=True)
    guest_id = Column(Integer, ForeignKey("guests.id"), nullable=True)
    member_id = Column(Integer, ForeignKey("members.id"), nullable=True)
    entry_type = Column(String(20), nullable=False)  # deposit | applied | transfer
    amount = Column(Numeric(12, 2), nullable=False)
    method = Column(String(50), nullable=True)
    voucher_number = Column(String(50), nullable=True)
    ag_branch_fee = Column(Numeric(10, 2), nullable=True)
    receipt_id = Column(Integer, ForeignKey("payment_receipts.id"), nullable=True)
    invoice_id = Column(Integer, ForeignKey("invoices.id"), nullable=True)
    mess_bill_id = Column(Integer, ForeignKey("mess_bills.id"), nullable=True)
    notes = Column(Text)
    created_by = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime, default=datetime.utcnow)

    __table_args__ = (
        Index("idx_credit_guest", "guest_id"),
        Index("idx_credit_member", "member_id"),
    )


class BillTemplate(Base):
    """A Clerk-defined bill layout: which paper-form heads appear, in what
    order, with optional default amounts (e.g. Mess Subscription Rs 500 for
    every officer member). customer_type picks which kind of customer it is
    the default for - see CUSTOMER_TYPES in routers/accounts.py. rows is a
    JSON list of {"label": str, "default_amount": float}."""
    __tablename__ = "bill_templates"

    id = Column(Integer, primary_key=True)
    name = Column(String(120), nullable=False)
    customer_type = Column(String(40), nullable=False, default="any")
    rows = Column(Text, nullable=False, default="[]")
    is_default = Column(Boolean, default=False)
    is_active = Column(Boolean, default=True)
    created_by = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

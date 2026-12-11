"""Shared money rules for both billing pipelines (guest Invoice, member
MessBill) and the customer-accounts ledger - kept in one place so the AG
Branch fee and "what counts as cash collected" can't drift between them."""
from sqlalchemy.orm import Session
from backend.services.mess_billing_calc import get_setting_float

PAYMENT_METHOD_ONLINE = "Online/AG Branch"
PAYMENT_METHOD_BANK = "Bank Transfer"
PAYMENT_METHOD_CASH = "Cash Deposit"
MONEY_METHODS = (PAYMENT_METHOD_CASH, PAYMENT_METHOD_ONLINE, PAYMENT_METHOD_BANK)
# A bill payment made out of the customer's existing advance credit - the
# cash was already counted when the advance was deposited, so rows with this
# method are excluded from every "collections" figure.
PAYMENT_METHOD_CREDIT = "Advance Credit"


def ag_branch_pct(db: Session) -> float:
    return get_setting_float(db, "ag_branch_fee_percentage", 10)


def ag_branch_fee(db: Session, method: str | None, amount: float) -> float | None:
    """AG Branch keeps a percentage of ONLY the online portion of a payment -
    a split cash+online settlement is charged on its online row alone.
    None for every non-online row."""
    if method != PAYMENT_METHOD_ONLINE:
        return None
    return round(float(amount) * ag_branch_pct(db) / 100, 2)

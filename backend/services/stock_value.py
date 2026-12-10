"""The one definition of "stock value" used everywhere in the app.

Stock on the shelf is valued at what was actually paid for it: each active
batch's quantity x that batch's own unit cost. This is the same basis the
Finance page uses for procurement cost (services/income.py), so a month's
purchases, its consumption and its closing stock all reconcile.

A batch with no cost recorded (e.g. opening stock typed in without a price)
falls back to the item's latest known purchase price, so it isn't silently
valued at zero.

Before this module, the Reports KPI valued batches at their own cost while
Stores, the Inventory dashboard and the dashboard Stores card valued all stock
at the latest purchase price - the same stores showed two different totals.
"""
from sqlalchemy.orm import Session

from backend.models import StockBatch


def stock_value_by_item(db: Session) -> dict[int, float]:
    """Value of the stock on hand per inventory item id (items with no active
    stock are absent)."""
    batches = (
        db.query(StockBatch.item_id, StockBatch.quantity, StockBatch.unit_cost, StockBatch.created_at)
        .filter(StockBatch.is_active == True)  # noqa: E712
        .all()
    )
    # Latest known purchase price per item, for batches recorded without one.
    latest: dict[int, tuple] = {}
    for b in batches:
        cost = float(b.unit_cost or 0)
        if cost > 0 and (b.item_id not in latest or (b.created_at and latest[b.item_id][0] and b.created_at > latest[b.item_id][0])):
            latest[b.item_id] = (b.created_at, cost)

    values: dict[int, float] = {}
    for b in batches:
        qty = float(b.quantity or 0)
        if not qty:
            continue
        cost = float(b.unit_cost or 0) or (latest.get(b.item_id, (None, 0.0))[1])
        values[b.item_id] = values.get(b.item_id, 0.0) + qty * cost
    return values


def total_stock_value(db: Session) -> float:
    return round(sum(stock_value_by_item(db).values()), 2)

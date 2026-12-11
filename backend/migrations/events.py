"""Events domain migrations."""
from sqlalchemy import text
from backend.logging_config import get_logger

logger = get_logger("app")


def _migrate_events_actual_cost(engine):
    # Clerk-logged actual spend on an event, additive alongside the existing
    # estimated-price-based menu total - see backend/models/events.py.
    with engine.connect() as conn:
        cols = conn.execute(text("PRAGMA table_info(events)")).fetchall()
        if not cols:
            return
        if "actual_cost" not in {c[1] for c in cols}:
            conn.execute(text("ALTER TABLE events ADD COLUMN actual_cost NUMERIC(10, 2)"))
            conn.commit()
            logger.info("migration: added events.actual_cost")


def _migrate_events_served_and_per_head(engine):
    # Billing by people served: events.served_count, and per-head menu lines
    # (event_menu_items.per_head). Existing lines default to fixed (0) so
    # bills already worked out never change - see backend/models/events.py.
    with engine.connect() as conn:
        ev_cols = {c[1] for c in conn.execute(text("PRAGMA table_info(events)")).fetchall()}
        if ev_cols and "served_count" not in ev_cols:
            conn.execute(text("ALTER TABLE events ADD COLUMN served_count INTEGER"))
            logger.info("migration: added events.served_count")
        mi_cols = {c[1] for c in conn.execute(text("PRAGMA table_info(event_menu_items)")).fetchall()}
        if mi_cols and "per_head" not in mi_cols:
            conn.execute(text("ALTER TABLE event_menu_items ADD COLUMN per_head BOOLEAN NOT NULL DEFAULT 0"))
            logger.info("migration: added event_menu_items.per_head")
            # One-time, only as the column is added: the old menu form
            # defaulted every dish's quantity to the booked headcount, so a
            # line with quantity == headcount on an event not yet invoiced is
            # really a per-head dish - convert it so it bills people served.
            # Invoiced events keep their lines exactly (their bills exist).
            res = conn.execute(text(
                "UPDATE event_menu_items SET per_head = 1 WHERE id IN ("
                " SELECT mi.id FROM event_menu_items mi JOIN events e ON e.id = mi.event_id"
                " WHERE mi.quantity = e.headcount AND NOT EXISTS ("
                "  SELECT 1 FROM invoices i WHERE i.event_id = e.id AND i.status != 'VOID'))"))
            logger.info("migration: %s existing event dishes marked per-head", res.rowcount)
        conn.commit()


MIGRATIONS = [_migrate_events_actual_cost, _migrate_events_served_and_per_head]

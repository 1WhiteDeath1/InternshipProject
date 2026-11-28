"""Kitchen domain migrations."""
from sqlalchemy import text
from backend.logging_config import get_logger

logger = get_logger("app")


def _migrate_kitchen_orders(engine):
    # Additive columns letting a kitchen order remember which booking-day/meal it
    # was auto-generated from, so "Generate Production Orders" stays idempotent.
    # Plain ALTER TABLE ADD COLUMN - safe, no constraint change or rebuild needed.
    with engine.connect() as conn:
        cols = conn.execute(text("PRAGMA table_info(kitchen_orders)")).fetchall()
        if not cols:
            return  # table doesn't exist yet - create_all() will make it correctly
        col_names = {c[1] for c in cols}
        for name, ddl_type in (("meal_date", "DATE"), ("meal_type", "VARCHAR(20)"), ("source", "VARCHAR(20)")):
            if name not in col_names:
                conn.execute(text(f"ALTER TABLE kitchen_orders ADD COLUMN {name} {ddl_type}"))
                logger.info("migration: added kitchen_orders.%s", name)
        conn.commit()


def _migrate_kitchen_orders_ala_carte(engine):
    # Additive columns for the custom a la carte order lifecycle (Pending ->
    # Cooking -> Completed/Late with a timer and consumer attribution). All
    # nullable - plain ALTER TABLE ADD COLUMN, no rebuild needed.
    with engine.connect() as conn:
        cols = conn.execute(text("PRAGMA table_info(kitchen_orders)")).fetchall()
        if not cols:
            return  # table doesn't exist yet - create_all() will make it correctly
        col_names = {c[1] for c in cols}
        additions = (
            ("is_ala_carte", "BOOLEAN"),
            ("consumer_type", "VARCHAR(20)"),
            ("member_id", "INTEGER REFERENCES members(id)"),
            ("booking_id", "INTEGER REFERENCES bookings(id)"),
            ("sla_minutes", "INTEGER"),
            ("due_at", "DATETIME"),
            ("cooking_started_at", "DATETIME"),
            ("escalated_at", "DATETIME"),
            ("invoiced_at", "DATETIME"),
        )
        for name, ddl_type in additions:
            if name not in col_names:
                conn.execute(text(f"ALTER TABLE kitchen_orders ADD COLUMN {name} {ddl_type}"))
                logger.info("migration: added kitchen_orders.%s", name)
        conn.commit()


def _migrate_kitchen_orders_gas_amount(engine):
    # Per-dish gas charge, replacing the old date+meal-wide MealGasCharge
    # table (left in place, unused, per this app's no-drop migration policy).
    with engine.connect() as conn:
        cols = conn.execute(text("PRAGMA table_info(kitchen_orders)")).fetchall()
        if not cols:
            return
        if "gas_amount" not in {c[1] for c in cols}:
            conn.execute(text("ALTER TABLE kitchen_orders ADD COLUMN gas_amount NUMERIC(12, 2)"))
            conn.commit()
            logger.info("migration: added kitchen_orders.gas_amount")


def _migrate_kitchen_orders_price_override(engine):
    # Per-dish food price override, same shape/lifecycle as gas_amount above.
    with engine.connect() as conn:
        cols = conn.execute(text("PRAGMA table_info(kitchen_orders)")).fetchall()
        if not cols:
            return
        if "price_override" not in {c[1] for c in cols}:
            conn.execute(text("ALTER TABLE kitchen_orders ADD COLUMN price_override NUMERIC(12, 2)"))
            conn.commit()
            logger.info("migration: added kitchen_orders.price_override")


def _migrate_kitchen_order_desk(engine):
    # Order desk rework: cooked flag on menu items (gas is only charged on
    # cooked food), and per-order custom name / cooked / frozen price /
    # walk-in guest on kitchen orders. All additive.
    with engine.connect() as conn:
        for table, col, ddl in (
            ("menu_items", "is_cooked", "BOOLEAN DEFAULT 1"),
            ("kitchen_orders", "custom_name", "VARCHAR(200)"),
            ("kitchen_orders", "is_cooked", "BOOLEAN"),
            ("kitchen_orders", "unit_price", "NUMERIC(12, 2)"),
            ("kitchen_orders", "guest_id", "INTEGER REFERENCES guests(id)"),
        ):
            cols = conn.execute(text(f"PRAGMA table_info({table})")).fetchall()
            if cols and col not in {c[1] for c in cols}:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}"))
                logger.info(f"migration: added {table}.{col}")
        conn.commit()


def _migrate_kitchen_rates_v2(engine):
    # Mess policy (2026-11): gas is 10% of cooked food. Applied once - a
    # marker setting stops it overwriting a rate the NCO changes later.
    with engine.connect() as conn:
        if not conn.execute(text("SELECT name FROM sqlite_master WHERE type='table' AND name='system_settings'")).fetchall():
            return
        if conn.execute(text("SELECT 1 FROM system_settings WHERE key='kitchen_rates_v2_applied'")).fetchall():
            return
        if conn.execute(text("SELECT name FROM sqlite_master WHERE type='table' AND name='gas_charge_rate'")).fetchall():
            row = conn.execute(text("SELECT id FROM gas_charge_rate LIMIT 1")).fetchall()
            if row:
                conn.execute(text("UPDATE gas_charge_rate SET percentage=10"))
            else:
                conn.execute(text("INSERT INTO gas_charge_rate (percentage) VALUES (10)"))
        conn.execute(text("INSERT INTO system_settings (key, value) VALUES ('kitchen_rates_v2_applied', '1')"))
        conn.commit()
        logger.info("migration: gas rate set to 10% (kitchen rates v2)")


MIGRATIONS = [
    _migrate_kitchen_orders,
    _migrate_kitchen_orders_ala_carte,
    _migrate_kitchen_orders_gas_amount,
    _migrate_kitchen_orders_price_override,
    _migrate_kitchen_order_desk,
    _migrate_kitchen_rates_v2,
]

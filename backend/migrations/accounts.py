"""Customer accounts domain migrations."""
from sqlalchemy import text
from backend.logging_config import get_logger

logger = get_logger("app")


def _migrate_receipts_position_snapshot(engine):
    # Account position snapshotted on each receipt at settlement time.
    with engine.connect() as conn:
        cols = conn.execute(text("PRAGMA table_info(payment_receipts)")).fetchall()
        if not cols:
            return
        names = {c[1] for c in cols}
        for col in ("outstanding_after", "credit_after"):
            if col not in names:
                conn.execute(text(f"ALTER TABLE payment_receipts ADD COLUMN {col} NUMERIC(12, 2)"))
                logger.info(f"migration: added payment_receipts.{col}")
        conn.commit()


MIGRATIONS = [_migrate_receipts_position_snapshot]

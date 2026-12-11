"""Shared time-frame filter for list endpoints (the front end's
DateRangeFilter sends ?date_from=yyyy-mm-dd&date_to=yyyy-mm-dd, both
inclusive and both optional)."""
from datetime import date, datetime, time, timedelta
from typing import Optional


def filter_datetime(query, column, date_from: Optional[date], date_to: Optional[date]):
    """Rows whose datetime `column` falls on a day in the range."""
    if date_from:
        query = query.filter(column >= datetime.combine(date_from, time.min))
    if date_to:
        query = query.filter(column < datetime.combine(date_to + timedelta(days=1), time.min))
    return query


def filter_span(query, start_col, end_col, date_from: Optional[date], date_to: Optional[date]):
    """Rows whose [start, end] span overlaps the range (stays, events)."""
    if date_from:
        query = query.filter(end_col >= date_from)
    if date_to:
        query = query.filter(start_col <= date_to)
    return query

"""Data Export engine: turns an export spec into rows, then into an Excel
or CSV file. Only reads - never writes to any table.

A spec (validated by backend/schemas/data_exports.py ExportSpec):
    {dataset, columns[], filters[{column, op, value}], date_preset,
     date_from, date_to, sort[{column, dir}], summarize_by, totals}

Everything is checked against the registry (registry.py), so a spec can
only ever name columns that are on the allowlist.
"""
from __future__ import annotations

import csv
import enum
import hashlib
import io
import json
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from sqlalchemy import Enum as SAEnum, and_, func, or_, select
from sqlalchemy.orm import Session

from backend.services.exports.registry import DATASETS, NEVER_EXPORT, Col, Dataset

ROW_CAP = 200_000
PREVIEW_ROWS = 50
MASK = "•••••"

OPS_BY_TYPE = {
    "text": {"contains", "eq", "empty", "not_empty"},
    "enum": {"in", "empty", "not_empty"},
    "money": {"eq", "gte", "lte", "between", "empty", "not_empty"},
    "number": {"eq", "gte", "lte", "between", "empty", "not_empty"},
    "date": {"on", "gte", "lte", "between", "empty", "not_empty"},
    "datetime": {"on", "gte", "lte", "between", "empty", "not_empty"},
    "bool": {"is_true", "is_false"},
}
DATE_PRESETS = ("all", "today", "this_month", "last_month", "last_30", "this_year", "last_year", "custom")


class ExportError(Exception):
    """A spec that can't be run - shown to the user as-is (HTTP 422)."""


# ------------------------------------------------------------ the spec ---

def resolve_range(spec: dict, today: date | None = None) -> tuple[date | None, date | None]:
    """Concrete [from, to] (inclusive) for the spec's date preset."""
    today = today or date.today()
    p = spec.get("date_preset") or "all"
    if p == "today":
        return today, today
    if p == "this_month":
        return today.replace(day=1), today
    if p == "last_month":
        end = today.replace(day=1) - timedelta(days=1)
        return end.replace(day=1), end
    if p == "last_30":
        return today - timedelta(days=29), today
    if p == "this_year":
        return date(today.year, 1, 1), today
    if p == "last_year":
        return date(today.year - 1, 1, 1), date(today.year - 1, 12, 31)
    if p == "custom":
        f, t = spec.get("date_from"), spec.get("date_to")
        f = date.fromisoformat(f) if isinstance(f, str) and f else f
        t = date.fromisoformat(t) if isinstance(t, str) and t else t
        if f and t and f > t:
            raise ExportError("The start date is after the end date")
        return f or None, t or None
    return None, None


def validate(spec: dict) -> tuple[Dataset, list[Col]]:
    ds = DATASETS.get(spec.get("dataset") or "")
    if not ds:
        raise ExportError("Unknown dataset")
    names = spec.get("columns") or []
    if not names:
        raise ExportError("Pick at least one column")
    if len(set(names)) != len(names):
        raise ExportError("A column is listed twice")
    cols = []
    for n in names:
        if n in NEVER_EXPORT or n not in ds.by_key:
            raise ExportError(f"Unknown column: {n}")
        cols.append(ds.by_key[n])
    for f in spec.get("filters") or []:
        c = ds.by_key.get(f.get("column"))
        if not c:
            raise ExportError(f"Unknown filter column: {f.get('column')}")
        if f.get("op") not in OPS_BY_TYPE[c.type]:
            raise ExportError(f"'{c.label}' can't be filtered with '{f.get('op')}'")
        _check_value(c, f.get("op"), f.get("value"))
    for s in spec.get("sort") or []:
        if s.get("column") not in ds.by_key:
            raise ExportError(f"Unknown sort column: {s.get('column')}")
    g = spec.get("summarize_by")
    if g and g not in ds.by_key:
        raise ExportError(f"Unknown summarize column: {g}")
    if (spec.get("date_preset") or "all") not in DATE_PRESETS:
        raise ExportError("Unknown date range")
    if ds.date_kind == "none" and (spec.get("date_preset") or "all") != "all":
        spec["date_preset"] = "all"   # undated data (members, rooms...): the range doesn't apply
    try:
        resolve_range(spec)
    except ValueError:
        raise ExportError("A date isn't valid")
    return ds, cols


def _check_value(c: Col, op: str, v: Any) -> None:
    if op in ("empty", "not_empty", "is_true", "is_false"):
        return
    if op == "in":
        if not isinstance(v, list) or not v:
            raise ExportError(f"Pick at least one value for '{c.label}'")
        bad = [x for x in v if c.options and x not in c.options]
        if bad:
            raise ExportError(f"'{bad[0]}' isn't a value of '{c.label}'")
        return
    if op == "between":
        if not isinstance(v, list) or len(v) != 2:
            raise ExportError(f"'{c.label}' between needs two values")
        for x in v:
            _coerce(c, x)
        return
    _coerce(c, v)


def _coerce(c: Col, v: Any):
    try:
        if c.type in ("money", "number"):
            return float(v)
        if c.type in ("date", "datetime"):
            return v if isinstance(v, date) else date.fromisoformat(str(v))
        if v is None or str(v) == "":
            raise ValueError
        return str(v)
    except (TypeError, ValueError):
        raise ExportError(f"'{v}' isn't a valid value for '{c.label}'")


def restricted_used(ds: Dataset, spec: dict) -> list[str]:
    """Labels of the restricted things this spec touches - chosen columns,
    and columns it filters, sorts or summarizes by (filtering on a phone
    number reveals phone numbers). A restricted dataset counts as a whole."""
    used = []
    if ds.restricted:
        used.append(f"{ds.label} (whole dataset)")
    keys = list(spec.get("columns") or [])
    keys += [f.get("column") for f in spec.get("filters") or []]
    keys += [s.get("column") for s in spec.get("sort") or []]
    if spec.get("summarize_by"):
        keys.append(spec["summarize_by"])
    for k in dict.fromkeys(keys):
        c = ds.by_key.get(k)
        if c and c.restricted:
            used.append(c.label)
    return used


def probes_restricted(ds: Dataset, spec: dict) -> bool:
    """True when the rows or the count themselves would reveal restricted
    values: filtering, sorting or grouping by a restricted column (e.g.
    "CNIC contains 35202" shows whose CNIC that is), or any filter on a
    restricted dataset. Masking the cells isn't enough then - someone
    without approval gets neither rows nor a count."""
    keys = [f.get("column") for f in spec.get("filters") or []]
    keys += [s.get("column") for s in spec.get("sort") or []]
    if spec.get("summarize_by"):
        keys.append(spec["summarize_by"])
    if ds.restricted and spec.get("filters"):
        return True
    return any(ds.by_key[k].restricted for k in keys if k in ds.by_key)


def canonical(spec: dict, today: date | None = None) -> dict:
    """The spec with its date range pinned to real dates - what an approval
    covers. Any change to columns, filters, sort or dates changes the hash."""
    f, t = resolve_range(spec, today)
    return {
        "dataset": spec["dataset"], "columns": list(spec["columns"]),
        "filters": [{"column": x["column"], "op": x["op"], "value": x.get("value")} for x in spec.get("filters") or []],
        "date_preset": "custom" if (f or t) else "all",
        "date_from": f.isoformat() if f else None, "date_to": t.isoformat() if t else None,
        "sort": [{"column": x["column"], "dir": x.get("dir", "asc")} for x in spec.get("sort") or []],
        "summarize_by": spec.get("summarize_by") or None, "totals": bool(spec.get("totals", True)),
    }


def spec_hash(spec: dict) -> str:
    return hashlib.sha256(json.dumps(spec, sort_keys=True, default=str).encode()).hexdigest()


# --------------------------------------------------------------- query ---

def _sql_value(c: Col, v):
    """A filter value in the form the column compares against."""
    if c.type == "enum":
        enum_cls = getattr(getattr(c.expr, "type", None), "enum_class", None)
        if enum_cls:
            return [enum_cls(x) for x in v]
        return list(v)
    return _coerce(c, v)


def _sql_condition(c: Col, op: str, v):
    e = c.expr
    if op == "empty":
        return or_(e.is_(None), e == "") if c.type == "text" else e.is_(None)
    if op == "not_empty":
        return and_(e.isnot(None), e != "") if c.type == "text" else e.isnot(None)
    if op == "is_true":
        return e == True  # noqa: E712
    if op == "is_false":
        return or_(e == False, e.is_(None))  # noqa: E712
    if op == "in":
        return e.in_(_sql_value(c, v))
    if op == "contains":
        return func.lower(e).contains(str(v).lower())
    if c.type in ("date", "datetime"):
        if op == "between":
            lo, hi = _coerce(c, v[0]), _coerce(c, v[1])
        else:
            lo = hi = _coerce(c, v)
        if c.type == "datetime":
            lo_v, hi_v = datetime.combine(lo, datetime.min.time()), datetime.combine(hi, datetime.min.time()) + timedelta(days=1)
            if op == "gte":
                return e >= lo_v
            if op == "lte":
                return e < hi_v
            return and_(e >= lo_v, e < hi_v)
        if op == "gte":
            return e >= lo
        if op == "lte":
            return e <= hi
        return and_(e >= lo, e <= hi)
    if op == "between":
        return and_(e >= _coerce(c, v[0]), e <= _coerce(c, v[1]))
    val = _coerce(c, v)
    return {"eq": e == val, "gte": e >= val, "lte": e <= val}[op]


def _date_condition(ds: Dataset, f: date | None, t: date | None):
    conds = []
    e = ds.date_expr
    if ds.date_kind == "datetime":
        if f:
            conds.append(e >= datetime.combine(f, datetime.min.time()))
        if t:
            conds.append(e < datetime.combine(t, datetime.min.time()) + timedelta(days=1))
    else:
        if f:
            conds.append(e >= f)
        if t:
            conds.append(e <= t)
    return conds


def _sql_statement(ds: Dataset, spec: dict, cols: list[Col]):
    g = ds.by_key.get(spec.get("summarize_by") or "")
    if g:
        sums = [c for c in cols if c.type in ("money", "number") and c.key != g.key]
        stmt = select(g.expr.label("g"), func.count().label("n"), *[func.sum(c.expr).label(c.key) for c in sums])
    else:
        stmt = select(*[c.expr.label(c.key) for c in cols])
    stmt = stmt.select_from(ds.base)
    for target, on in ds.joins:
        stmt = stmt.outerjoin(target, on)
    f, t = resolve_range(spec)
    conds = _date_condition(ds, f, t) if ds.date_expr is not None else []
    for flt in spec.get("filters") or []:
        conds.append(_sql_condition(ds.by_key[flt["column"]], flt["op"], flt.get("value")))
    if conds:
        stmt = stmt.where(and_(*conds))
    if g:
        return stmt.group_by(g.expr).order_by(g.expr), [g] + sums
    order = spec.get("sort") or [{"column": k, "dir": d} for k, d in ds.sort]
    for s in order:
        c = ds.by_key.get(s["column"])
        if c is not None:
            stmt = stmt.order_by(c.expr.desc() if s.get("dir") == "desc" else c.expr.asc())
    return stmt, cols


def _py_match(c: Col, op: str, want, have) -> bool:
    if op == "empty":
        return have is None or have == ""
    if op == "not_empty":
        return not (have is None or have == "")
    if op == "is_true":
        return bool(have)
    if op == "is_false":
        return not have
    if have is None:
        return False
    if op == "in":
        return _plain(have) in want
    if op == "contains":
        return str(want).lower() in str(have).lower()
    if c.type in ("date", "datetime"):
        d = have.date() if isinstance(have, datetime) else (date.fromisoformat(have[:10]) if isinstance(have, str) else have)
        if op == "between":
            return _coerce(c, want[0]) <= d <= _coerce(c, want[1])
        w = _coerce(c, want)
        return {"on": d == w, "gte": d >= w, "lte": d <= w}[op]
    if op == "between":
        return _coerce(c, want[0]) <= float(have) <= _coerce(c, want[1])
    w = _coerce(c, want)
    h = float(have) if c.type in ("money", "number") else str(have)
    return {"eq": h == w, "gte": h >= w, "lte": h <= w}[op]


def _py_rows(db: Session, ds: Dataset, spec: dict, cols: list[Col]):
    f, t = resolve_range(spec)
    rows = ds.rows_fn(db, f, t)
    for flt in spec.get("filters") or []:
        c = ds.by_key[flt["column"]]
        rows = [r for r in rows if _py_match(c, flt["op"], flt.get("value"), r.get(c.key))]
    g = ds.by_key.get(spec.get("summarize_by") or "")
    if g:
        sums = [c for c in cols if c.type in ("money", "number") and c.key != g.key]
        groups: dict = {}
        for r in rows:
            k = _plain(r.get(g.key))
            acc = groups.setdefault(k, [k, 0] + [0.0] * len(sums))
            acc[1] += 1
            for i, c in enumerate(sums):
                acc[2 + i] += float(r.get(c.key) or 0)
        out = sorted(groups.values(), key=lambda a: (a[0] is None, str(a[0])))
        return [tuple(a) for a in out], [g] + sums
    for s in reversed(spec.get("sort") or [{"column": k, "dir": d} for k, d in ds.sort]):
        k = s["column"]
        rows.sort(key=lambda r: (r.get(k) is None, r.get(k) if r.get(k) is not None else 0), reverse=s.get("dir") == "desc")
    return [tuple(r.get(c.key) for c in cols) for r in rows], cols


def fetch(db: Session, spec: dict, limit: int | None = None) -> tuple[list[Col], list[tuple], int]:
    """(output columns, rows, total row count). With summarize_by the
    output is [group, count, sums...] and the count column is synthetic."""
    ds, cols = validate(spec)
    if ds.is_sql:
        stmt, out_cols = _sql_statement(ds, spec, cols)
        total = db.execute(select(func.count()).select_from(stmt.order_by(None).subquery())).scalar() or 0
        if total > ROW_CAP and limit is None:
            raise ExportError(f"That's {total:,} rows - more than the {ROW_CAP:,} a single export allows. Narrow the dates or add a filter.")
        rows = db.execute(stmt.limit(limit) if limit else stmt).all()
        rows = [tuple(r) for r in rows]
    else:
        rows, out_cols = _py_rows(db, ds, spec, cols)
        total = len(rows)
        if total > ROW_CAP and limit is None:
            raise ExportError(f"That's {total:,} rows - more than the {ROW_CAP:,} a single export allows.")
        rows = rows[:limit] if limit else rows
    if spec.get("summarize_by"):
        g = out_cols[0]
        count_col = Col("__rows", "Rows", type="number").finish()
        out_cols = [g, count_col] + out_cols[1:]
    return out_cols, rows, total


# -------------------------------------------------------------- values ---

def _plain(v):
    """Enum members to their stored value; everything else unchanged."""
    return v.value if isinstance(v, enum.Enum) else v


def humanize(v) -> str:
    s = str(_plain(v))
    if "_" in s or s.islower():
        s = s.replace("_", " ")
        return s[:1].upper() + s[1:]
    return s


def _typed(c: Col, v):
    """A cell value as a Python value of the column's type (None stays None)."""
    v = _plain(v)
    if v is None:
        return None
    if c.type == "money":
        return round(float(v), 2)
    if c.type == "number":
        f = float(v)
        return int(f) if f.is_integer() else round(f, 4)
    if c.type == "date":
        if isinstance(v, datetime):
            return v.date()
        return date.fromisoformat(v[:10]) if isinstance(v, str) else v
    if c.type == "datetime":
        if isinstance(v, str):
            try:
                return datetime.fromisoformat(v)
            except ValueError:
                return v
        return v
    if c.type == "bool":
        return "Yes" if v else "No"
    if c.type == "enum":
        return humanize(v)
    if isinstance(v, Decimal):
        return float(v)
    return str(v)


def _mask(v) -> str | None:
    """Shows only that a value exists - no partial digits of a CNIC/phone."""
    return v if v is None or v == "" else MASK


def preview_rows(cols: list[Col], rows: list[tuple], mask_keys: set[str], mask_all: bool) -> list[list]:
    """JSON-safe preview cells; restricted ones masked."""
    out = []
    for r in rows:
        line = []
        for c, v in zip(cols, r):
            tv = _typed(c, v)
            if mask_all or c.key in mask_keys:
                tv = _mask(tv)
            elif isinstance(tv, (date, datetime)):
                tv = tv.isoformat(sep=" ", timespec="minutes") if isinstance(tv, datetime) else tv.isoformat()
            line.append(tv)
        out.append(line)
    return out


def _totals(cols: list[Col], rows: list[tuple]) -> list:
    tot = []
    for i, c in enumerate(cols):
        if c.type in ("money",) or c.key == "__rows":
            tot.append(round(sum(float(_plain(r[i]) or 0) for r in rows), 2))
        else:
            tot.append(None)
    if tot and tot[0] is None:
        tot[0] = "Total"
    return tot


def _safe_text(s: str) -> bool:
    return not s[:1] in ("=", "+", "-", "@", "\t", "\r")


# --------------------------------------------------------------- files ---

_HEADER_FILL = PatternFill("solid", fgColor="1F3A5F")
_HEADER_FONT = Font(bold=True, color="FFFFFF")
_FORMATS = {"money": "#,##0.00", "date": "dd-mmm-yyyy", "datetime": "dd-mmm-yyyy hh:mm"}


def to_xlsx(title: str, cols: list[Col], rows: list[tuple], about: list[tuple[str, str]], totals: bool) -> bytes:
    wb = Workbook(write_only=True)
    ws = wb.create_sheet(title=_sheet_title(title))
    ws.freeze_panes = "A2"
    sample = rows[:300]
    for i, c in enumerate(cols):
        longest = max([len(c.label)] + [len(str(_typed(c, r[i]) or "")) for r in sample])
        if c.type in ("date",):
            longest = max(longest, 11)
        if c.type == "datetime":
            longest = max(longest, 17)
        ws.column_dimensions[get_column_letter(i + 1)].width = min(max(longest + 2, 8), 60)

    header = []
    for c in cols:
        h = WriteOnlyCell(ws, value=c.label)
        h.font, h.fill = _HEADER_FONT, _HEADER_FILL
        h.alignment = Alignment(vertical="center")
        header.append(h)
    ws.append(header)

    fmts = [_FORMATS.get(c.type) for c in cols]
    for r in rows:
        line = []
        for c, fmt, v in zip(cols, fmts, r):
            tv = _typed(c, v)
            if fmt and tv is not None and not isinstance(tv, str):
                cell = WriteOnlyCell(ws, value=tv)
                cell.number_format = fmt
                line.append(cell)
            elif isinstance(tv, str) and not _safe_text(tv):
                cell = WriteOnlyCell(ws, value=tv)
                cell.data_type = "s"   # a name starting with "=" stays text, never a formula
                line.append(cell)
            else:
                line.append(tv)
        ws.append(line)

    if totals and rows and any(c.type == "money" or c.key == "__rows" for c in cols):
        line = []
        for c, v in zip(cols, _totals(cols, rows)):
            cell = WriteOnlyCell(ws, value=v)
            cell.font = Font(bold=True)
            if c.type == "money" and v is not None:
                cell.number_format = _FORMATS["money"]
            line.append(cell)
        ws.append(line)
    ws.auto_filter.ref = f"A1:{get_column_letter(len(cols))}{len(rows) + 1}"

    info = wb.create_sheet(title="About this export")
    info.column_dimensions["A"].width = 22
    info.column_dimensions["B"].width = 80
    for k, v in about:
        kc = WriteOnlyCell(info, value=k)
        kc.font = Font(bold=True)
        vc = WriteOnlyCell(info, value=v)
        if isinstance(v, str) and not _safe_text(v):
            vc.data_type = "s"
        info.append([kc, vc])

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def to_csv(cols: list[Col], rows: list[tuple], totals: bool) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow([c.label for c in cols])

    def cell(c, v):
        tv = _typed(c, v)
        if tv is None:
            return ""
        if isinstance(tv, datetime):
            return tv.strftime("%Y-%m-%d %H:%M")
        if isinstance(tv, date):
            return tv.isoformat()
        if isinstance(tv, str) and not _safe_text(tv):
            return "'" + tv   # CSV injection guard
        return tv

    for r in rows:
        w.writerow([cell(c, v) for c, v in zip(cols, r)])
    if totals and rows and any(c.type == "money" for c in cols):
        w.writerow(["" if v is None else v for v in _totals(cols, rows)])
    return ("﻿" + buf.getvalue()).encode("utf-8")   # BOM: Excel reads Urdu names correctly


def _sheet_title(t: str) -> str:
    for ch in '[]:*?/\\':
        t = t.replace(ch, " ")
    return t.strip()[:31] or "Export"


def describe(ds: Dataset, spec: dict) -> list[str]:
    """The spec in plain words, for the About sheet and the approval card."""
    lines = []
    f, t = resolve_range(spec)
    if ds.date_kind != "none":
        if f or t:
            lines.append(f"{ds.date_label or 'Date'}: {f.isoformat() if f else 'start'} to {t.isoformat() if t else 'today'}")
        else:
            lines.append(f"{ds.date_label or 'Date'}: all dates")
    op_words = {"contains": "contains", "eq": "is", "in": "is any of", "gte": "is at least", "lte": "is at most",
                "between": "is between", "on": "is on", "empty": "is empty", "not_empty": "is not empty",
                "is_true": "is yes", "is_false": "is no"}
    for flt in spec.get("filters") or []:
        c = ds.by_key[flt["column"]]
        v = flt.get("value")
        if isinstance(v, list):
            v = " and ".join(humanize(x) if c.type == "enum" else str(x) for x in v) if flt["op"] == "between" else ", ".join(humanize(x) for x in v)
        lines.append(f"{c.label} {op_words[flt['op']]}{'' if v in (None, '') else ' ' + str(v)}")
    if spec.get("summarize_by"):
        lines.append(f"Summarized by {ds.by_key[spec['summarize_by']].label}")
    return lines

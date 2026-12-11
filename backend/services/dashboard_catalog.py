"""Server-side allowlist of dashboard widgets and their looks, each with the
permission its data needs - mirrors src/components/dashboard/board/registry.ts
(GET /api/dashboards/catalog exposes this so the two can be compared).

Used to (a) reject layouts naming widgets that don't exist and (b) strip
looks the saving user's role can't load from their own saved board. The
data endpoints each widget reads keep their own permission checks - those
remain the real enforcement; this just keeps stored boards honest.

A rule is an AND of OR-groups of "module:action" strings."""
from backend.auth import check_permission

_REPORTS = [["reports:view"]]
_STORES = [["reports:view", "stores_overview:view"]]
_OCC = [["bookings:view"]]
_DESK = [["billing:view", "clerk_desk:view"]]
_DESK_AND_MESS = [["billing:view", "clerk_desk:view"], ["mess_billing:view"]]
_KITCHEN = [["kitchen:view"]]
_SECURITY = [["security:view"]]
_EVENTS = [["events:view"]]
_ROOMS = [["bookings:view", "rooms_overview:view"]]
_TOP_DISHES = [["reports:view", "kitchen:view"]]

CATALOG: dict[str, dict[str, list[list[str]]]] = {
    "occupancy": {"ring": _REPORTS, "number": _OCC, "meter": _REPORTS, "trend": _REPORTS, "columns": _REPORTS},
    "arrivals": {"number": _OCC},
    "departures": {"number": _OCC},
    "rooms-now": {"donut": _OCC, "bar": _OCC},
    "desk-today": {"list": _OCC, "counts": _OCC},
    "bills-settle": {"number": _DESK, "list": _DESK},
    "collections-today": {"number": _DESK},
    "collections-month": {"number": _DESK},
    "outstanding": {"number": _DESK_AND_MESS, "split": _DESK_AND_MESS},
    "bills-pending": {"number": _DESK_AND_MESS},
    "collections-method": {"cards": _DESK, "bar": _DESK},
    "meals-today": {"number": _KITCHEN},
    "special-orders": {"number": _KITCHEN},
    "kitchen-active": {"number": _KITCHEN},
    "orders-overdue": {"number": _KITCHEN},
    "kitchen-queue": {"list": _KITCHEN},
    "meal-volume": {"bars": _KITCHEN, "line": _KITCHEN},
    "meals-by-type": {"donut": _KITCHEN, "bar": _KITCHEN},
    "low-stock": {"number": _KITCHEN, "list": _KITCHEN},
    "expiring": {"list": _KITCHEN},
    "stores": {"card": _STORES},
    "price-movers": {"list": _STORES, "diverging": _STORES},
    "price-trend": {"line": _STORES},
    "revenue": {"card": _REPORTS, "lines": _REPORTS, "columns": _REPORTS},
    "cost-flow": {"sankey": _REPORTS, "breakdown": _REPORTS},
    "income-sources": {"bar": _REPORTS, "ranked": _REPORTS},
    "food-cost": {"number": _REPORTS, "meter": _REPORTS, "gauge": _REPORTS},
    "waste": {"number": _REPORTS},
    "events": {"list": _EVENTS, "strip": _EVENTS},
    "incidents": {"number": _SECURITY, "list": _SECURITY},
    "room-map": {"map": _ROOMS},
    "occupancy-class": {"bars": _ROOMS},
    "dues-aging": {"bars": _REPORTS},
    "oldest-dues": {"list": _REPORTS},
    "approvals": {"number": _REPORTS, "strip": _REPORTS},
    "bill-controls": {"list": _REPORTS, "tiles": _REPORTS},
    "top-dishes": {"bars": _TOP_DISHES},
}


def can_use(user, rule: list[list[str]]) -> bool:
    return all(any(check_permission(user, *p.split(":", 1)) for p in group) for group in rule)


def unknown_items(items: list[dict]) -> list[str]:
    return [f"{i['widget']}/{i['look']}" for i in items if i["look"] not in CATALOG.get(i["widget"], {})]


def strip_unusable(user, items: list[dict]) -> tuple[list[dict], int]:
    kept = [i for i in items if can_use(user, CATALOG[i["widget"]][i["look"]])]
    return kept, len(items) - len(kept)

"""Built-in starter exports - one click each on the Data Export page. Kept
in code (ids "builtin:<key>") so they always match the registry; users
save their own copies as ExportTemplate rows."""

BUILTIN_TEMPLATES = [
    {"key": "bills_month", "name": "Bills this month",
     "spec": {"dataset": "bills", "columns": ["invoice_number", "customer", "room", "bill_type", "issue_date", "status", "total", "paid", "balance"],
              "date_preset": "this_month"}},
    {"key": "unpaid_bills", "name": "Unpaid bills",
     "spec": {"dataset": "bills", "columns": ["invoice_number", "customer", "room", "issue_date", "total", "paid", "balance"],
              "filters": [{"column": "status", "op": "in", "value": ["issued", "partially_paid"]}],
              "date_preset": "all", "sort": [{"column": "issue_date", "dir": "asc"}]}},
    {"key": "payments_method", "name": "Payments by method (this month)",
     "spec": {"dataset": "payments", "columns": ["method", "amount"], "date_preset": "this_month", "summarize_by": "method"}},
    {"key": "member_bills_month", "name": "Member bills this month",
     "spec": {"dataset": "member_bills", "columns": ["member", "man_days", "base_menu", "stay", "extra_meals", "ala_carte", "gas", "misc", "discount", "total", "paid", "balance", "status"],
              "date_preset": "this_month"}},
    {"key": "unpaid_member_bills", "name": "Unpaid member bills",
     "spec": {"dataset": "member_bills", "columns": ["period", "member", "total", "paid", "balance", "status"],
              "filters": [{"column": "status", "op": "in", "value": ["issued", "partially_paid"]}], "date_preset": "all"}},
    {"key": "ag_branch_month", "name": "AG Branch report (this month)",
     "spec": {"dataset": "ag_branch", "columns": ["date", "voucher", "customer", "against", "gross", "fee", "net"], "date_preset": "this_month"}},
    {"key": "event_bills", "name": "Event bills (this year)",
     "spec": {"dataset": "events", "columns": ["event_date", "title", "organizer", "headcount", "served", "billed_for", "menu_total", "invoice", "invoice_total", "status"],
              "date_preset": "this_year"}},
    {"key": "stock_value", "name": "Stock on hand with value",
     "spec": {"dataset": "stock_on_hand", "columns": ["sku", "item", "category", "unit", "on_hand", "value", "low"], "date_preset": "all"}},
    {"key": "kitchen_orders_month", "name": "Kitchen orders this month",
     "spec": {"dataset": "kitchen_orders", "columns": ["meal_date", "meal", "dish", "for", "qty", "unit_price", "amount", "gas", "status"],
              "date_preset": "this_month"}},
    {"key": "who_owes", "name": "Who owes what",
     "spec": {"dataset": "who_owes", "columns": ["name", "kind", "amount", "bills", "oldest_days"], "date_preset": "all"}},
]

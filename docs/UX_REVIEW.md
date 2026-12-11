# EME Mess Management: UX review

Reviewed on 10 December 2026, using the demo database. I signed in as Manager, Deputy Manager, Clerk, Kitchen NCO and Booking NCO and walked each role's screens. Every figure below was seen on screen or read from the code. Admin-only screens (Users, Roles, Settings, Import/Export) were reviewed from code only; I didn't sign in as admin.

Each finding gives **where** it is, **what I saw**, **why it costs** the user, and **the fix**. Findings are ranked by how much they hurt daily use or put money at risk.

> **Fixed so far (10 Dec):** #1 demo logins now appear only in dev builds and the admin password hint is gone · #2 a refresh keeps you signed in (closing the tab still signs you out) · #3 every past, uncancelled, unbilled event is listed on Clerk Desk → Events with a "Still marked Booked" warning, the Events page shows a "Past, still open" section, and billing an event closes it as completed · #4 the Checkout badge counts guests (18), and the dashboard tiles are now "Guest bills to settle" and "All bills to collect: 18 guests · 17 member bills".

> **Also fixed (10 Dec):** #5 the kitchen has one hand-off action, "Send bill to clerk", on the Orders tab, the Charges tab and the meal breakdown; the old Finalize is gone, so every send now checks for open orders and records the totals, and the clerk and booking desk read "Kitchen sent the food bill" · #6 the Meals tab's "need a dish" box fills everyone at once ("Same as last time" or "Everyone left gets [dish] → Give all 24"); one-by-one picks show 5 names with "Show all". Dishes are not pre-filled silently, because a dish is what the diner is billed for.

> **Since then (10 Dec, not yet committed):** #7 stock value is one figure everywhere (Rs 340,150.27 on Reports, Stores, Inventory and the billing summary): each batch at its own purchase cost, falling back to the item's latest price · New: events have a menu priced per head. The Manager and Deputy keep set menus (Events → Set menus); a customer starts from one and edits any dish, price or extra for their own event. Food bills for the higher of people booked and people served; the Kitchen, Deputy or Clerk records "People served" after the event, and the invoice says which number it used.

---

## Top 10, in order

| # | Finding | Who it hurts | Effort |
|---|---------|--------------|--------|
| 1 | The login screen offers one-click Manager login and prints the admin password, in every build | Everyone (security) | Small |
| 2 | Pressing refresh logs you out unless "Remember me" was ticked | Every role | Small |
| 3 | Past events left at "Booked" never reach the clerk's billing list | Manager, Clerk (lost income) | Small |
| 4 | Three different counts for "bills waiting" (18, 31, 35) | Clerk, Manager | Small |
| 5 | The food bill hand-off to the clerk lives in two kitchen tabs, under two names | Kitchen NCO | Medium |
| 6 | Meal entry asks for a dish per person, per meal (about 96 picks a day) | Kitchen NCO | Medium |
| 7 | Stock value differs between pages (Rs 340,150 vs Rs 344,444) | Manager | Small |
| 8 | Alert overload: 35+ "new", none acknowledged, counts disagree, internal codes shown | Manager | Medium |
| 9 | Four overlapping "dashboards" | Manager, Kitchen | Medium |
| 10 | "Departing today" is shown for guests who are 6 to 12 days overdue | Kitchen, Desk | Small |

---

## 1. Security and sessions

### 1.1 One-click Manager login and the admin password are on the login screen (critical)
- **Where:** `src/pages/Login.tsx`. The "Quick Demo Login" buttons and the line "Default supervisor: admin / admin123".
- **What I saw:** Nothing hides them in production (no `import.meta.env.DEV` check), so they ship in the packaged exe. Anyone at the mess front desk can sign in as Manager or Deputy with one click. The screen also tells them the supervisor password.
- **Cost:** Anyone can approve bill corrections, edit tariffs and void bills, and the audit log will name the wrong person.
- **Fix:** Show quick logins only in dev builds, or behind a "Demo mode" setting that is off by default. Remove the password hint. Force a password change the first time `admin` signs in.

### 1.2 Refresh logs you out
- **Where:** `src/contexts/AuthContext.tsx`. Without "Remember me", the token is kept only in memory.
- **What I saw:** Every page reload, and every link opened in a new tab, went back to the login screen.
- **Cost:** People press F5 by habit when a figure looks stale. A half-filled bill sheet, booking form or meal list is lost. So people tick "Remember me" on shared desk PCs, which is worse.
- **Fix:** Without "Remember me", keep the token in `sessionStorage`. It survives a refresh and disappears when the browser is closed, which is the behaviour people expect.

---

## 2. Money at risk

### 2.1 Events that are never marked "Completed" are never billed
- **Where:** Events page, and Clerk Desk → Events ("Completed events due for billing").
- **What I saw:** Four past events are still "Booked", "Preparing" or "Menu Set": 26 Nov, 30 Nov, 2 Dec and 8 Dec (the 8 Dec event is a 300-guest wedding reception). The clerk's list shows only events marked Completed, so these four never appear there.
- **Cost:** Function income is silently missed. Nothing reminds anyone.
- **Fix:** List any event whose date has passed and has no invoice, whatever its status, with a "still marked Booked" badge. On the Events page, split "Past, needs closing" from "Upcoming".

### 2.2 Stock value is different on different pages
- **Where:** Reports KPI row shows **Rs 340,150.27**. The Dashboard Stores card and the Stores page show **Rs 344,444.03**.
- **Cost:** The Manager can't tell which figure to put in a return, and stops trusting both.
- **Fix:** Compute stock value in one service function and use it on every page. (Food cost and income already share one definition, in `services/income.py`.)

### 2.3 Room and mess bills are shown as unlabelled numbers
- **Where:** Clerk Desk → Checkout. Each guest row reads like "INV-…188 · INV-…189 · Rs 14,582.75 · left · Rs 2,334.50 · Rs 16,917.25".
- **Cost:** The clerk has to guess which amount is the room bill, which is food, and which is still owed. That invites part-collections against the wrong bill.
- **Fix:** Label them "Room Rs 14,582.75 · Mess Rs 2,334.50 · **Total due Rs 16,917.25**". Put invoice numbers in a smaller second line.

### 2.4 Member bills can be generated before the month ends
- **Where:** Clerk Desk → Members. Twelve month buttons, defaulting to the current month, with a "Generate December bills" button available on 10 December.
- **Cost:** A mid-month run bills ten days, and later meals need a second pass.
- **Fix:** Default to the last complete month. If the chosen month hasn't ended, warn: "December isn't over. Bills will only cover 1–10 Dec."

---

## 3. Same thing, different numbers or names

### 3.1 "Bills waiting" is counted three ways
| Screen | Shows | What it counts |
|---|---|---|
| Dashboard tile "Bills To Settle" | 18 | guests with money due |
| Clerk Desk tab "Checkout" badge | 31 | invoices (each guest has a room bill and a mess bill) |
| Dashboard tile "Bills Pending Action" | 35 | guests, plus member mess bills in draft or issued |

- **Cost:** The clerk sees 18, then 31, then 35 for what feels like one queue, and wonders what's missing.
- **Fix:** Always count people. Make the Checkout badge 18. Rename the third tile "To collect: 18 guests · 17 member bills".

### 3.2 Alert counts disagree
- Sidebar badge **38**, page header "**35 new**", status counter "New **25**", and the Dashboard approvals tile **3**.
- **Fix:** Use one number and one meaning everywhere ("needs action"). Keep approvals in their own badge.

### 3.3 Small naming inconsistencies
- The Kitchen Menu filter chips read "breakfast · hitea" (lower case, internal names). Everywhere else says "Hi-Tea".
- The kitchen labels guests 6 to 12 days past check-out "Departing today · Overdue 12d" (see 4.3).
- Guests directory: classification shows "Non-Civilian · Dr", and a guest named "999" exists. The name field needs validation.
- Alert message text shows the internal code `__special_order__` ("…for Naveed Rana is over 15 min past…"). It should say "Special order".

---

## 4. Processes more complex than they need to be

### 4.1 Food bill hand-off: two tabs, two names
- **Where:** Kitchen → **Orders** has a banner: "9 guests are checking out and the food bill hasn't been sent to the clerk yet". Kitchen → **Charges** has a banner: "9 guests leaving today still need your sign-off", with **Finalize** per row.
- **Cost:** The same job ("tell the clerk the food bill is final") has two entry points and two verbs ("send to clerk" vs "finalize/sign-off"). A new NCO won't know whether doing one also does the other.
- **Fix:** Keep one action, named **Send bill to clerk**, on the Charges tab. The Orders banner should just link there. If the clerk is blocked until this happens, say so on the Clerk Desk row ("Waiting for kitchen").

### 4.2 Meal entry: one pick per person per meal
- **Where:** Kitchen → Meals. "24 attending · 24 need a dish", and each person has "pick… / 1/2 Rice / Mixed Daal / Roti".
- **Cost:** 24 diners × 4 meals is about 96 choices a day, most of them the standard dish. "Same as last time" helps, but you have to remember to press it.
- **Fix:** Pre-fill each person with the day's set dish (or their usual one). Then the screen is about exceptions: "24 on set menu · 2 changes". Show "needs a dish" only for meals with no set dish.

### 4.3 Overstays are invisible until someone acts
- **Where:** Rooms shows "Action Required: Extend or Checkout" on most occupied rooms. The kitchen sees the same guests as "Departing". The Live Guests list shows them as ordinary accruing stays.
- **Cost:** Overstays of 6 to 12 days pile up, room bills grow, and kitchen sign-off banners stay red every day.
- **Fix:** Add a clear "Overstaying" state (orange, as on the dashboard), shown at the top of Live Guests and on the desk, with one-click "Extend to…" and "Check out".

### 4.4 Four places that act as a dashboard
| Place | What it shows |
|---|---|
| Dashboard (widgets) | everything, customisable |
| Reports, top KPI row | occupancy, outstanding, stock value, alerts, incidents, members |
| Inventory → "Dashboard & Analytics" tab | stock value, low stock, top cost driver, price changes |
| Stores (Manager) | stock value, buys, out/low, waste, price trends |

- **Cost:** The same figure appears on several screens, sometimes different (2.2). Users don't know which page is the official one.
- **Fix:** Make the Dashboard the at-a-glance home; the widgets already cover these figures. Make Reports about periods and exports (drop its KPI row, or turn it into the period summary). On Inventory, the analytics tab can become Dashboard widgets, so the stores team gets a working page.

### 4.5 Member bills live in three places
- Clerk Desk → Members (monthly run, issue, collect), Customer Billing (filter "Members"), and Members → a member's ledger "Bills & Payments".
- **Fix:** Keep the monthly *run* on the Clerk Desk. Everything about one person (bills, payments, advance) belongs in that person's statement. Every other place should link to it rather than show its own table. The shared statement panel already exists, so this is mostly removing tables.

### 4.6 Finance and Reports open on an empty period
- **Where:** Finance defaults to the current month. On 10 Dec it shows Rs 0.00 everywhere. Reports shows "Today's Revenue Rs 0.00" and "Revenue −89.4%".
- **Cost:** It looks broken, or alarming, when it is just early in the month.
- **Fix:** Label the period "month to date (1–10 Dec)" and compare with the same days last month, or open on the last complete month when the current one has no entries yet.

---

## 5. Smaller issues

- **Header quick actions repeat in-page buttons.** For example, "Special Order" appears in the header, the Meals tab and on every Charges row. Shortcuts are good, but three per screen is noise. Keep the header one.
- **Attendants:** every attendant shows "Rooms Assigned 0". Either room assignment isn't used (hide the column) or it isn't being recorded.
- **Clerk Desk tab badges** use `text-[11px]`, below the app's 17px type floor.
- **Booking NCO has no Dashboard.** Signing in goes straight to Bookings, and `/dashboard` redirects away. Desk widgets ("Today at the desk", "Rooms right now", "Room map", the new "Counts") exist, but no role that can read bookings can open the Dashboard to use them. Either give Booking NCO the Front desk board or leave it out on purpose.
- **Live Guests** cards say "ACCRUING" on every card. It is the only state on that tab, so the label adds nothing. Show the nights so far instead.

---

## 6. What already works well

- The Clerk Desk tabs follow the clerk's real day (Live → Checkout → Mess-only → Members → Events), and each tab has a one-line explanation.
- Check-in readiness guards and "checkout always bills" remove whole classes of lost bills.
- The Customer Billing filters (Outstanding / In credit / Settled) and the advance-credit column match how the mess actually runs accounts.
- The Kitchen Orders tab opens straight onto the people eating today, sorted with people leaving first.

---

## 7. Not covered

- Users, Roles, Settings and Import/Export were reviewed from code only (no admin sign-in).
- The checkout sheet and the bill sheet were not run end to end, so as not to write bills into the demo data.
- Security NCO: no demo quick-login button exists for it, so its screens were reviewed from code only.

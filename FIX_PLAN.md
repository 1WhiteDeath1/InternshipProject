# Mezbaan fix plan: the 8 fix-first items

Written 12 Dec 2026 for Claude Code, from the "Mezbaan (EME MESS) UX review" (8 "Do first" recommendations).
Repo: github.com/1WhiteDeath1/InternshipProject, branch `master`, commit 9798023 (release 1.7.0). Line numbers below are from that commit; check them again before editing, because the code may have moved.

## How to use this file with Claude Code

1. Copy this file into the repo root as `FIX_PLAN.md` (or keep it anywhere and give Claude Code its path).
2. Open Claude Code in the repo folder and start with one fix at a time, for example:

```
Read FIX_PLAN.md and docs/UI_CONVENTIONS.md. Make a new branch fix/ux-do-first.
Do Fix 1 only. Follow the "Change" and "Done when" lists exactly, keep the
change inside the files named unless you tell me why, then run npm run lint
and npm run build and show me the diff before committing.
```

3. Check the result in the app, then ask for the next fix. One fix per commit keeps each one easy to review and undo.

## Ground rules for every fix

- Follow `docs/UI_CONVENTIONS.md`: no `window.confirm`, use `ConfirmDialog` (`src/components/ConfirmDialog.tsx`); lists that can exceed a page use `Pagination` (`src/components/ui/pagination.tsx`); empty and loading states use `Empty` and `Skeleton`.
- Frontend only, unless a fix says otherwise. Don't add npm or pip packages.
- Don't change prices, billing maths or API contracts. These fixes change what the user sees and when actions fire, not what the server computes.
- After each fix: `npm run lint` and `npm run build` must pass (`tsc -b && vite build`).
- Keep the existing `getErrorMessage(err, '...')` + `toast.error` pattern for action errors.

---

## Fix 1. Confirm money actions, showing the amount

**Problem.** Checkout, Generate Bills, Issue All, Cancel Event, Generate Invoice, approving a bill correction and saving charge rates all run on one click. A slip creates or changes bills with no chance to check the figure.

**Where.**
- `src/components/CheckoutSheet.tsx` `handleGenerateInvoice` (about line 280), button about line 380 ("Checkout — Generate Invoice")
- `src/pages/clerk-desk/Members.tsx` generate (about line 160, button about 277) and `handleIssueAll` (about 167, button about 282)
- `src/pages/MessBilling.tsx` `handleGenerate` (about 115) and `handleIssueAll` (about 136, button about 211)
- `src/pages/Events.tsx` `cancelEvent` (313) and `generateInvoice` (320), buttons 387 and 393
- `src/pages/Alerts.tsx` `approveEdit` (about 287, button about 406)
- `src/pages/kitchen/ChargesTab.tsx` `handleSaveGasRate` (about 119, button "Save rates" about 284)

**Change.**
- Each page holds one `const [confirm, setConfirm] = useState<ConfirmRequest | null>(null)` and renders one `<ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />`. The button opens the dialog; the existing handler runs from `onConfirm`.
- Say what will happen, with figures the page already has. Don't add new API calls for this fix.
  - Checkout: guest name, Room, Food (mess + gas) and the total that will be billed, using the values the sheet already shows. Label "Generate invoice".
  - Generate Bills: "Generate mess bills for November 2026?" with the month and year selected. If the month isn't over yet, add "This month isn't over, so bills will only cover 1 to 11 Dec" (see Fix 6).
  - Issue All: count and sum of the draft bills on screen ("Issue 18 bills totalling Rs 412,300?"), from `total_amount` of the drafts.
  - Cancel Event: `destructive: true`, `reasonLabel: 'Reason for cancelling'`, `reasonRequired: true`, `reasonMinLength: 5`. Send the reason as `reason` in the existing `POST /events/{id}/status` body (the backend already logs `data.reason`).
  - Generate Invoice (event): event name and expected total if shown on the card (heads × rate); otherwise the event name and date.
  - Approve bill correction: show the old and new values of the requested change that the row already lists.
  - Save rates: "Gas 10% → 12%, misc 5% → 5%. Applies to every bill not yet issued." from the current and typed values.

**Done when.**
- None of those buttons sends a request on the first click; Cancel in the dialog sends nothing.
- Each dialog names the action and shows the figure (amount, count or rate) the user is approving.
- Cancel Event can't be confirmed without a reason, and the reason reaches the audit log.
- No native `confirm(...)` call is left in the files touched (Tariffs.tsx line 121 is handled in Fix 8).

**Real app references.**
- Wise, "Confirm & Send Money": https://www.saasframe.io/examples/wise-confirm-send-money. Copy: the amount in large type at the top, a review card with details above one clear confirm button.
- Mercury, "Transfer Request": https://www.saasframe.io/examples/mercury-transfert-request. Copy: "Review transfer request" with $120,000.00 as the headline, the source account shown, and Approve beside Decline.

---

## Fix 2. Lock save buttons while saving

**Problem.** Several save buttons have no busy state, so a double-click records a payment, charge or member twice. `CheckoutSheet` already does this right (`checkingOut` guard + "Working…" label).

**Where (buttons with no busy state found).**
- `src/pages/MessBilling.tsx` "Record Payment" (`handleRecordPayment` about 150, button about 363)
- `src/pages/clerk-desk/Members.tsx` Record Payment (`handleRecordPayment` about 145)
- `src/components/GuestChargePanel.tsx` "Add" (`handleAdd` 35, button 92)
- `src/pages/Members.tsx` "Create Member / Save Changes" (`handleSave` 94, button about 232)
- `src/pages/kitchen/OrderDesk.tsx` walk-in "Add" (`addWalkIn` 103, button 143) and Cook / Served / Cancel order (`act`, buttons about 364–376)
- `src/pages/kitchen/ChargesTab.tsx` "Save rates" (284)
- `src/pages/Tariffs.tsx` the four rate-card row Saves (`saveRoomRate`, `saveDutyRate`, `saveHraRankRate`, `saveUtilityRate`, about 126–152) (also see Fix 8)
- Then search for others: `grep -rn "onClick={handle\|onClick={save\|onClick={add" src` and check each one has `disabled={…}`.

**Change.**
- Copy CheckoutSheet's pattern: a `saving` (or per-row `savingId`) state; return early if already saving; set it before the request, clear it in `finally`; button `disabled={saving}` and label "Saving…" / "Recording…".
- For per-row buttons (OrderDesk `act`, Tariffs rows) track the row id so only that row's button locks.
- Optional: a small `Loader2` spinner (lucide-react, already used) before the label.

**Done when.**
- Clicking any of these twice fast sends one request (check the Network tab).
- The button shows a busy label or spinner and is disabled until the request ends, success or error.

**Real app references.**
- GitHub Primer, Button `loading`: https://primer.style/components/button. Copy: spinner inside the button while the action runs, label stays visible, button set `aria-disabled`.
- GitLab Pajamas, Button: https://design.gitlab.com/components/button. Copy: "the button is disabled while the state persists", spinner to the left of the label, hold loading until the request resolves so a second click can't fire.

---

## Fix 3. Paging for Members, with counts from the server

**Problem.** `src/pages/Members.tsx` calls `/members?search=…` with no `page`/`page_size`, so it gets the backend default of 25 (`backend/routers/members.py:18`) and shows no pager. The "Active Members" and "Officers" tiles (about lines 145 and 240–241) count only the 25 loaded rows.

**Where.** `src/pages/Members.tsx` `fetchMembers` (about 54–59), tiles about 240–241; `backend/routers/members.py` `list_members` (returns `total`, `page`, `page_size`).

**Change.**
- Add `page` state (reset to 1 when search or filters change) and request `page=${page}&page_size=25`. Encode the search with `encodeURIComponent`.
- Render `Pagination` under the table with "Showing 26–50 of 312 members" from `total`.
- Tiles: take counts from the server, not from loaded rows. Smallest change: two extra requests with `page_size=1` and `status=active` / `mess_category=officers`, reading `total`. Better (one backend change, if you agree): add counts to the `list_members` response. Ask before changing the backend.
- Then apply the same pattern to the other `page_size=100` fetches listed in the review ("26 fetches"), one screen per commit, starting with `clerk-desk/Members.tsx:97` (bills) and `:108` (member picker).

**Done when.**
- With more than 25 members, the pager appears and every member can be reached.
- Tiles show the same numbers on every page and don't change while typing in search.

**Real app references.**
- Hotjar, Recordings: https://www.saasframe.io/examples/hotjar-recordings-dashboard. Copy: Prev / Next at the bottom with a rows-per-page selector.
- Stripe, Customers: https://www.saasframe.io/examples/stripe-customers-dashboard. Copy: the result count for the whole list ("358 results"), not just the page.
- Mercury, Transactions: https://www.saasframe.io/examples/mercury-transactions-dashboard. Copy: "100 of 3,271 entries" so users know there is more, with pagination above and below.

---

## Fix 4. Stop the Meals board redrawing every second

**Problem.** In `src/pages/kitchen/MealsBoard.tsx`, a 1-second timer (`setNow`, line 124) re-renders the whole board, and `DishCard` (263), `SpecialCard` (286) and `RosterGroup` (314) are defined inside the component, so React unmounts and remounts them every second. Taps that span a tick are lost and keyboard focus jumps.

**Change.**
- Move `DishCard`, `SpecialCard` and `RosterGroup` to module level (same file is fine). Pass what they read from the parent (`now` or a `countdown` function, handlers, permissions) as props.
- Move the 1-second tick out of the board: a small `<Countdown dueAt={…} />` component that owns its own `setInterval` and renders only the time text. The board keeps the 20-second poll.
- Keep `countdown()` logic identical (move it with the new component).
- Also fix "today" in UTC at line 56 (`new Date().toISOString().slice(0, 10)`): use local date parts so it opens on the right day between midnight and 5 am in Pakistan.

**Done when.**
- React DevTools "Highlight updates" shows only the countdown text changing each second.
- Typing in a field or pressing a button on a card no longer loses focus or the press.
- `npm run lint` reports no `static-components` (component defined inside another component) problems in MealsBoard.tsx. The repo's `eslint-plugin-react-hooks` 7 recommended config may already report this rule.

**References.** This is a code fix with no visual pattern to copy, so the references are React's own rules:
- React lint rule `static-components`: https://react.dev/reference/eslint-plugin-react-hooks/lints/static-components. A component defined inside another is a new type each render, so React remounts it and resets its state and DOM.
- React, Preserving and Resetting State: https://react.dev/learn/preserving-and-resetting-state

---

## Fix 5. Make Enter safe in the meal search and Order desk

**Problem.**
- `src/components/MealAttendanceOmnibar.tsx` `handleKeyDown` (about 168–173): Enter on an empty search adds the first person in the list; Enter on 2+ characters with no match creates a permanent guest record (likely how a guest named "999" got in).
- `src/pages/kitchen/OrderDesk.tsx` `onDishKey` (about 237–247): `+` and `-` always change quantity, so you can't type them in a dish name; Enter on a name with no match opens a custom special dish.

**Change.**
- Omnibar: ignore Enter when the box is empty. Add an arrow-key highlight (copy OrderDesk's `cursor` pattern at lines 98–100) and add the highlighted person, not always `results[0]`. When nothing matches, show a last row "Add new guest 'Ahmed'" that must be clicked or arrowed to; Enter alone never creates a guest. Reject names that are only digits.
- OrderDesk: only treat `+` / `-` as quantity keys when the dish box is empty or a dish is already chosen; otherwise let them type. Keep Enter picking the highlighted menu item; the "special dish" path needs the highlighted "Custom dish 'x'" row.

**Done when.**
- Enter on an empty omnibar does nothing.
- Typing "999" + Enter creates nothing; creating a guest needs the explicit row.
- You can type "Daal + roti" in the dish box.

**Real app references.**
- Linear, Issue command menu: https://www.saasframe.io/examples/linear-issue-command-menu. Copy: each row shows its keyboard key, and the action runs on the row you chose, not on whatever is first.
- Lightspark, Command palette: https://www.saasframe.io/examples/lightspark-command-palette. Copy: footer hints "↑↓ Navigate, ↵ Select" so users know Enter acts on the highlighted row.

---

## Fix 6. Default member bills to the last complete month

**Problem.** `src/pages/clerk-desk/Members.tsx` (67–68) and `src/pages/MessBilling.tsx` (65) open on the current, unfinished month. The header shortcut "Generate Bills" (`src/components/Layout.tsx:49`, handler line 229) navigates with `autoGenerate: true`, and `MessBilling.tsx` (about 126–134) then generates the current month at once. The clerk-desk intro (about 257) also says bills are "generated by the front desk" right above a Generate button.

**Change.**
- Start both pages on the previous month (January → December of last year).
- Header shortcut: navigate to the billing page with the month picker focused, and don't generate. Remove the `autoGenerate` effect.
- If the user picks the current month, show an inline warning "December isn't over. Bills will only cover 1–12 Dec" and include it in the Fix 1 confirm.
- Fix the intro line so it matches what the page does.

**Done when.**
- On 12 Dec 2026 both pages open on November 2026.
- The header "Generate Bills" never creates bills by itself.

**Real app references.**
- OpenAI, Usage cost: https://www.saasframe.io/examples/openai-usage-cost. Copy: the page is organised by month name with month navigation, and the monthly bill sits with that month.
- Folk, Create an interaction: https://www.saasframe.io/examples/folk-create-an-interaction. Copy: quick presets ("Last week", "Last month") next to the date field, so the common choice is one click.

---

## Fix 7. Show an error with Retry instead of a blank list

**Problem.** Failed loads are swallowed, so the screen looks empty ("Nothing to show"), which users read as fact.
- `src/pages/kitchen/ChargesTab.tsx` 74 and 85 (`catch { }`), empty text at 253
- `src/pages/finance/OverviewTab.tsx` 27 (`.catch(() => {})`), and 29 shows "Loading…" forever if the summary fails
- `src/pages/finance/Finance.tsx` 53 (toast only)
- `src/pages/Reports.tsx` 182 (one toast for eight requests; sections stay empty)
- `src/pages/Settings.tsx` 51, 55, 59, 63 (`catch { /* keep last known */ }`)
- `src/pages/kitchen/OrderDesk.tsx` 73 (menu `.catch(() => {})`)

**Change.**
- Make one small shared component, e.g. `src/components/LoadError.tsx`: message "Couldn't load {what}." plus a "Retry" button that calls the loader again. Base it on the dashboard's existing `LoadError` in `src/components/dashboard/board/ui.tsx:14` (it already has the Retry + RotateCw icon).
- In each place above, keep an `error` state, set it in the catch, clear it on retry, and render `LoadError` instead of the empty state.
- Where a 403 is expected (ChargesTab's comment says some roles are permission-gated), check `err.response?.status === 403` and keep the quiet behaviour only for that.
- Reports: load each section on its own so one failure shows Retry for that section only.
- OrderDesk: if the menu fails, show "Menu didn't load. Retry" above the dish box.

**Done when.**
- With the backend stopped, each screen shows the error with Retry, not "Nothing to show" or endless "Loading…".
- Retry reloads once the backend is back.

**Real app references.**
- Butter, Error state: https://www.saasframe.io/examples/butter-error-state. Copy: "Unable to connect to Butter" over the page skeleton, with "Try again" as the main button and a second button to check the connection.
- GitHub Primer, Loading pattern: https://primer.style/ui-patterns/loading/. Copy: when loading fails, explain what went wrong and what to do next, and "if the user can retry the process, include a button to do so."

---

## Fix 8. Rate Card and discounts: reject empty or 0, save only changed rows

**Problem.** In `src/pages/Tariffs.tsx` (about 126–152 and 196–305) every Rate Card row has its own Save (20+), clearing a field saves Rs 0 (`Number('')` is 0, lines 200, 236, 269, 301), there is no unsaved marker, and switching tabs loses edits. Discount fields in `src/pages/tariffs/GuestDiscountsPanel.tsx` (62–111) and `MemberDiscountsPanel.tsx` (about 199) save 0% when cleared.

**Change.**
- Keep the typed text as a string while editing; validate on save: empty or 0 is an error shown under the field ("Enter a rate above 0"), not saved. Negative numbers too.
- Track which rows changed (compare with the loaded value). Mark changed rows and show one bar at the bottom: "3 unsaved changes: Save / Discard". Save sends only changed rows; Discard resets them.
- Warn before leaving the tab with unsaved changes (ConfirmDialog).
- Discounts: clearing the box doesn't save 0; it needs an explicit "Remove discount" action with confirm.
- Lock the Save bar while saving (Fix 2).
- Replace `confirm('Remove this tariff rate?')` at line 121 with ConfirmDialog.

**Done when.**
- Clearing a rate and saving shows an error and sends nothing.
- Editing two rows and pressing Save sends two requests, not twenty.
- Changing tab with edits asks first.

**Real app references.**
- Shopify, Save bar: https://shopify.dev/docs/api/app-home/latest/app-bridge-web-components/save-bar. Copy: the bar shows "Unsaved changes" only when a value differs from what loaded, with Save and Discard, and it blocks leaving until you choose.
- Hyperline, Create product error: https://www.saasframe.io/examples/hyperline-create-new-product-error. Copy: bad price fields outlined in red with an icon, plus "There are invalid fields", and nothing is created until they're fixed.

---

## A note on the references

Each reference page was opened and its description checked on 12 Dec 2026. The SaaSFrame descriptions come from the page text, so open the full-size image on each page to see the screen itself. Screens were captured on the date each page states, so the live apps may look different now.

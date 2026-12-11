"""
RICH DEMO DATA - fills the app "to the brim" so every screen has something
realistic to show: six months of room stays and bills, member monthly bills,
split cash/online/bank payments and receipts, advance credit and arrears,
kitchen orders in every state, walk-in diners, stock purchases with real
price swings, waste, stock counts, expenses, events, incidents and alerts.

Offline demo/dev data only. Run it on top of the normal demo seed
(backend/seed_demo.py) - it uses the six demo logins (password 123456).

    python backend/seed_rich_demo.py

It first saves a copy of the current database to backend/backups/ so it can
be undone. Bills, gas/misc, receipts and member bills are produced by the
app's own endpoints (not hand-written numbers), then their dates are moved
back in time to build history - so every report reads exactly as it would
in real use. Re-running adds another batch on top; restore the backup to
start clean.
"""
import json
import random
import sqlite3
import sys
from datetime import datetime, date, timedelta, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from backend.config import DB_PATH, BACKUP_DIR  # noqa: E402

# ---------------------------------------------------------------- backup --
BACKUP_DIR.mkdir(parents=True, exist_ok=True)
backup_path = BACKUP_DIR / f"pre-rich-demo-{datetime.now():%Y%m%d-%H%M%S}.db"
_src = sqlite3.connect(DB_PATH)
_dst = sqlite3.connect(backup_path)
_src.backup(_dst)
_dst.close()
_src.close()
print(f"Backed up current database to {backup_path}")

from fastapi.testclient import TestClient  # noqa: E402
from backend.main import app  # noqa: E402
from backend.database import SessionLocal  # noqa: E402
from backend.models import (  # noqa: E402
    Attendant, Member, Guest, Booking, BookingCharge, Room, RoomStatus, BookingStatus, ClientCategory,
    MessCategory, MemberStatus, DiningStatus, MealAttendance, MealType, AttendanceStatus, MenuItem, KitchenOrder,
    InventoryCategory, InventoryItem, StockBatch, StockMovement, WasteLog, WasteCategory, CycleCount, Vendor,
    Expense, Event, EventMenuItem, EventSetMenu, EventSetMenuItem, EventStatus, EventBillingType, SecurityLog, IncidentReport, AlertSeverity,
    Invoice, InvoicePayment, MessBill, MessBillPayment, PaymentReceipt, CustomerCredit, User, Directive, Role,
)
from backend.services.room_pricing import compute_booking_price  # noqa: E402

random.seed(42)
TODAY = date.today()
NOW = datetime.now()
db = SessionLocal()
client = TestClient(app)
users = {u.username: u for u in db.query(User).all()}


def login(username):
    r = client.post("/api/auth/login", json={"username": username, "password": "123456"})
    r.raise_for_status()
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


CLERK, KITCHEN, MANAGER = login("clerk"), login("kitchen"), login("manager")


def api(method, path, headers, **kw):
    r = client.request(method, "/api" + path, headers=headers, **kw)
    if r.status_code >= 400:
        print(f"  ! {method} {path} -> {r.status_code}: {r.text[:200]}")
        return None
    return r.json()


def at(d: date, hour=12, minute=0) -> datetime:
    return datetime.combine(d, time(hour, minute))


def months_back(n: int) -> date:
    y, m = TODAY.year, TODAY.month - n
    while m <= 0:
        m += 12
        y -= 1
    return date(y, m, 1)


FIRST_DAY = months_back(5)  # ~6 months of history
uid = lambda name: users[name].id  # noqa: E731
print("Seeding rich demo data...")

# ------------------------------------------------------------ attendants --
att_names = [("Shakeel Ahmed", "morning"), ("Rashid Mehmood", "morning"), ("Bashir Khan", "evening"),
             ("Ghulam Abbas", "evening"), ("Saleem Akhtar", "night"), ("Nazir Hussain", "morning")]
attendants = []
for i, (n, shift) in enumerate(att_names):
    a = db.query(Attendant).filter(Attendant.full_name == n).first() or Attendant(full_name=n, shift=shift, phone=f"0300-55{i}12{i}4")
    a.on_duty = i < 3
    a.on_duty_since = NOW - timedelta(hours=2 + i) if i < 3 else None
    db.add(a)
    attendants.append(a)
db.commit()

# --------------------------------------------------------------- members --
RANKS_OFF = ["Lt Col", "Maj", "Maj", "Capt", "Capt", "Lt", "Col", "Brig", "Maj", "Capt", "Lt Col", "Maj"]
RANKS_JCO = ["Sub Maj", "Sub", "Sub", "Nb Sub", "Nb Sub", "Sub", "Nb Sub"]
RANKS_OR = ["Hav", "Nk", "L/Nk", "Hav", "Sep"]
FIRST = ["Ahmed", "Bilal", "Faisal", "Hamza", "Imran", "Kashif", "Naveed", "Omer", "Qasim", "Raza", "Saad", "Tariq",
         "Usman", "Waqas", "Yasir", "Zubair", "Adnan", "Fahad", "Junaid", "Shahid", "Asad", "Haris", "Danish", "Ali"]
LAST = ["Khan", "Malik", "Qureshi", "Butt", "Chaudhry", "Abbasi", "Raja", "Mirza", "Sheikh", "Awan", "Niazi", "Cheema",
        "Gondal", "Bajwa", "Shah", "Rana"]
UNITS = ["1 EME Bn", "EME Dte", "502 Wksp", "GHQ", "10 Corps", "EME Centre", "HQ 111 Bde", "MIST"]
members = []
n = 0
for cat, ranks in ((MessCategory.OFFICERS, RANKS_OFF), (MessCategory.JCOS, RANKS_JCO), (MessCategory.ORS, RANKS_OR)):
    for r in ranks:
        n += 1
        svc = f"PA-{61000 + n}" if cat == MessCategory.OFFICERS else f"JC-{72000 + n}" if cat == MessCategory.JCOS else f"OR-{83000 + n}"
        m = db.query(Member).filter(Member.service_number == svc).first()
        if not m:
            m = Member(service_number=svc, full_name=f"{random.choice(FIRST)} {random.choice(LAST)}", rank=r,
                       unit=random.choice(UNITS), mess_category=cat, phone=f"0333-{random.randint(1000000, 9999999)}",
                       status=MemberStatus.ACTIVE, dining_status=DiningStatus.DINING)
            if n in (3, 15):
                m.is_womens_bloc = True
                m.full_name = random.choice(["Ayesha", "Sana", "Hira", "Mahnoor"]) + " " + random.choice(LAST)
            if n == 22:
                m.dining_status = DiningStatus.NON_DINING
            if n in (2, 9):
                m.custom_discount_rate = 10
            db.add(m)
        members.append(m)
db.commit()
dining_members = [m for m in members if m.dining_status == DiningStatus.DINING]

# ---------------------------------------------------------------- guests --
guest_ids = []
for i in range(40):
    cnic = f"3{random.randint(1000, 9999)}-{random.randint(1000000, 9999999)}-{random.randint(1, 9)}"
    g = Guest(full_name=f"{random.choice(FIRST)} {random.choice(LAST)}", phone=f"03{random.randint(10, 49)}-{random.randint(1000000, 9999999)}",
              id_type="CNIC", id_number=cnic, unit_address=random.choice(UNITS + ["Lahore", "Karachi", "Peshawar", "Multan", "Quetta"]),
              created_at=at(FIRST_DAY + timedelta(days=random.randint(0, 150))))
    db.add(g)
    db.flush()
    guest_ids.append(g.id)
db.commit()
guests = db.query(Guest).filter(Guest.id.in_(guest_ids)).all()

# -------------------------------------------------- vendors & stock items --
vendor_names = ["CSD - Canteen Stores Department", "Al-Madina Traders", "Rawal Poultry Farm", "Sabzi Mandi Wholesale",
                "Nestle Distributor", "Metro Cash & Carry", "Haji Ghee Store", "Clean-Pro Supplies"]
vendors = {}
for vn in vendor_names:
    v = db.query(Vendor).filter(Vendor.name == vn).first() or Vendor(name=vn, phone=f"051-{random.randint(4000000, 5999999)}", is_active=True)
    db.add(v)
    db.flush()
    vendors[vn] = v
cats = {c.name: c for c in db.query(InventoryCategory).all()}
for cn in ["Spices & Condiments", "Oils & Ghee"]:
    if cn not in cats:
        cats[cn] = InventoryCategory(name=cn)
        db.add(cats[cn])
db.flush()

# (sku, name, category, unit, reorder, base price, trend %/month, volatility, vendor, perishable_days)
STOCK = [
    ("ATTA-01", "Atta (Wheat Flour)", "Dry Goods", "kg", 80, 120, 1.5, 0.03, "Al-Madina Traders", None),
    ("RICE-02", "Sella Rice", "Dry Goods", "kg", 40, 310, 1.0, 0.04, "Metro Cash & Carry", None),
    ("SUGAR-01", "Sugar", "Dry Goods", "kg", 30, 150, 3.5, 0.05, "CSD - Canteen Stores Department", None),
    ("DAAL-MAS", "Daal Mash", "Dry Goods", "kg", 15, 420, 2.0, 0.06, "Al-Madina Traders", None),
    ("DAAL-CHN", "Daal Chana", "Dry Goods", "kg", 15, 280, 1.0, 0.04, "Al-Madina Traders", None),
    ("GHEE-01", "Banaspati Ghee", "Oils & Ghee", "kg", 25, 520, 4.0, 0.03, "Haji Ghee Store", None),
    ("OIL-01", "Cooking Oil", "Oils & Ghee", "liter", 25, 560, 3.0, 0.03, "Metro Cash & Carry", None),
    ("CHKN-02", "Chicken (Live Weight)", "Meat & Poultry", "kg", 20, 520, 0.0, 0.18, "Rawal Poultry Farm", 3),
    ("MUTT-01", "Mutton", "Meat & Poultry", "kg", 10, 2200, 1.5, 0.05, "Rawal Poultry Farm", 3),
    ("BEEF-01", "Beef", "Meat & Poultry", "kg", 10, 1100, 1.0, 0.05, "Rawal Poultry Farm", 3),
    ("POTA-01", "Potatoes", "Fresh Produce", "kg", 40, 90, -1.0, 0.15, "Sabzi Mandi Wholesale", 20),
    ("ONIO-02", "Onions", "Fresh Produce", "kg", 40, 160, 2.0, 0.30, "Sabzi Mandi Wholesale", 25),
    ("TOMA-02", "Tomatoes", "Fresh Produce", "kg", 25, 140, 0.0, 0.40, "Sabzi Mandi Wholesale", 7),
    ("GARL-01", "Garlic", "Fresh Produce", "kg", 5, 650, 2.0, 0.12, "Sabzi Mandi Wholesale", 30),
    ("GING-01", "Ginger", "Fresh Produce", "kg", 5, 800, 3.0, 0.15, "Sabzi Mandi Wholesale", 30),
    ("MILK-02", "Fresh Milk", "Dairy", "liter", 40, 210, 1.0, 0.02, "Nestle Distributor", 4),
    ("YOGT-01", "Yogurt", "Dairy", "kg", 15, 240, 1.0, 0.03, "Nestle Distributor", 6),
    ("EGGS-02", "Eggs", "Dairy", "dozen", 15, 330, 2.0, 0.10, "Rawal Poultry Farm", 14),
    ("TEA-01", "Tea Leaves", "Beverages", "kg", 5, 1650, 2.5, 0.02, "CSD - Canteen Stores Department", None),
    ("SPCE-01", "Mixed Spices (Masala)", "Spices & Condiments", "kg", 3, 1800, 1.0, 0.04, "Al-Madina Traders", None),
    ("SALT-01", "Salt", "Spices & Condiments", "kg", 10, 60, 0.5, 0.01, "Metro Cash & Carry", None),
    ("DETG-01", "Detergent", "Cleaning Supplies", "kg", 10, 380, 1.0, 0.03, "Clean-Pro Supplies", None),
    ("DISH-01", "Dishwash Liquid", "Cleaning Supplies", "liter", 8, 450, 1.0, 0.03, "Clean-Pro Supplies", None),
    ("TISS-01", "Tissue Rolls", "Cleaning Supplies", "pack", 10, 900, 0.5, 0.02, "Clean-Pro Supplies", None),
]
items = {}
for sku, name, cat, unit, reorder, base, trend, vol, vendor, perish in STOCK:
    it = db.query(InventoryItem).filter(InventoryItem.sku == sku).first() or InventoryItem(
        sku=sku, name=name, category_id=cats[cat].id, unit=unit, reorder_level=reorder, reorder_quantity=reorder * 2)
    db.add(it)
    db.flush()
    items[sku] = (it, base, trend, vol, vendors[vendor], perish)
db.commit()

batch_no = 1000
for sku, (it, base, trend, vol, vendor, perish) in items.items():
    d = FIRST_DAY + timedelta(days=random.randint(0, 6))
    k = 0
    while d <= TODAY:
        months = (d - FIRST_DAY).days / 30
        price = base * (1 + trend / 100) ** months * (1 + random.uniform(-vol, vol))
        if sku == "TOMA-02" and abs((d - (TODAY - timedelta(days=50))).days) < 8:
            price *= 2.6  # the tomato crisis everyone remembers
        if sku == "ONIO-02" and (TODAY - d).days < 20:
            price *= 1.45  # onions shot up this month
        qty = round(it.reorder_level * random.uniform(1.2, 2.4), 1)
        recent = (TODAY - d).days < 15
        batch_no += 1
        remaining = 0.0
        if recent:
            remaining = qty * random.uniform(0.3, 0.9)
        b = StockBatch(item_id=it.id, batch_number=f"B{batch_no}", quantity=round(remaining, 1), unit_cost=round(price, 2),
                       vendor_id=vendor.id, received_date=d, created_at=at(d, 9, 30), is_active=True,
                       expiry_date=(d + timedelta(days=perish)) if perish else None)
        db.add(b)
        db.flush()
        # The batch's purchased quantity drives spend reports (qty x cost);
        # keep the bought quantity as the batch quantity for older batches so
        # month spend is realistic, and mark them consumed via a movement.
        if not recent:
            b.quantity = qty
            b.is_active = False
        db.add(StockMovement(batch_id=b.id, item_id=it.id, movement_type="receipt", quantity=qty,
                             reference_type="intake", created_by=uid("kitchen"), created_at=at(d, 9, 30)))
        k += 1
        d += timedelta(days=random.choice([9, 12, 14, 16]))
db.commit()
# make a few items low / out, one dairy batch expiring, one expired
for sku in ("GARL-01", "TISS-01"):
    for b in db.query(StockBatch).filter(StockBatch.item_id == items[sku][0].id, StockBatch.is_active == True).all():  # noqa: E712
        b.quantity = round(items[sku][0].reorder_level * 0.4, 1)
for b in db.query(StockBatch).filter(StockBatch.item_id == items["SALT-01"][0].id, StockBatch.is_active == True).all():  # noqa: E712
    b.quantity = 0
yb = db.query(StockBatch).filter(StockBatch.item_id == items["YOGT-01"][0].id).order_by(StockBatch.created_at.desc()).first()
if yb:
    yb.is_active, yb.quantity, yb.expiry_date = True, 6, TODAY + timedelta(days=2)
mb = db.query(StockBatch).filter(StockBatch.item_id == items["MILK-02"][0].id).order_by(StockBatch.created_at.desc()).first()
if mb:
    mb.is_active, mb.quantity, mb.expiry_date = True, 8, TODAY - timedelta(days=1)
db.commit()

# The original demo seed used dollar-style prices (chicken Rs 8/kg, milk
# Rs 1.20, rice Rs 2.50 then Rs 60) - realistic rupee prices so the price
# charts and stock value read sensibly.
LEGACY_PRICES = {"RICE-001": (295, 318), "CHKN-001": (480, 480), "MILK-001": (200, 200), "ONION-001": (150, 150),
                 "TOM-001": (130, 130), "COF-001": (3800, 3800), "BUTTER-001": (1650, 1650), "EGGS-001": (320, 320)}
for sku, (first_price, last_price) in LEGACY_PRICES.items():
    it = db.query(InventoryItem).filter(InventoryItem.sku == sku).first()
    if not it:
        continue
    bs = db.query(StockBatch).filter(StockBatch.item_id == it.id).order_by(StockBatch.created_at).all()
    for i, b in enumerate(bs):
        if float(b.unit_cost or 0) < 100 or sku in ("RICE-001", "BUTTER-001"):
            b.unit_cost = last_price if i == len(bs) - 1 else first_price
db.commit()

# waste + stock counts
WASTE = [("TOMA-02", WasteCategory.SPOILAGE, "rotten in the heat"), ("MILK-02", WasteCategory.EXPIRED, "past date"),
         ("CHKN-02", WasteCategory.OVER_PREP, "cooked for 40, 28 came"), ("POTA-01", WasteCategory.SPOILAGE, "sprouted"),
         ("EGGS-02", WasteCategory.DAMAGE, "tray dropped"), ("YOGT-01", WasteCategory.EXPIRED, None),
         ("ONIO-02", WasteCategory.SPOILAGE, "wet sacks"), ("MUTT-01", WasteCategory.OVER_PREP, "dinner leftover")]
for i in range(26):
    sku, cat, note = random.choice(WASTE)
    it, base = items[sku][0], items[sku][1]
    qty = round(random.uniform(0.5, 6), 1)
    db.add(WasteLog(item_id=it.id, quantity=qty, category=cat, note=note, cost=round(qty * base, 2), logged_by=uid("kitchen"),
                    created_at=at(FIRST_DAY + timedelta(days=random.randint(0, (TODAY - FIRST_DAY).days)), 21)))
for sku in random.sample(list(items), 10):
    it = items[sku][0]
    expected = round(random.uniform(10, 60), 1)
    actual = round(expected + random.choice([0, 0, -1.5, -3, -0.5, 1, -6]), 1)
    var = round(actual - expected, 1)
    db.add(CycleCount(item_id=it.id, expected_quantity=expected, actual_quantity=actual, variance=var,
                      variance_percentage=round(var / expected * 100, 1), counted_by=uid("kitchen"),
                      status=random.choice(["approved", "approved", "pending"]),
                      notes="monthly count", created_at=at(TODAY - timedelta(days=random.randint(1, 60)), 17)))
db.commit()

# -------------------------------------------------------------- expenses --
for k in range(6):
    m0 = months_back(5 - k)
    for name, cat, lo, hi, day in [("WAPDA electricity bill", "Electricity", 85000, 140000, 8), ("SNGPL gas bill", "Gas", 30000, 65000, 10),
                                   ("Water tanker x6", "Water", 9000, 14000, 15), ("Generator diesel", "Gas", 18000, 42000, 20)]:
        dd = m0 + timedelta(days=day - 1)
        if dd <= TODAY:
            db.add(Expense(name=name, category=cat, amount=random.randint(lo, hi), expense_date=dd, created_by=uid("clerk"),
                           bill_reference_no=f"REF-{random.randint(100000, 999999)}", created_at=at(dd, 11)))
    for name, cat in random.sample([("Plumber - kitchen sink", "Repairs"), ("AC gas refill Room 7", "Repairs"), ("Painter - corridor", "Repairs"),
                                    ("Cleaning supplies top-up", "Cleaning Supplies"), ("Pickup hire - mandi", "Transport"),
                                    ("Electrician - geyser", "Repairs"), ("Fumigation", "Miscellaneous")], 3):
        dd = m0 + timedelta(days=random.randint(1, 26))
        if dd <= TODAY:
            db.add(Expense(name=name, category=cat, amount=random.randint(2500, 18000), expense_date=dd, created_by=uid("clerk"), created_at=at(dd, 14)))
db.commit()

# ----------------------------------------------------------------- menu ---
menu = db.query(MenuItem).filter(MenuItem.is_active == True).all()  # noqa: E712
by_meal = {mt: [m for m in menu if m.meal_type == mt and float(m.price or 0) > 0] for mt in MealType}
for name in ("Fresh Fruit Plate", "Green Salad", "Raita"):
    mi = db.query(MenuItem).filter(MenuItem.name == name).first()
    if mi:
        mi.is_cooked = False
db.commit()


def add_meals(*, booking_id=None, member_id=None, guest_id=None, start: date, end: date, p=0.75):
    d = start
    while d <= end:
        for mt in (MealType.BREAKFAST, MealType.LUNCH, MealType.DINNER):
            if random.random() > p or not by_meal.get(mt):
                continue
            future = d > TODAY or (d == TODAY and mt == MealType.DINNER)
            status = AttendanceStatus.BOOKED if future else (AttendanceStatus.NO_SHOW if random.random() < 0.04 else AttendanceStatus.ATTENDED)
            db.add(MealAttendance(booking_id=booking_id, member_id=member_id, guest_id=guest_id, date=d, meal_type=mt,
                                  menu_item_id=random.choice(by_meal[mt]).id, status=status, booked_at=at(d, 7),
                                  marked_at=None if future else at(d, 14)))
        d += timedelta(days=1)


# --------------------------------------------------------- member meals ---
for m in dining_members:
    add_meals(member_id=m.id, start=months_back(3), end=TODAY, p=random.uniform(0.45, 0.9))
db.commit()
print("  members, guests, stock, waste, counts, expenses, meals")

# ------------------------------------------------------------- bookings ---
rooms = [r for r in db.query(Room).filter(Room.is_active == True).all()]  # noqa: E712
hra_rooms = rooms[:4]
guest_rooms = rooms[4:]
REF = [0]


def new_ref(d):
    REF[0] += 1
    return f"BK-{d:%Y%m%d}-R{REF[0]:03d}"


def make_booking(*, guest, room, ci, co, status, source="walk_in", category="serving_officer", rank=None, duty="visit",
                 mattress=0, member=None):
    price = compute_booking_price(db, room, check_in=ci, check_out=co, client_category=category, nature_of_duty=duty,
                                  rank=rank, mattress_count=mattress, member_id=member.id if member else None)
    b = Booking(booking_reference=new_ref(ci), guest_name=(member.full_name if member else guest.full_name),
                guest_phone=None if member else guest.phone, guest_id_type="CNIC", guest_id_number=None if member else guest.id_number,
                guest_id=None if member else guest.id, member_id=member.id if member else None, room_id=room.id,
                check_in=ci, check_out=co, status=status, total_amount=price["total"], rate_breakdown=json.dumps(price),
                client_category=ClientCategory(category), rank=rank or (member.rank if member else None),
                unit_address=None if member else guest.unit_address, nature_of_duty=duty, mattress_count=mattress,
                source=source, attendant_id=random.choice(attendants).id, processed_by=uid("booking"),
                actual_check_in=at(ci, 14), created_at=at(ci - timedelta(days=random.randint(0, 6)), 10))
    if source == "online":
        b.online_voucher_no = f"AGV-{random.randint(10000, 99999)}"
        b.advance_payment_amount = price["total"]
        b.advance_paid_at = ci - timedelta(days=random.randint(1, 10))
    if status == BookingStatus.CHECKED_OUT:
        b.actual_check_out = at(co, 11)
    db.add(b)
    db.flush()
    return b


GUEST_RANKS = ["Maj", "Capt", "Lt Col", "Col", "Mr", "Lt", "Brig", "Dr", "Sqn Ldr", "Cdr"]
CATS = ["serving_officer", "serving_officer", "retired_officer", "civilian", "non_member_non_civilian"]

# HRA residents (members living in)
for m, room in zip([members[0], members[4], members[12], members[5]], hra_rooms):
    if not db.query(Booking).filter(Booking.member_id == m.id, Booking.status == BookingStatus.CHECKED_IN).first():
        m.is_hra, m.hra_stay_type = True, "in_mess"
        make_booking(guest=None, room=room, ci=months_back(4), co=TODAY + timedelta(days=300), status=BookingStatus.CHECKED_IN,
                     duty="hra", category="permanent_member", member=m)
        room.status = RoomStatus.OCCUPIED
db.commit()

# history: checked-out stays across six months
history = []
cursor = FIRST_DAY
gi = 0
while cursor < TODAY - timedelta(days=3):
    for _ in range(random.choice([2, 3, 3, 4])):
        room = random.choice(guest_rooms)
        nights = random.choice([1, 1, 2, 2, 3, 4, 5, 7])
        ci = cursor + timedelta(days=random.randint(0, 5))
        co = ci + timedelta(days=nights)
        if co >= TODAY - timedelta(days=1):
            continue
        g = guests[gi % len(guests)]
        gi += 1
        b = make_booking(guest=g, room=room, ci=ci, co=co, status=BookingStatus.CHECKED_OUT,
                         source="online" if random.random() < 0.25 else "walk_in", category=random.choice(CATS),
                         rank=random.choice(GUEST_RANKS), duty=random.choice(["visit", "visit", "leave", "official_duty"]),
                         mattress=1 if random.random() < 0.15 else 0)
        add_meals(booking_id=b.id, start=ci, end=co - timedelta(days=0), p=0.6)
        if random.random() < 0.35:
            db.add(BookingCharge(booking_id=b.id, head=random.choice(["Dhobi", "Breakage", "Extra Messing"]),
                                 amount=random.choice([300, 450, 800, 1200]), is_mess_charge=False, created_at=at(ci + timedelta(days=1), 18)))
        if random.random() < 0.4:
            mi = random.choice(menu)
            db.add(KitchenOrder(menu_item_id=mi.id, quantity_ordered=random.choice([1, 2]), status="served", is_ala_carte=True,
                                consumer_type="guest", booking_id=b.id, unit_price=float(mi.price or 350), source="manual",
                                ordered_by=uid("kitchen"), created_at=at(ci, 20)))
        history.append(b)
    cursor += timedelta(days=random.randint(4, 7))
db.commit()
print(f"  {len(history)} past stays created; billing them through checkout...")


def backdate_invoices(booking: Booking, when: datetime):
    for inv in db.query(Invoice).filter(Invoice.booking_id == booking.id).all():
        inv.created_at, inv.issue_date, inv.due_date = when, when.date(), when.date() + timedelta(days=7)
        inv.bill_made_at = when + timedelta(minutes=20)
    db.commit()


PAY_PATTERNS = [
    [("Cash Deposit", 1.0)], [("Cash Deposit", 1.0)], [("Online/AG Branch", 1.0)], [("Bank Transfer", 1.0)],
    [("Cash Deposit", 0.4), ("Online/AG Branch", 0.6)], [("Cash Deposit", 0.5), ("Bank Transfer", 0.5)],
]


def backdate_receipt(receipt_id: int, when: datetime):
    r = db.get(PaymentReceipt, receipt_id)
    if r:
        r.created_at = when
    for p in db.query(InvoicePayment).filter(InvoicePayment.receipt_id == receipt_id).all():
        p.created_at = when
    for p in db.query(MessBillPayment).filter(MessBillPayment.receipt_id == receipt_id).all():
        p.created_at = when
    for c in db.query(CustomerCredit).filter(CustomerCredit.receipt_id == receipt_id).all():
        c.created_at = when
    db.commit()


def settle(kind, cid, bill_refs, amount, when, pattern=None, overpay=0.0, voucher_seed=0):
    pattern = pattern or random.choice(PAY_PATTERNS)
    parts = []
    total = round(amount + overpay, 2)
    for i, (method, share) in enumerate(pattern):
        # whole rupees for the split, exact remainder on the last part so the
        # bill clears to the paisa (no stray "part paid by Rs 0.40")
        amt = round(total * share, 0) if i < len(pattern) - 1 else round(total - sum(p["amount"] for p in parts), 2)
        if amt <= 0:
            continue
        part = {"method": method, "amount": amt}
        if method == "Online/AG Branch":
            part["voucher_number"] = f"AGV-{random.randint(10000, 99999)}"
        elif method == "Bank Transfer":
            part["voucher_number"] = f"CHQ-{random.randint(100000, 999999)}"
        parts.append(part)
    res = api("POST", f"/accounts/customers/{kind}/{cid}/settle", CLERK, json={"bills": bill_refs, "parts": parts})
    if res:
        backdate_receipt(res["receipt_id"], when)
    return res


billed = 0
for b in history:
    res = api("POST", f"/billing/bookings/{b.id}/instant-checkout", CLERK, json={})
    if not res:
        continue
    billed += 1
    when = at(b.check_out, 11, random.randint(0, 59))
    backdate_invoices(b, when)
    # online advance payment dated when it was really paid
    for p in db.query(InvoicePayment).join(Invoice).filter(Invoice.booking_id == b.id).all():
        if p.method == "Online/AG Branch" and p.receipt_id is None:
            p.created_at = at(b.advance_paid_at or b.check_in, 10)
    db.commit()
    invs = db.query(Invoice).filter(Invoice.booking_id == b.id).all()
    due = sum(float(i.total_amount) - float(i.amount_paid or 0) for i in invs)
    refs = [{"type": "invoice", "id": i.id} for i in invs if float(i.total_amount) - float(i.amount_paid or 0) > 0.01]
    if not refs or due <= 0:
        continue
    roll = random.random()
    recent = (TODAY - b.check_out).days < 25
    if roll < 0.08 and recent:
        continue  # left unpaid - shows as outstanding
    if roll < 0.20:
        settle("guest", b.guest_id, refs, due * random.choice([0.4, 0.5, 0.6]), when + timedelta(minutes=30))  # part paid
    elif roll < 0.24:
        settle("guest", b.guest_id, refs, due, when + timedelta(minutes=30), overpay=random.choice([1000, 2000, 5000]))  # advance credit
    else:
        settle("guest", b.guest_id, refs, due, when + timedelta(minutes=30))
print(f"  {billed} stays billed and settled (some part-paid, some unpaid, some with advance credit)")

# -------------------------------------------------- current in-house guests
current = []
plan = [(-3, 0), (-2, 0), (-5, 0), (-4, -1), (-1, 2), (-2, 3), (-6, 4), (-1, 1), (-3, 5), (0, 2)]
used_rooms = set()
for k, (ci_off, co_off) in enumerate(plan):
    room = next(r for r in guest_rooms if r.id not in used_rooms and not db.query(Booking).filter(
        Booking.room_id == r.id, Booking.status == BookingStatus.CHECKED_IN).first())
    used_rooms.add(room.id)
    g = guests[(gi + k) % len(guests)]
    ci, co = TODAY + timedelta(days=ci_off), TODAY + timedelta(days=co_off)
    b = make_booking(guest=g, room=room, ci=ci, co=co, status=BookingStatus.CHECKED_IN, source="online" if k in (2, 6) else "walk_in",
                     category=random.choice(CATS), rank=random.choice(GUEST_RANKS), duty=random.choice(["visit", "leave", "official_duty"]))
    room.status, room.housekeeping_status = RoomStatus.OCCUPIED, "clean"
    add_meals(booking_id=b.id, start=ci, end=TODAY, p=0.7)
    if k % 3 == 0:
        db.add(BookingCharge(booking_id=b.id, head="Dhobi", amount=random.choice([300, 600]), is_mess_charge=False))
    current.append(b)
# upcoming arrivals and a couple of rooms out of action
for k in range(5):
    room = next(r for r in guest_rooms if r.id not in used_rooms)
    used_rooms.add(room.id)
    g = guests[(gi + 20 + k) % len(guests)]
    ci = TODAY + timedelta(days=k % 3)
    b = make_booking(guest=g, room=room, ci=ci, co=ci + timedelta(days=random.choice([2, 3, 4])), status=BookingStatus.CONFIRMED,
                     source="online" if k == 1 else "walk_in", rank=random.choice(GUEST_RANKS))
    b.actual_check_in = None
    room.status = RoomStatus.RESERVED
maint = [r for r in guest_rooms if r.id not in used_rooms][:2]
for r in maint:
    r.status, r.housekeeping_status, r.notes = RoomStatus.MAINTENANCE, "dirty", "AC repair / repaint"
    r.maintenance_until = TODAY + timedelta(days=3)
for r in [r for r in guest_rooms if r.id not in used_rooms and r not in maint][:3]:
    r.housekeeping_status = "dirty"
db.commit()
print(f"  {len(current)} guests in-house (some leaving today / overdue), 5 arrivals booked")

# --------------------------------------------------------- member bills ---
for back in (3, 2, 1):
    m0 = months_back(back)
    gen = api("POST", f"/mess-billing/generate?month={m0.month}&year={m0.year}", CLERK)
    if not gen:
        continue
    bills = db.query(MessBill).filter(MessBill.month == m0.month, MessBill.year == m0.year).all()
    gen_at = at(months_back(back - 1), 10)
    for bill in bills:
        if bill.status.value == "draft":
            api("POST", f"/mess-billing/bills/{bill.id}/make-bill", CLERK)
    db.expire_all()
    for bill in db.query(MessBill).filter(MessBill.month == m0.month, MessBill.year == m0.year).all():
        bill.generated_at, bill.bill_made_at = gen_at, gen_at
    db.commit()
    for bill in db.query(MessBill).filter(MessBill.month == m0.month, MessBill.year == m0.year).all():
        due = float(bill.total_amount) - float(bill.amount_paid or 0)
        if due <= 0.01:
            continue
        roll = random.random()
        pay_at = gen_at + timedelta(days=random.randint(2, 12), hours=random.randint(0, 6))
        if pay_at > NOW:
            pay_at = NOW - timedelta(hours=1)
        if back == 1 and roll < 0.25:
            continue  # last month still unpaid for some
        if roll < 0.08:
            continue  # chronic arrears
        share = random.choice([0.5, 0.6]) if roll < 0.2 else 1.0
        settle("member", bill.member_id, [{"type": "mess_bill", "id": bill.id}], due * share, pay_at)
print("  3 months of member mess bills generated, issued and mostly paid")

# member advance deposits
for m in random.sample(dining_members, 3):
    settle("member", m.id, [], random.choice([5000, 10000, 15000]), NOW - timedelta(days=random.randint(1, 9)),
           pattern=[("Online/AG Branch", 1.0)])

# ------------------------------------------------------ walk-in diners ----
walkins = []
for k in range(4):
    w = api("POST", "/kitchen/walk-ins", KITCHEN, json={"full_name": f"{random.choice(FIRST)} {random.choice(LAST)}", "phone": f"0312-{random.randint(1000000, 9999999)}"})
    if w:
        walkins.append(w["id"])
        add_meals(guest_id=w["id"], start=TODAY - timedelta(days=random.randint(0, 2)), end=TODAY, p=0.5)
db.commit()
# an older walk-in with a billed + voided mess bill, and one billed + paid
old_walkins = []
for k in range(2):
    g = guests[-(k + 1)]
    add_meals(guest_id=g.id, start=TODAY - timedelta(days=12 + k), end=TODAY - timedelta(days=11 + k), p=1.0)
    db.commit()
    res = api("POST", f"/billing/guests/{g.id}/mess-bill", CLERK, json={})
    if res:
        old_walkins.append(res["invoices"][0]["id"])
if old_walkins:
    api("POST", f"/billing/invoices/{old_walkins[0]}/void?reason=Duplicate%20bill%20-%20entered%20twice", CLERK)
if len(old_walkins) > 1:
    inv = db.get(Invoice, old_walkins[1])
    settle("guest", inv.guest_id, [{"type": "invoice", "id": inv.id}], float(inv.total_amount), NOW - timedelta(days=10), pattern=[("Cash Deposit", 1.0)])

# ------------------------------------------------- kitchen order desk -----
menu_items = [m for m in menu if float(m.price or 0) > 0]


def order(body, advance):
    o = api("POST", "/kitchen/orders", KITCHEN, json={**body, "is_ala_carte": True})
    if not o:
        return None
    if advance in ("cooking", "served"):
        api("POST", f"/kitchen/orders/{o['id']}/start-cooking", KITCHEN)
    if advance == "served":
        api("POST", f"/kitchen/orders/{o['id']}/complete", KITCHEN)
    return o


SPECIALS = [("Mutton Karahi (half)", 1800, True), ("Chicken Handi", 1200, True), ("Fish Fry", 1500, True),
            ("Fruit Chaat", 350, False), ("Lassi (jug)", 400, False), ("Beef Pulao", 900, True), ("Kheer", 300, True)]
for k, b in enumerate(current):
    for j in range(random.randint(1, 4)):
        state = random.choice(["served", "served", "cooking", "pending"])
        if random.random() < 0.35:
            name, price, cooked = random.choice(SPECIALS)
            order({"custom_name": name, "custom_price": price, "is_cooked": cooked, "booking_id": b.id,
                   "quantity_ordered": random.choice([1, 1, 2])}, state)
        else:
            order({"menu_item_id": random.choice(menu_items).id, "booking_id": b.id, "quantity_ordered": random.choice([1, 2])}, state)
for m in random.sample(dining_members, 8):
    order({"menu_item_id": random.choice(menu_items).id, "member_id": m.id}, random.choice(["served", "served", "pending", "cooking"]))
for w in walkins:
    for j in range(random.randint(1, 3)):
        name, price, cooked = random.choice(SPECIALS)
        order({"custom_name": name, "custom_price": price, "is_cooked": cooked, "guest_id": w}, random.choice(["served", "served", "pending"]))
# one order running late
late = db.query(KitchenOrder).filter(KitchenOrder.is_ala_carte == True, KitchenOrder.status == "pending").first()  # noqa: E712
if late:
    late.due_at = NOW - timedelta(minutes=25)
    late.created_at = NOW - timedelta(minutes=70)
db.commit()
# the kitchen has already sent one departing guest's and one walk-in's food bill
for b in current:
    if b.check_out <= TODAY:
        open_ids = [o.id for o in db.query(KitchenOrder).filter(KitchenOrder.booking_id == b.id,
                                                              KitchenOrder.status.in_(["pending", "cooking", "late"])).all()]
        for oid in open_ids:
            api("POST", f"/kitchen/orders/{oid}/complete", KITCHEN)
        api("POST", f"/kitchen/desk/room/{b.id}/send-to-clerk", KITCHEN, json={"note": "All served, nothing pending"})
        break
if walkins:
    for o in db.query(KitchenOrder).filter(KitchenOrder.guest_id == walkins[0], KitchenOrder.status.in_(["pending", "cooking", "late"])).all():
        api("POST", f"/kitchen/orders/{o.id}/complete", KITCHEN)
    api("POST", f"/kitchen/desk/walk_in/{walkins[0]}/send-to-clerk", KITCHEN, json={})
print("  kitchen orders in every state, walk-ins, two bills sent to the clerk")

# -------------------------------------------- approvals & corrections ------
made = db.query(Invoice).filter(Invoice.bill_made_at.isnot(None), Invoice.status != "VOID").order_by(Invoice.created_at.desc()).limit(5).all()
for inv in made[:2]:
    it = inv.items[0] if inv.items else None
    if it:
        api("POST", f"/billing/invoice-items/{it.id}/edit-request", CLERK, json={
            "proposed_description": it.description, "proposed_unit_price": round(float(it.unit_price) * 0.9, 0),
            "reason": "Guest disputes one night - arrived after midnight"})
api("POST", "/kitchen/menu", KITCHEN, json={"name": "Chicken Biryani (Friday special)", "price": 450, "meal_type": "lunch",
                                           "day_of_week": "friday", "reason": "Requested by members"})

# ------------------------------------------------------ events ------------
HALLS = ["Main Hall", "Lawn", "Ladies Club Hall", "Conference Room"]
for k, (title, off, status, head) in enumerate([
    ("Annual EME Corps Dinner", -40, EventStatus.COMPLETED, 220), ("Retirement Dinner - Brig Sahib", -12, EventStatus.COMPLETED, 80),
    ("Unit Change of Command Lunch", 3, EventStatus.MENU_SET, 120), ("Wedding Reception (Capt Hamza)", 9, EventStatus.BOOKED, 300),
    ("Ladies Club Monthly Tea", 15, EventStatus.BOOKED, 45), ("Seminar - Workshop Safety", 1, EventStatus.PREPARING, 60),
]):
    ev = Event(title=title, guest_id=guests[k].id, hall_name=HALLS[k % 4], capacity=head + 40, headcount=head,
               event_date=TODAY + timedelta(days=off), requirements="Sound system, stage", arrangement="Round tables",
               billing_type=EventBillingType.SINGLE_PAYER if k % 2 else EventBillingType.SPLIT, status=status,
               created_by=uid("deputy"))
    db.add(ev)
    db.flush()
    for dish, price in [("Chicken Biryani", 450), ("Mutton Qorma", 700), ("Zarda", 180), ("Soft drinks", 120)]:
        # Food is priced per head and billed for max(booked, served) people
        db.add(EventMenuItem(event_id=ev.id, dish_name=dish, estimated_price=price, quantity=1, per_head=True))

# Set menus customers start from (Manager/Deputy own them)
for name, desc, dishes in [
    ("Standard Dinner", "Two mains, rice, bread, salad and a sweet",
     [("Chicken Karahi", 450), ("Mutton Qorma", 550), ("Chicken Biryani", 300), ("Naan", 60), ("Raita & Salad", 80), ("Kheer", 120)]),
    ("Hi-Tea", "Evening tea for functions",
     [("Tea / Coffee", 80), ("Chicken Sandwich", 150), ("Samosa", 60), ("Cake slice", 120)]),
]:
    db.add(EventSetMenu(name=name, description=desc, created_by=uid("manager"),
                        items=[EventSetMenuItem(dish_name=d, price_per_head=p, sort_order=i) for i, (d, p) in enumerate(dishes)]))
db.commit()

# ---------------------------------------------- security & incidents ------
for k in range(18):
    b = random.choice(history + current)
    db.add(SecurityLog(event_type=random.choice(["check_in", "check_out", "after_hours_access"]), booking_id=b.id,
                       guest_name=b.guest_name, room_number=next((r.room_number for r in rooms if r.id == b.room_id), None),
                       processed_by=uid("security"), timestamp=at(TODAY - timedelta(days=random.randint(0, 30)), random.randint(0, 23)),
                       notes=random.choice([None, "Late return from leave", "Visitor signed in", "Vehicle pass checked"])))
for title, cat, sev, status, loc in [
    ("Water leakage near Room 12", "safety", AlertSeverity.MEDIUM, "investigating", "First floor corridor"),
    ("Mobile phone reported missing", "theft", AlertSeverity.HIGH, "open", "Dining hall"),
    ("Loud music after 2300 hrs", "disturbance", AlertSeverity.LOW, "resolved", "Room 18"),
    ("Guest slipped on wet floor", "medical", AlertSeverity.MEDIUM, "closed", "Kitchen entrance"),
    ("Unregistered vehicle at gate", "other", AlertSeverity.LOW, "open", "Main gate"),
]:
    db.add(IncidentReport(title=title, description=f"{title}. Reported by duty staff.", location=loc, category=cat, severity=sev,
                          reported_by=uid("security"), status=status,
                          resolution="Handled and logged" if status in ("resolved", "closed") else None,
                          created_at=NOW - timedelta(days=random.randint(0, 20), hours=random.randint(0, 12))))
db.commit()

# ---------------------------------------------------------- directives ----
roles = {r.name: r for r in db.query(Role).all()}
for to, msg in [("Clerk", "Please clear all October member arrears before the 10th - list on my desk."),
                ("Kitchen NCO", "Tomato prices are swinging - buy in smaller lots this week."),
                ("Booking NCO", "VIP arrival tomorrow - keep the DG Suite ready by 1400 hrs.")]:
    if to in roles:
        db.add(Directive(from_user_id=uid("manager"), to_role_id=roles[to].id, message=msg, created_at=NOW - timedelta(hours=random.randint(2, 40))))
db.commit()

db.close()
print("\nDone. Log in as manager / clerk / kitchen / booking / deputy / security (password 123456).")
print(f"To undo: stop the app and copy {backup_path} back over {DB_PATH}")

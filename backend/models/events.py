"""Events domain: a group hall/function booking with a free-text, per-dish
priced menu and a kitchen prep lifecycle - distinct from the guest-Room
Booking flow. Deputy Manager creates/owns the booking (picks the hall/area
and its capacity fresh at booking time - no persistent hall catalog, no
automated double-booking or over-capacity check; postponing or cancelling
for a capacity issue is the booker's own call). Kitchen NCO sets the menu and
advances prep status. Clerk generates the invoice once it's completed."""
from datetime import datetime
from sqlalchemy import Column, Integer, String, Text, Date, DateTime, ForeignKey, Enum, Numeric, Boolean
from sqlalchemy.orm import relationship
from backend.database import Base
from backend.models.enums import EventStatus, EventBillingType


class Event(Base):
    __tablename__ = "events"

    id = Column(Integer, primary_key=True)
    title = Column(String(200), nullable=False)
    guest_id = Column(Integer, ForeignKey("guests.id"), nullable=False)
    hall_name = Column(String(100), nullable=False)
    capacity = Column(Integer, nullable=False)
    headcount = Column(Integer, nullable=False)
    event_date = Column(Date, nullable=False)
    requirements = Column(Text)
    arrangement = Column(Text)
    billing_type = Column(Enum(EventBillingType), default=EventBillingType.SPLIT)
    status = Column(Enum(EventStatus), default=EventStatus.BOOKED)
    # What the event actually cost to put on (food, hall setup, etc.) -
    # logged by Clerk (clerk_desk:edit) separately from the menu's
    # estimated_price total, so the invoice (billed to the guest) can be
    # compared against actual spend to see the event's real margin.
    actual_cost = Column(Numeric(10, 2))
    # People actually served, recorded once the event has happened. Per-head
    # dishes bill the GREATER of this and the booked headcount: the booking
    # is a guaranteed minimum (food was prepared for them), and anyone extra
    # who was served is billed too. Null = not recorded yet (bills headcount).
    served_count = Column(Integer, nullable=True)
    created_by = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    guest = relationship("Guest")
    menu_items = relationship("EventMenuItem", back_populates="event", cascade="all, delete-orphan")


class EventMenuItem(Base):
    """One line of an event's menu/bill, free-text - deliberately not linked
    to the mess's per-plate Menu catalog (events price their own menu).

    per_head lines (the food) are priced per person and billed for the
    event's billable heads - max(headcount, served_count) - so the quantity
    column is ignored for them. Fixed lines (hall rent, decor, a platter)
    bill estimated_price x quantity. Lines created before per_head existed
    stay fixed, so old bills never change."""
    __tablename__ = "event_menu_items"

    id = Column(Integer, primary_key=True)
    event_id = Column(Integer, ForeignKey("events.id"), nullable=False)
    dish_name = Column(String(200), nullable=False)
    estimated_price = Column(Numeric(10, 2), nullable=False)
    quantity = Column(Integer, nullable=False)
    per_head = Column(Boolean, nullable=False, default=False)

    event = relationship("Event", back_populates="menu_items")


class EventSetMenu(Base):
    """A ready-made event menu the customer starts from - e.g. "Standard
    Dinner" - managed by Manager/Deputy Manager (events:approve, the price
    authority). Applying one copies its dishes onto the event as per-head
    lines, which the customer can then edit; the set menu itself is
    untouched. Its per-head price is simply the sum of its dish prices."""
    __tablename__ = "event_set_menus"

    id = Column(Integer, primary_key=True)
    name = Column(String(100), nullable=False)
    description = Column(Text)
    is_active = Column(Boolean, nullable=False, default=True)
    created_by = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    items = relationship("EventSetMenuItem", back_populates="set_menu", cascade="all, delete-orphan",
                         order_by="EventSetMenuItem.sort_order")


class EventSetMenuItem(Base):
    __tablename__ = "event_set_menu_items"

    id = Column(Integer, primary_key=True)
    set_menu_id = Column(Integer, ForeignKey("event_set_menus.id"), nullable=False)
    dish_name = Column(String(200), nullable=False)
    price_per_head = Column(Numeric(10, 2), nullable=False)
    sort_order = Column(Integer, nullable=False, default=0)

    set_menu = relationship("EventSetMenu", back_populates="items")

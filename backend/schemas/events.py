"""Events domain schemas - see backend/models/events.py for the workflow."""
from datetime import date
from typing import List, Optional
from pydantic import BaseModel, Field


class EventMenuItemCreate(BaseModel):
    dish_name: str = Field(..., min_length=1, max_length=200)
    estimated_price: float = Field(..., ge=0)
    # Fixed lines only; per-head lines bill the event's billable heads.
    quantity: int = Field(1, ge=1)
    per_head: bool = False


class EventMenuItemUpdate(BaseModel):
    dish_name: Optional[str] = Field(None, min_length=1, max_length=200)
    estimated_price: Optional[float] = Field(None, ge=0)
    quantity: Optional[int] = Field(None, ge=1)


class EventSetMenuDish(BaseModel):
    dish_name: str = Field(..., min_length=1, max_length=200)
    price_per_head: float = Field(..., ge=0)


class EventSetMenuIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    description: Optional[str] = Field(None, max_length=500)
    items: List[EventSetMenuDish] = Field(..., min_length=1, max_length=40)
    is_active: bool = True


class EventApplySetMenu(BaseModel):
    set_menu_id: int
    # True: the set menu's dishes replace the event's current per-head dishes
    # (fixed extras such as hall rent stay). False: add them alongside.
    replace: bool = True


class EventServedUpdate(BaseModel):
    served_count: int = Field(..., ge=0, le=100000)


class EventCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    guest_name: str = Field(..., min_length=1, max_length=200)
    guest_phone: Optional[str] = None
    hall_name: str = Field(..., min_length=1, max_length=100)
    capacity: int = Field(..., ge=1)
    headcount: int = Field(..., ge=1)
    event_date: date
    requirements: Optional[str] = None
    arrangement: Optional[str] = None
    billing_type: str = "split"  # split | single_payer


class EventUpdate(BaseModel):
    title: Optional[str] = Field(None, min_length=1, max_length=200)
    hall_name: Optional[str] = Field(None, min_length=1, max_length=100)
    capacity: Optional[int] = Field(None, ge=1)
    headcount: Optional[int] = Field(None, ge=1)
    event_date: Optional[date] = None
    requirements: Optional[str] = None
    arrangement: Optional[str] = None
    billing_type: Optional[str] = None


class EventStatusUpdate(BaseModel):
    status: str  # menu_set | preparing | completed | cancelled
    reason: Optional[str] = None  # written to the audit log (cancellations)


class EventPostponeRequest(BaseModel):
    new_date: date
    reason: str = Field(..., min_length=1)


class EventActualCostUpdate(BaseModel):
    actual_cost: float = Field(..., ge=0)

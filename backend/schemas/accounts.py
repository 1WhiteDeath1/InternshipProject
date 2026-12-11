"""Customer accounts schemas: split-mode settlements, the Bill Sheet editor,
and bill templates."""
from typing import Optional, List, Literal
from pydantic import BaseModel, Field, model_validator


class BillRef(BaseModel):
    type: Literal["invoice", "mess_bill"]
    id: int


class SettlementPart(BaseModel):
    """One money mode within a settlement - a customer paying Rs 3,000 cash
    and Rs 5,000 online is two parts."""
    method: Literal["Cash Deposit", "Online/AG Branch", "Bank Transfer"]
    amount: float = Field(..., gt=0)
    voucher_number: Optional[str] = Field(None, max_length=50)

    @model_validator(mode="after")
    def _voucher_required_for_online(self):
        if self.method == "Online/AG Branch" and not (self.voucher_number or "").strip():
            raise ValueError("Voucher Number is required for Online/AG Branch payments")
        return self


class SettlementCreate(BaseModel):
    """bills are paid in the order given (oldest first is what the UI
    sends). use_credit spends existing advance credit before any money part.
    Whatever money is left after every listed bill is cleared becomes
    advance credit - an empty bills list is a pure advance deposit."""
    bills: List[BillRef] = []
    parts: List[SettlementPart] = []
    use_credit: float = Field(0, ge=0)
    notes: Optional[str] = Field(None, max_length=500)


class SheetLine(BaseModel):
    """One editable row of the Bill Sheet. key identifies the stored record
    it came from (ii:<invoice item id>, c:<mess bill charge id>,
    f:<mess bill field>); omitted for a row the Clerk just typed into."""
    key: Optional[str] = None
    head: str = Field(..., min_length=1, max_length=100)
    description: Optional[str] = Field(None, max_length=255)
    amount: float = Field(0, ge=0)


class SheetSave(BaseModel):
    invoice_ids: List[int] = []
    mess_bill_id: Optional[int] = None
    lines: List[SheetLine]
    bill_serial_number: Optional[str] = Field(None, max_length=50)

    @model_validator(mode="after")
    def _exactly_one_source(self):
        if bool(self.invoice_ids) == bool(self.mess_bill_id):
            raise ValueError("Provide either invoice_ids or mess_bill_id")
        return self


class TemplateRow(BaseModel):
    label: str = Field(..., min_length=1, max_length=100)
    default_amount: float = Field(0, ge=0)


class BillTemplateSave(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    customer_type: str = Field("any", max_length=40)
    rows: List[TemplateRow] = Field(..., min_length=1)
    is_default: bool = False

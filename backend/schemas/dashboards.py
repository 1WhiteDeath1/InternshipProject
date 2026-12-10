"""Dashboards domain schemas. A layout is
{"schema_version": 1, "items": [{"id", "widget", "look", "size", "h", "settings"}]}
- bounded (40 items, 32 KB, scalar-only settings) so a stored board can never
grow into something slow to load or render."""
import json
from typing import Dict, List, Literal, Optional, Union
from pydantic import BaseModel, Field, field_validator, model_validator

MAX_ITEMS = 40
MAX_LAYOUT_BYTES = 32 * 1024
_ID = r"^[a-z0-9][a-z0-9-]{0,39}$"

SettingValue = Union[bool, int, float, str]


class LayoutItem(BaseModel):
    id: str = Field(..., min_length=1, max_length=40)
    widget: str = Field(..., pattern=_ID)
    look: str = Field(..., pattern=_ID)
    # Width: S tile, Q quarter, T third, M half, W two-thirds, L full.
    size: Literal["S", "Q", "T", "M", "W", "L"]
    # Height in board rows (2 slim, 3 short, 4 medium, 6 tall); None = the look's default.
    h: Optional[Literal[2, 3, 4, 6]] = None
    settings: Dict[str, SettingValue] = Field(default_factory=dict)

    @field_validator("settings")
    @classmethod
    def _small_settings(cls, v: Dict[str, SettingValue]):
        if len(v) > 10:
            raise ValueError("too many settings")
        for k, val in v.items():
            if len(k) > 40 or (isinstance(val, str) and len(val) > 200):
                raise ValueError("setting too long")
        return v


class Layout(BaseModel):
    schema_version: Literal[1] = 1
    items: List[LayoutItem] = Field(default_factory=list, max_length=MAX_ITEMS)

    @model_validator(mode="after")
    def _bounded(self):
        ids = [i.id for i in self.items]
        if len(set(ids)) != len(ids):
            raise ValueError("duplicate widget ids in layout")
        if len(self.model_dump_json()) > MAX_LAYOUT_BYTES:
            raise ValueError("layout too large")
        return self


class LayoutSave(BaseModel):
    layout: Layout
    # The updated_at the client last loaded (null when it had no saved board).
    # A mismatch means another device saved in between -> 409, never a silent overwrite.
    base_updated_at: Optional[str] = None
    source_template_id: Optional[int] = None


class TemplateCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    description: Optional[str] = Field(None, max_length=200)
    layout: Layout


class TemplateUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=80)
    description: Optional[str] = Field(None, max_length=200)
    layout: Optional[Layout] = None


class TemplateShare(BaseModel):
    shared: bool


class RoleDefaultSet(BaseModel):
    template_id: Optional[int] = None
    builtin_key: Optional[Literal["manager", "clerk", "kitchen", "security", "desk"]] = None

    @model_validator(mode="after")
    def _one_source(self):
        if self.template_id is not None and self.builtin_key is not None:
            raise ValueError("give a template_id or a builtin_key, not both")
        return self


def layout_from_json(raw: Optional[str]) -> Optional[dict]:
    """Stored layouts are re-validated on read; anything unreadable (older
    schema, hand-edited row) falls back to None = the default board."""
    if not raw:
        return None
    try:
        return Layout.model_validate(json.loads(raw)).model_dump()
    except Exception:
        return None

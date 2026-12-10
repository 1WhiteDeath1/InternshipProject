"""Data Export request/response shapes. The spec is checked again, field by
field, against the registry (services/exports/engine.validate)."""
from datetime import date
from typing import Any, List, Literal, Optional
from pydantic import BaseModel, Field


class ExportFilter(BaseModel):
    column: str = Field(..., max_length=60)
    op: Literal["contains", "eq", "in", "gte", "lte", "between", "on", "empty", "not_empty", "is_true", "is_false"]
    value: Any = None


class ExportSort(BaseModel):
    column: str = Field(..., max_length=60)
    dir: Literal["asc", "desc"] = "asc"


class ExportSpec(BaseModel):
    dataset: str = Field(..., max_length=50)
    columns: List[str] = Field(..., min_length=1, max_length=80)
    filters: List[ExportFilter] = Field(default_factory=list, max_length=20)
    date_preset: Literal["all", "today", "this_month", "last_month", "last_30", "this_year", "last_year", "custom"] = "this_month"
    date_from: Optional[date] = None
    date_to: Optional[date] = None
    sort: List[ExportSort] = Field(default_factory=list, max_length=3)
    summarize_by: Optional[str] = Field(None, max_length=60)
    totals: bool = True

    def as_dict(self) -> dict:
        d = self.model_dump(mode="json")
        return d


class ExportRunIn(BaseModel):
    spec: ExportSpec
    format: Literal["xlsx", "csv"] = "xlsx"


class ExportTemplateIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    spec: ExportSpec
    shared: bool = False


class ExportRequestIn(BaseModel):
    spec: ExportSpec
    reason: str = Field(..., min_length=5, max_length=500)


class ExportDecision(BaseModel):
    note: Optional[str] = Field(None, max_length=500)

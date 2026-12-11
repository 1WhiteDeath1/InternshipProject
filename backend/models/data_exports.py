"""Data Export domain: saved exports, Manager approvals for sensitive data,
and a log of every export run. The data itself is read through the
allowlist in backend/services/exports/registry.py - nothing here stores
exported data."""
from datetime import datetime
from sqlalchemy import Boolean, Column, DateTime, ForeignKey, Integer, String, Text
from backend.database import Base


class ExportTemplate(Base):
    """A saved export ("Unpaid member bills"). spec is the ExportSpec JSON
    with a relative date preset, so it can be run again each month. Built-in
    starter templates live in code (services/exports/templates.py)."""
    __tablename__ = "export_templates"

    id = Column(Integer, primary_key=True)
    owner_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    name = Column(String(100), nullable=False)
    spec = Column(Text, nullable=False)
    shared = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class ExportRequest(Base):
    """A request to export restricted data (phone, ID/CNIC, addresses, audit
    and security records). The Manager approves exactly this spec - its
    dates pinned - and the requester may then download it up to
    MAX_DOWNLOADS times within 24 hours. Any change needs a new request."""
    __tablename__ = "export_requests"

    id = Column(Integer, primary_key=True)
    requested_by = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    dataset = Column(String(50), nullable=False)
    spec = Column(Text, nullable=False)
    spec_hash = Column(String(64), nullable=False)
    restricted = Column(Text, nullable=False)       # JSON list of what needs approval (labels)
    row_count = Column(Integer, nullable=False, default=0)
    reason = Column(Text, nullable=False)
    status = Column(String(20), nullable=False, default="pending", index=True)  # pending|approved|rejected|expired
    decided_by = Column(Integer, ForeignKey("users.id"))
    decided_at = Column(DateTime)
    decision_note = Column(Text)
    expires_at = Column(DateTime)
    downloads = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime, default=datetime.utcnow)


class ExportRun(Base):
    """One row per file produced - "Recent exports" for the user, and an
    oversight trail for the Manager (also written to the audit log)."""
    __tablename__ = "export_runs"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    dataset = Column(String(50), nullable=False)
    spec = Column(Text, nullable=False)
    description = Column(Text)
    row_count = Column(Integer, nullable=False, default=0)
    file_format = Column(String(10), nullable=False)
    request_id = Column(Integer, ForeignKey("export_requests.id"))
    created_at = Column(DateTime, default=datetime.utcnow, index=True)

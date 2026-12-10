"""Dashboards domain: each account's own widget layout, saved templates, and
per-role default boards.

The built-in boards (one per kind of role, matching the old fixed
Dashboard) live in the frontend registry (src/components/dashboard/board/
builtins.ts), not here - a user with no saved layout and no role default
simply gets the built-in for their permissions. Only what people actually
customize is stored. Layout JSON shape: see backend/schemas/dashboards.py."""
from datetime import datetime
from sqlalchemy import Column, Integer, String, DateTime, Text, ForeignKey
from backend.database import Base


class DashboardLayout(Base):
    """One saved board per user. Absent row = use the role default/built-in."""
    __tablename__ = "dashboard_layouts"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, unique=True, index=True)
    layout = Column(Text, nullable=False)
    schema_version = Column(Integer, nullable=False, default=1)
    # Which template the board was last started from, if any (shown as
    # "Based on ..." in the templates dialog); purely informational.
    source_template_id = Column(Integer, ForeignKey("dashboard_templates.id", ondelete="SET NULL"))
    updated_at = Column(DateTime, nullable=False, default=datetime.utcnow)


class DashboardTemplate(Base):
    """A named, reusable board. private = only the owner sees it; shared =
    every account sees it in their templates list (sharing needs
    dashboards:edit). Looks a viewer's role can't load are skipped when they
    apply it, so a shared Manager template is safe to offer to everyone."""
    __tablename__ = "dashboard_templates"

    id = Column(Integer, primary_key=True)
    name = Column(String(80), nullable=False)
    description = Column(String(200))
    layout = Column(Text, nullable=False)
    schema_version = Column(Integer, nullable=False, default=1)
    owner_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    visibility = Column(String(10), nullable=False, default="private")  # private | shared
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class DashboardRoleDefault(Base):
    """The board a role's members start from until they save their own.
    Exactly one of template_id (a shared template) / builtin_key (one of the
    frontend's built-in boards) is set. Needs dashboards:approve."""
    __tablename__ = "dashboard_role_defaults"

    id = Column(Integer, primary_key=True)
    role_id = Column(Integer, ForeignKey("roles.id"), nullable=False, unique=True)
    template_id = Column(Integer, ForeignKey("dashboard_templates.id", ondelete="SET NULL"))
    builtin_key = Column(String(20))
    set_by = Column(Integer, ForeignKey("users.id"))
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

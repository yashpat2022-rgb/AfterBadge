"""Relational tables for vehicles and source-backed records."""
from datetime import datetime, timezone
from sqlalchemy import JSON, DateTime, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship
from .database import Base

class Vehicle(Base):
    __tablename__ = "vehicles"
    __table_args__ = (UniqueConstraint("make", "model", "year"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    make: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    model: Mapped[str] = mapped_column(String(100), nullable=False)
    year: Mapped[int] = mapped_column(Integer, nullable=False)
    last_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    complaints: Mapped[list["Complaint"]] = relationship(back_populates="vehicle", cascade="all, delete-orphan")
    recalls: Mapped[list["Recall"]] = relationship(back_populates="vehicle", cascade="all, delete-orphan")

class Complaint(Base):
    __tablename__ = "complaints"
    __table_args__ = (UniqueConstraint("vehicle_id", "odi_number"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    vehicle_id: Mapped[int] = mapped_column(ForeignKey("vehicles.id"), nullable=False, index=True)
    odi_number: Mapped[str] = mapped_column(String(30), nullable=False)
    components: Mapped[str] = mapped_column(Text, nullable=False, default="UNKNOWN")
    summary: Mapped[str] = mapped_column(Text, nullable=False, default="")
    date_filed: Mapped[str] = mapped_column(String(50), nullable=False, default="")
    vehicle: Mapped[Vehicle] = relationship(back_populates="complaints")

class Recall(Base):
    __tablename__ = "recalls"
    __table_args__ = (UniqueConstraint("vehicle_id", "campaign_number"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    vehicle_id: Mapped[int] = mapped_column(ForeignKey("vehicles.id"), nullable=False, index=True)
    campaign_number: Mapped[str] = mapped_column(String(30), nullable=False)
    component: Mapped[str] = mapped_column(Text, nullable=False, default="")
    summary: Mapped[str] = mapped_column(Text, nullable=False, default="")
    consequence: Mapped[str] = mapped_column(Text, nullable=False, default="")
    remedy: Mapped[str] = mapped_column(Text, nullable=False, default="")
    vehicle: Mapped[Vehicle] = relationship(back_populates="recalls")


class AiRun(Base):
    """An immutable snapshot of one successful classification."""
    __tablename__ = "ai_runs"
    __table_args__ = (Index("ix_ai_runs_odi_id", "odi_number", "id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    odi_number: Mapped[str] = mapped_column(String(30), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    complaint_text: Mapped[str] = mapped_column(Text, nullable=False)
    reported_components: Mapped[list] = mapped_column(JSON, nullable=False)
    profile: Mapped[dict] = mapped_column(JSON, nullable=False)
    cache_key: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    issues: Mapped[list] = mapped_column(JSON, nullable=False)


    reviews: Mapped[list["AiRunReview"]] = relationship(
        back_populates="run", order_by="AiRunReview.id", lazy="selectin",
        cascade="all, delete-orphan",
    )


class AiRunReview(Base):
    """A human note or correction, separate from the saved model output."""
    __tablename__ = "ai_run_reviews"

    id: Mapped[int] = mapped_column(primary_key=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("ai_runs.id"), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    issue_index: Mapped[int | None] = mapped_column(Integer)
    category: Mapped[str] = mapped_column(String(120), nullable=False)
    component: Mapped[str] = mapped_column(String(80), nullable=False)
    evidence: Mapped[str] = mapped_column(Text, nullable=False)
    note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    run: Mapped[AiRun] = relationship(back_populates="reviews")

class VisitorGarage(Base):
    """The common vehicle report is public; which visitor saved it is private."""
    __tablename__ = "visitor_garage"
    scope: Mapped[str] = mapped_column(String(64), primary_key=True)
    vehicle_id: Mapped[int] = mapped_column(ForeignKey("vehicles.id"), primary_key=True)


class VisitorRun(Base):
    """Ownership of an AI run and its associated reviews."""
    __tablename__ = "visitor_runs"
    run_id: Mapped[int] = mapped_column(ForeignKey("ai_runs.id"), primary_key=True)
    scope: Mapped[str] = mapped_column(String(64), nullable=False, index=True)


class PublicQuota(Base):
    __tablename__ = "public_quota"
    bucket: Mapped[str] = mapped_column(String(100), primary_key=True)
    window_key: Mapped[str] = mapped_column(String(20), primary_key=True)
    used: Mapped[int] = mapped_column(Integer, nullable=False)

"""AfterBadge API. Run with uvicorn app.main:app --reload."""
import hashlib
import json
import os
import re
from contextlib import asynccontextmanager
from datetime import date, datetime, timezone
from typing import Literal
import httpx
from threading import Lock
from fastapi import Depends, FastAPI, HTTPException, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from .database import get_db, init_database
from .models import AiRun, AiRunReview, Vehicle, Complaint, Recall
from .service import component_names, sync_vehicle, vehicle_details, compare_vehicles
from .nhtsa import fetch_vehicle_options
from .ai_classifier import classification_profile, classify_complaint

@asynccontextmanager
async def lifespan(app: FastAPI):
    init_database()
    yield

app = FastAPI(title="AfterBadge API", version="0.3.0", lifespan=lifespan)

# Limit Gemini requests during local development
AI_REQUEST_LIMIT = 10
MIN_MODEL_YEAR = 1949
MAX_MODEL_YEAR = 2035
ai_request_count = {"used": 0}
ai_request_lock = Lock()


app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

@app.get("/api/health")
def health():
    return {"status": "ok"}

@app.get("/api/vehicle-options")
async def vehicle_options(
    response: Response,
    year: int | None = Query(default=None, ge=MIN_MODEL_YEAR, le=MAX_MODEL_YEAR),
    make: str | None = Query(default=None, min_length=1, max_length=80),
):
    if year is None:
        if make is not None:
            raise HTTPException(422, "Choose a model year first.")
        # NHTSA's model-years endpoint can return a short list of older years.
        latest = min(date.today().year + 1, MAX_MODEL_YEAR)
        return {"options": [str(value) for value in range(latest, MIN_MODEL_YEAR - 1, -1)]}

    try:
        options, incomplete = await fetch_vehicle_options(year, make)
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(502, "Could not load vehicle options. Try again.") from exc
    if not incomplete:
        response.headers["Cache-Control"] = "private, max-age=300"
    return {"options": options, "incomplete": incomplete}


@app.get("/api/vehicles")
def vehicles(db: Session = Depends(get_db)):
    complaint_count = (
        select(func.count(Complaint.id)).where(Complaint.vehicle_id == Vehicle.id).scalar_subquery()
    )
    recall_count = (
        select(func.count(Recall.id)).where(Recall.vehicle_id == Vehicle.id).scalar_subquery()
    )
    rows = db.execute(
        select(Vehicle, complaint_count, recall_count).order_by(
            Vehicle.last_synced_at.is_(None), Vehicle.last_synced_at.desc(),
            Vehicle.year.desc(), Vehicle.make, Vehicle.model,
        )
    ).all()
    return [
        {
            "id": v.id, "make": v.make, "model": v.model, "year": v.year,
            "complaint_count": complaints, "recall_count": recalls,
        }
        for v, complaints, recalls in rows
    ]


@app.get("/api/vehicles/{vehicle_id}")
def details(vehicle_id: int, db: Session = Depends(get_db)):
    vehicle = db.get(Vehicle, vehicle_id)
    if vehicle is None:
        raise HTTPException(404, "Vehicle not found. Sync it first.")
    return vehicle_details(db, vehicle)

@app.get("/api/compare")
def compare(
    left_id: int = Query(ge=1),
    right_id: int = Query(ge=1),
    db: Session = Depends(get_db),
):
    """Compare two previously imported vehicles without refetching NHTSA data."""
    if left_id == right_id:
        raise HTTPException(400, "Choose two different vehicles to compare.")
    left, right = db.get(Vehicle, left_id), db.get(Vehicle, right_id)
    if left is None or right is None:
        raise HTTPException(404, "One or both vehicles were not found. Import them first.")
    return compare_vehicles(db, left, right)


@app.post("/api/vehicles/sync")
async def sync(
    make: str = Query(min_length=1, max_length=80),
    model: str = Query(min_length=1, max_length=100),
    year: int = Query(ge=MIN_MODEL_YEAR, le=MAX_MODEL_YEAR),
    db: Session = Depends(get_db),
):
    # This endpoint is intended for localhost development only, NOT a public deployment.
    if os.getenv("AUTOINSIGHT_ENABLE_SYNC", "true").lower() != "true":
        raise HTTPException(403, "Interactive data syncing is disabled")
    try:
        vehicle = await sync_vehicle(db, make, model, year)
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(502, "NHTSA data could not be retrieved. Try again later.") from exc
    return vehicle_details(db, vehicle)



def find_complaint(db: Session, odi_number: str):
    # The same NHTSA report can be attached to multiple vehicle records.
    complaint = db.scalar(
        select(Complaint).where(Complaint.odi_number == odi_number)
        .order_by(Complaint.id).limit(1)
    )
    if complaint is None:
        raise HTTPException(404, "Complaint not found.")
    return complaint


def utc_timestamp(timestamp: datetime):
    if timestamp.tzinfo is None:  # SQLite stores this timestamp without its UTC offset.
        timestamp = timestamp.replace(tzinfo=timezone.utc)
    return timestamp.isoformat()


def serialize_review(review: AiRunReview):
    return {
        "id": review.id,
        "created_at": utc_timestamp(review.created_at),
        "kind": review.kind,
        "issue_index": review.issue_index,
        "category": review.category,
        "component": review.component,
        "evidence": review.evidence,
        "note": review.note,
    }


def serialize_run(run: AiRun):
    return {
        "id": run.id,
        "created_at": utc_timestamp(run.created_at),
        "complaint_text": run.complaint_text,
        "reported_components": run.reported_components,
        **run.profile,
        "issues": run.issues,
        "reviews": [serialize_review(review) for review in run.reviews],
    }


@app.get("/api/complaints/{odi_number}/ai-runs")
def complaint_ai_runs(
    odi_number: str,
    before_id: int | None = Query(default=None, ge=1),
    db: Session = Depends(get_db),
):
    find_complaint(db, odi_number)
    statement = select(AiRun).where(AiRun.odi_number == odi_number)
    if before_id is not None:
        statement = statement.where(AiRun.id < before_id)
    rows = db.scalars(statement.order_by(AiRun.id.desc()).limit(31)).all()
    page = rows[:30]
    return {
        "runs": [serialize_run(run) for run in page],
        "next_before_id": page[-1].id if len(rows) > 30 else None,
    }


@app.post("/api/complaints/{odi_number}/analyze")
def analyze_complaint(
    odi_number: str,
    rerun: bool = False,
    db: Session = Depends(get_db),
):
    if os.getenv("AFTERBADGE_ENABLE_AI", "false").lower() != "true":
        raise HTTPException(403, "AI analysis is disabled.")

    complaint = find_complaint(db, odi_number)
    complaint_text = complaint.summary
    reported_components = component_names(complaint.components)
    report = {"odi_number": odi_number, "reported_components": reported_components}

    if not complaint_text or not complaint_text.strip():
        return {**report, "issues": [], "run": None, "cached": False}

    profile = classification_profile()
    snapshot = [odi_number, complaint_text, reported_components, profile]
    cache_key = hashlib.sha256(json.dumps(snapshot, sort_keys=True).encode()).hexdigest()
    if not rerun:
        previous = db.scalar(
            select(AiRun).where(AiRun.cache_key == cache_key).order_by(AiRun.id.desc()).limit(1)
        )
        if previous is not None:
            return {**report, "issues": previous.issues, "run": serialize_run(previous), "cached": True}

    with ai_request_lock:
        if ai_request_count["used"] >= AI_REQUEST_LIMIT:
            raise HTTPException(429, "AI request limit reached. Restart the backend to reset.")
        ai_request_count["used"] += 1

    try:
        result = classify_complaint(complaint_text)
    except Exception as exc:
        raise HTTPException(502, "AI classification failed. Please try again later.") from exc

    run = AiRun(
        odi_number=odi_number,
        created_at=datetime.now(timezone.utc),
        complaint_text=complaint_text,
        reported_components=reported_components,
        profile=profile,
        cache_key=cache_key,
        issues=result["issues"],
    )
    db.add(run)
    db.commit()
    return {**report, "issues": run.issues, "run": serialize_run(run), "cached": False}


class ReviewInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    kind: Literal["correction", "missed"]
    issue_index: int | None = Field(default=None, ge=0)
    category: str = Field(min_length=1, max_length=120)
    component: str = Field(min_length=1, max_length=80)
    evidence: str = Field(min_length=1, max_length=2000)
    note: str = Field(default="", max_length=1000)


@app.post("/api/complaints/{odi_number}/ai-runs/{run_id}/reviews", status_code=201)
def save_run_review(
    odi_number: str,
    run_id: int,
    review: ReviewInput,
    db: Session = Depends(get_db),
):
    # The app is local. Review writes do not use Gemini or change an AiRun.
    run = db.scalar(select(AiRun).where(AiRun.id == run_id, AiRun.odi_number == odi_number))
    if run is None:
        raise HTTPException(404, "AI run not found for this complaint.")
    if review.kind == "correction":
        if review.issue_index is None or review.issue_index >= len(run.issues):
            raise HTTPException(422, "Choose an AI issue to correct.")
    elif review.issue_index is not None:
        raise HTTPException(422, "A missed symptom should not point to an AI issue.")
    if review.component not in run.profile["components"]:
        raise HTTPException(422, "Choose a part from this run’s label list.")

    # Keep the quote exactly as written, even if the reviewer entered different case.
    match = re.search(re.escape(review.evidence), run.complaint_text, re.IGNORECASE)
    if not match:
        raise HTTPException(422, "Copy the evidence from the original complaint.")

    saved = AiRunReview(
        run_id=run.id,
        created_at=datetime.now(timezone.utc),
        kind=review.kind,
        issue_index=review.issue_index,
        category=review.category,
        component=review.component,
        evidence=match.group(),
        note=review.note,
    )
    db.add(saved)
    db.commit()
    return serialize_review(saved)

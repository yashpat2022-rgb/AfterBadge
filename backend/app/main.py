"""AfterBadge API. Run with uvicorn app.main:app --reload."""
import hashlib
import json
import os
import re
from contextlib import asynccontextmanager
from datetime import date, datetime, timezone
from typing import Literal
from pathlib import Path
import httpx
from threading import Lock
from fastapi import Depends, FastAPI, HTTPException, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from .database import get_db, init_database
from .models import AiRun, AiRunReview, Vehicle, Complaint, Recall, VisitorGarage, VisitorRun
from . import security
from .service import component_names, normalize_name, store_vehicle, sync_vehicle, vehicle_details, compare_vehicles, utc_timestamp
from .nhtsa import fetch_vehicle_options
from .ai_classifier import classification_profile, classify_complaint, gemini_configured

@asynccontextmanager
async def lifespan(app: FastAPI):
    security.validate_public_config()
    init_database()
    yield

app = FastAPI(title="AfterBadge API", version="0.3.0", lifespan=lifespan,
              docs_url=None if security.PUBLIC_MODE else "/docs",
              redoc_url=None if security.PUBLIC_MODE else "/redoc",
              openapi_url=None if security.PUBLIC_MODE else "/openapi.json")

app.middleware("http")(security.public_middleware)

# Limit Gemini requests during local development
AI_REQUEST_LIMIT = 10
SAVED_ONLY = os.getenv("AFTERBADGE_SAVED_ONLY") == "1"
MIN_MODEL_YEAR = 1949
MAX_MODEL_YEAR = 2035
ai_request_count = {"used": 0}
ai_request_lock = Lock()


app.add_middleware(
    CORSMiddleware,
    allow_origins=[] if security.PUBLIC_MODE else ["http://localhost:5173", "http://127.0.0.1:5173",
                   "http://localhost:5174", "http://127.0.0.1:5174"],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

def owned_vehicle(db, vehicle_id, scope):
    if scope is not None and db.get(VisitorGarage, (scope, vehicle_id)) is None:
        return None
    return db.get(Vehicle, vehicle_id)


def save_to_garage(db, vehicle, scope):
    if scope is not None:
        db.execute(text("INSERT INTO visitor_garage (scope, vehicle_id) VALUES (:scope, :id) "
                        "ON CONFLICT (scope, vehicle_id) DO NOTHING"),
                   {"scope": scope, "id": vehicle.id})
        db.commit()


def owned_runs(query, scope):
    if scope is not None:
        query = query.join(VisitorRun, VisitorRun.run_id == AiRun.id).where(VisitorRun.scope == scope)
    return query


@app.get("/api/health")
def health():
    return {"status": "ok",
            "vehicle_lookup": not SAVED_ONLY and os.getenv("AUTOINSIGHT_ENABLE_SYNC", "true").lower() == "true",
            "ai_configured": os.getenv("AFTERBADGE_ENABLE_AI", "false").lower() == "true" and gemini_configured()}

@app.get("/api/vehicle-options")
async def vehicle_options(
    response: Response,
    year: int | None = Query(default=None, ge=MIN_MODEL_YEAR, le=MAX_MODEL_YEAR),
    make: str | None = Query(default=None, min_length=1, max_length=80),
    db: Session = Depends(get_db),
    scope: str | None = Depends(security.visitor_scope),
):
    if year is None and make is not None:
        raise HTTPException(422, "Choose a model year first.")
    if make is not None:
        make = normalize_name(make)
    if not SAVED_ONLY and year is None:
        latest = min(date.today().year + 1, MAX_MODEL_YEAR)
        return {"options": [str(value) for value in range(latest, MIN_MODEL_YEAR - 1, -1)]}

    if not SAVED_ONLY:
        security.consume_quota(db, scope, "catalog")
        try:
            options, incomplete = await fetch_vehicle_options(year, make)
        except (httpx.HTTPError, ValueError, ImportError):
            pass  # Use the local catalog for this request. Retry live on the next one.
        else:
            if not incomplete:
                response.headers["Cache-Control"] = "private, max-age=300"
                return {"options": options, "incomplete": False}
            saved = saved_options(db, year, make, scope)
            response.headers["Cache-Control"] = "no-store"
            return {"options": sorted(set(options).union(saved)), "incomplete": True}

    response.headers["Cache-Control"] = "no-store"
    return {"options": saved_options(db, year, make, scope), "incomplete": not SAVED_ONLY,
            "fallback": not SAVED_ONLY}


def saved_options(db: Session, year: int | None, make: str | None, scope: str | None = None) -> list[str]:
    if year is None:
        query = select(Vehicle.year).order_by(Vehicle.year.desc())
    elif make is None:
        query = select(Vehicle.make).where(Vehicle.year == year).order_by(Vehicle.make)
    else:
        query = select(Vehicle.model).where(Vehicle.year == year, Vehicle.make == make).order_by(Vehicle.model)
    if scope is not None:
        query = query.join(VisitorGarage, VisitorGarage.vehicle_id == Vehicle.id).where(VisitorGarage.scope == scope)
    return [str(value) for value in db.scalars(query.distinct())]


class ReportFiles(BaseModel):
    complaints: dict
    recalls: dict


def read_records(payload: dict) -> list[dict]:
    rows = payload.get("results")
    if (not isinstance(rows, list) or payload.get("count", payload.get("Count")) != len(rows)
            or payload.get("message", payload.get("Message")) != "Results returned successfully"
            or not all(isinstance(row, dict) for row in rows)):
        raise HTTPException(422, "Choose two complete NHTSA vehicle files.")
    return rows


@app.post("/api/import")
def import_reports(files: ReportFiles, year: int = Query(ge=MIN_MODEL_YEAR, le=MAX_MODEL_YEAR),
                   make: str = Query(min_length=1, max_length=80),
                   model: str = Query(min_length=1, max_length=120), db: Session = Depends(get_db)):
    if security.PUBLIC_MODE or not SAVED_ONLY:
        raise HTTPException(403, "File import is only available in local saved mode.")
    make, model = normalize_name(make), normalize_name(model)
    complaints, recalls = read_records(files.complaints), read_records(files.recalls)
    if not (complaints or recalls) or not make or not model:
        raise HTTPException(422, "No reports found for this vehicle.")

    def matches(row, prefix):
        return (isinstance(row, dict) and str(row.get(prefix + "Year")) == str(year)
                and normalize_name(str(row.get(prefix + "Make", ""))) == make
                and normalize_name(str(row.get(prefix + "Model", ""))) == model)

    for row in complaints:
        products = row.get("products")
        if (not re.fullmatch(r"[0-9]{1,16}", str(row.get("odiNumber")))
                or not isinstance(row.get("components", ""), str)
                or not isinstance(row.get("summary"), str)
                or not isinstance(products, list) or not any(matches(p, "product") for p in products)):
            raise HTTPException(422, "Check the complaints file and vehicle name.")
    for row in recalls:
        if (not re.fullmatch(r"[A-Za-z0-9-]{1,24}", str(row.get("NHTSACampaignNumber") or ""))
                or not isinstance(row.get("Summary"), str)
                or not matches({**row, "Year": row.get("ModelYear")}, "")):
            raise HTTPException(422, "Check the recalls file and vehicle name.")
    existing = db.scalar(select(Vehicle.id).where(Vehicle.year == year, Vehicle.make == make, Vehicle.model == model))
    if existing is not None:
        raise HTTPException(409, "Already in your garage. Open the saved report above.")
    vehicle = store_vehicle(db, make, model, year, complaints, recalls)
    return {"id": vehicle.id}


@app.get("/api/vehicles")
def vehicles(response: Response, db: Session = Depends(get_db), scope: str | None = Depends(security.visitor_scope)):
    security.consume_quota(db, scope, "read")
    if SAVED_ONLY:
        response.headers["X-AfterBadge-Mode"] = "saved"
    complaint_count = (
        select(func.count(Complaint.id)).where(Complaint.vehicle_id == Vehicle.id).scalar_subquery()
    )
    recall_count = (
        select(func.count(Recall.id)).where(Recall.vehicle_id == Vehicle.id).scalar_subquery()
    )
    query = select(Vehicle, complaint_count, recall_count).order_by(
        Vehicle.last_synced_at.is_(None), Vehicle.last_synced_at.desc(),
        Vehicle.year.desc(), Vehicle.make, Vehicle.model)
    if scope is not None:
        query = query.join(VisitorGarage, VisitorGarage.vehicle_id == Vehicle.id).where(VisitorGarage.scope == scope)
    rows = db.execute(query).all()
    return [
        {
            "id": v.id, "make": v.make, "model": v.model, "year": v.year,
            "complaint_count": complaints, "recall_count": recalls,
        }
        for v, complaints, recalls in rows
    ]


@app.get("/api/vehicles/{vehicle_id}")
def details(vehicle_id: int, db: Session = Depends(get_db), scope: str | None = Depends(security.visitor_scope)):
    security.consume_quota(db, scope, "read")
    vehicle = owned_vehicle(db, vehicle_id, scope)
    if vehicle is None:
        raise HTTPException(404, "Vehicle not found. Sync it first.")
    return report_with_history(db, vehicle, scope)


def report_with_history(db, vehicle, scope=None):
    report = vehicle_details(db, vehicle)
    query = select(AiRun.odi_number).join(
        Complaint, Complaint.odi_number == AiRun.odi_number
    ).where(Complaint.vehicle_id == vehicle.id).distinct()
    runs = set(db.scalars(owned_runs(query, scope)))
    for complaint in report["complaints"]:
        complaint["has_run"] = complaint["odi_number"] in runs
    return report

@app.get("/api/compare")
def compare(
    left_id: int = Query(ge=1),
    right_id: int = Query(ge=1),
    db: Session = Depends(get_db),
    scope: str | None = Depends(security.visitor_scope),
):
    """Compare two previously imported vehicles without refetching NHTSA data."""
    security.consume_quota(db, scope, "read")
    if left_id == right_id:
        raise HTTPException(400, "Choose two different vehicles to compare.")
    left, right = owned_vehicle(db, left_id, scope), owned_vehicle(db, right_id, scope)
    if left is None or right is None:
        raise HTTPException(404, "One or both vehicles were not found. Import them first.")
    return compare_vehicles(db, left, right)


@app.post("/api/vehicles/sync")
async def sync(
    make: str = Query(min_length=1, max_length=80),
    model: str = Query(min_length=1, max_length=100),
    year: int = Query(ge=MIN_MODEL_YEAR, le=MAX_MODEL_YEAR),
    db: Session = Depends(get_db),
    scope: str | None = Depends(security.visitor_scope),
):
    if SAVED_ONLY or os.getenv("AUTOINSIGHT_ENABLE_SYNC", "true").lower() != "true":
        raise HTTPException(403, "Interactive data syncing is disabled")
    security.consume_quota(db, scope, "sync")
    if scope is not None:
        # Reuse recent official data rather than fetching the same reports repeatedly.
        saved = db.scalar(select(Vehicle).where(
            Vehicle.year == year, Vehicle.make == normalize_name(make), Vehicle.model == normalize_name(model)))
        if saved is not None and saved.last_synced_at is not None:
            stamp = saved.last_synced_at
            if stamp.tzinfo is None:
                stamp = stamp.replace(tzinfo=timezone.utc)
            if (datetime.now(timezone.utc) - stamp).total_seconds() < 86_400:
                save_to_garage(db, saved, scope)
                return report_with_history(db, saved, scope)
    try:
        vehicle = await sync_vehicle(db, make, model, year)
    except (httpx.HTTPError, ValueError, ImportError, IntegrityError) as exc:
        db.rollback()
        saved = db.scalar(select(Vehicle).where(
            Vehicle.year == year, Vehicle.make == normalize_name(make), Vehicle.model == normalize_name(model)
        ))
        if saved is not None:
            save_to_garage(db, saved, scope)
            return {**report_with_history(db, saved, scope), "fallback": True}
        raise HTTPException(502, "Couldn’t load live NHTSA reports. Try again or open a saved vehicle.") from exc
    save_to_garage(db, vehicle, scope)
    return report_with_history(db, vehicle, scope)



def find_complaint(db: Session, odi_number: str, scope=None):
    # The same NHTSA report can be attached to multiple vehicle records.
    statement = select(Complaint).where(Complaint.odi_number == odi_number).order_by(Complaint.id).limit(1)
    if scope is not None:
        statement = statement.join(VisitorGarage, VisitorGarage.vehicle_id == Complaint.vehicle_id).where(VisitorGarage.scope == scope)
    complaint = db.scalar(statement)
    if complaint is None:
        raise HTTPException(404, "Complaint not found.")
    return complaint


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
    scope: str | None = Depends(security.visitor_scope),
):
    security.consume_quota(db, scope, "read")
    find_complaint(db, odi_number, scope)
    statement = owned_runs(select(AiRun).where(AiRun.odi_number == odi_number), scope)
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
    scope: str | None = Depends(security.visitor_scope),
):
    if os.getenv("AFTERBADGE_ENABLE_AI", "false").lower() != "true":
        raise HTTPException(403, "AI analysis is disabled.")

    complaint = find_complaint(db, odi_number, scope)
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
            owned_runs(select(AiRun).where(AiRun.cache_key == cache_key).order_by(AiRun.id.desc()).limit(1), scope)
        )
        if previous is not None:
            return {**report, "issues": previous.issues, "run": serialize_run(previous), "cached": True}

    if scope is not None:
        security.consume_quota(db, scope, "ai")
    else:
        with ai_request_lock:
            if ai_request_count["used"] >= AI_REQUEST_LIMIT:
                raise HTTPException(429, "AI request limit reached. Restart the backend to reset.")
            ai_request_count["used"] += 1

    try:
        result = classify_complaint(complaint_text)
    except Exception as exc:
        code = getattr(exc, "code", None)
        if code == 429:
            raise HTTPException(429, "Gemini reached its request limit. Try again later.") from exc
        if code in (401, 403):
            raise HTTPException(503, "Gemini rejected the server credentials. Check the API key.") from exc
        if isinstance(exc, (httpx.TransportError, TimeoutError)):
            raise HTTPException(503, "The AI service couldn’t reach Gemini. Try again later.") from exc
        raise HTTPException(502, "No new AI result was saved. Try again later.") from exc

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
    if scope is not None:
        db.flush()
        db.add(VisitorRun(run_id=run.id, scope=scope))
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
    scope: str | None = Depends(security.visitor_scope),
):
    # Review writes do not use Gemini or change an AiRun.
    run = db.scalar(owned_runs(select(AiRun).where(AiRun.id == run_id, AiRun.odi_number == odi_number), scope))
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

    security.consume_quota(db, scope, "review")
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

# The production frontend is served by this same HTTPS origin, not localhost.
if security.PUBLIC_MODE:
    from fastapi.staticfiles import StaticFiles
    www = Path(__file__).resolve().parent.parent / "static"
    app.mount("/", StaticFiles(directory=www, html=True), name="frontend")

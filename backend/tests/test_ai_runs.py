from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app import ai_classifier, main
from app.database import Base, get_db
from app.models import Complaint, Vehicle


PATH = "/api/complaints/10459314"
ORIGINAL = "The engine stalled while driving."


@pytest.fixture
def history_app(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'history.db'}")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        v = Vehicle(make="EXAMPLE", model="TEST", year=2020)
        v.complaints.append(Complaint(
            odi_number="10459314", components="ENGINE, UNKNOWN OR OTHER", summary=ORIGINAL,
        ))
        db.add(v)
        db.commit()

    def db_dependency():
        with Session(engine, expire_on_commit=False) as db:
            yield db

    calls = []

    def classify(text):
        calls.append(text)
        return {"issues": [{"category": "engine_stall", "evidence": "engine stalled", "component": "engine"}]}

    monkeypatch.setenv("AFTERBADGE_ENABLE_AI", "true")
    monkeypatch.setattr(main, "ai_request_count", {"used": 0})
    monkeypatch.setattr(main, "classify_complaint", classify)
    main.app.dependency_overrides[get_db] = db_dependency
    try:
        yield TestClient(main.app), engine, calls
    finally:
        main.app.dependency_overrides.pop(get_db, None)
        engine.dispose()


def test_persists_runs_and_reuses_only_matching_configuration(history_app, monkeypatch):
    client, engine, calls = history_app
    assert client.get(PATH + "/ai-runs").json() == {"runs": [], "next_before_id": None}
    first = client.post(PATH + "/analyze").json()
    assert not first["cached"]
    saved = first["run"]
    assert saved["complaint_text"] == ORIGINAL
    assert saved["reported_components"] == ["ENGINE", "UNKNOWN OR OTHER"]
    assert saved["model"] == ai_classifier.MODEL
    assert saved["prompt_prefix"] == ai_classifier.PROMPT_PREFIX
    assert saved["components"] == list(ai_classifier.COMPONENTS)
    assert saved["issues"] == first["issues"]
    assert saved["created_at"].endswith("+00:00")

    engine.dispose()  # Read from a fresh database connection, not application memory.
    cached = client.post(PATH + "/analyze").json()
    assert cached["cached"] and cached["run"] == saved
    assert calls == [ORIGINAL]

    monkeypatch.setattr(ai_classifier, "PROMPT_PREFIX", "Updated prompt\\n")
    second = client.post(PATH + "/analyze").json()["run"]
    rerun = client.post(PATH + "/analyze?rerun=true").json()["run"]
    with Session(engine) as db:
        complaint = db.scalar(select(Complaint))
        complaint.summary = "The engine stalled twice this week."
        db.commit()
    changed = client.post(PATH + "/analyze").json()["run"]

    monkeypatch.delenv("AFTERBADGE_ENABLE_AI")
    assert client.post(PATH + "/analyze").status_code == 403
    assert client.get(PATH + "/ai-runs").json()["runs"] == [changed, rerun, second, saved]
    assert second["prompt_prefix"] != saved["prompt_prefix"]
    assert changed["complaint_text"] != saved["complaint_text"]
    assert len({changed["id"], rerun["id"], second["id"], saved["id"]}) == 4


def test_failed_runs_are_not_saved_and_cache_does_not_spend_quota(history_app, monkeypatch):
    client, _, calls = history_app
    assert client.get("/api/complaints/missing/ai-runs").status_code == 404
    first = client.post(PATH + "/analyze").json()["run"]

    def bad_response(_):
        raise ValueError("Invalid AI response")

    monkeypatch.setattr(main, "classify_complaint", bad_response)
    assert client.post(PATH + "/analyze?rerun=true").status_code == 502
    monkeypatch.setitem(main.ai_request_count, "used", main.AI_REQUEST_LIMIT)
    assert client.post(PATH + "/analyze?rerun=true").status_code == 429
    assert client.post(PATH + "/analyze").json()["run"] == first
    assert client.get(PATH + "/ai-runs").json()["runs"] == [first]
    assert calls == [ORIGINAL]


def test_history_cursor_keeps_older_runs_accessible(history_app, monkeypatch):
    client, _, calls = history_app
    monkeypatch.setattr(main, "AI_REQUEST_LIMIT", 35)
    for _ in range(32):
        assert client.post(PATH + "/analyze?rerun=true").status_code == 200
    page = client.get(PATH + "/ai-runs").json()
    assert len(page["runs"]) == 30
    older = client.get(PATH + "/ai-runs", params={"before_id": page["next_before_id"]}).json()
    assert [run["id"] for run in page["runs"] + older["runs"]] == list(range(32, 0, -1))
    assert older["next_before_id"] is None
    assert len(calls) == 32


def test_reviews_are_saved_separately_and_do_not_follow_new_runs(history_app, monkeypatch):
    client, engine, calls = history_app
    with Session(engine) as db:
        complaint = db.scalar(select(Complaint))
        complaint.summary = ORIGINAL + " The brake warning light came on."
        db.commit()
    first = client.post(PATH + "/analyze").json()["run"]
    url = f"{PATH}/ai-runs/{first['id']}/reviews"

    # A review is a local write and doesn't need AI enabled or any Gemini calls.
    monkeypatch.delenv("AFTERBADGE_ENABLE_AI")
    correction = client.post(url, json={
        "kind": "correction", "issue_index": 0, "category": "engine shutoff",
        "component": "engine", "evidence": "the engine stalled", "note": "Not a diagnosis.",
    })
    assert correction.status_code == 201
    assert correction.json()["evidence"] == "The engine stalled"

    missed = client.post(url, json={
        "kind": "missed", "category": "brake warning", "component": "brakes",
        "evidence": "The brake warning light came on.",
    })
    assert missed.status_code == 201
    assert missed.json()["issue_index"] is None

    engine.dispose()
    saved = client.get(PATH + "/ai-runs").json()["runs"][0]
    assert saved["reviews"] == [correction.json(), missed.json()]
    assert {key: value for key, value in saved.items() if key != "reviews"} == {
        key: value for key, value in first.items() if key != "reviews"
    }
    assert len(calls) == 1

    monkeypatch.setenv("AFTERBADGE_ENABLE_AI", "true")
    second = client.post(PATH + "/analyze?rerun=true").json()["run"]
    assert second["reviews"] == []
    assert client.get(PATH + "/ai-runs").json()["runs"] == [second, saved]


def test_review_rejects_wrong_run_bad_index_unlisted_part_and_invented_quote(history_app):
    client, _, _ = history_app
    first = client.post(PATH + "/analyze").json()["run"]
    url = f"{PATH}/ai-runs/{first['id']}/reviews"
    original = {
        "kind": "correction", "issue_index": 0, "category": "stall",
        "component": "engine", "evidence": "The engine stalled",
    }
    assert client.post(url.replace("10459314", "999"), json=original).status_code == 404
    for invalid in (
        {"issue_index": 3}, {"issue_index": None}, {"kind": "missed"},
        {"component": "alternator"}, {"evidence": "the brakes failed"},
        {"category": "  "},
    ):
        assert client.post(url, json={**original, **invalid}).status_code == 422

    assert client.get(PATH + "/ai-runs").json()["runs"][0]["reviews"] == []


def test_garage_mode_does_not_disable_independently_configured_ai(history_app, monkeypatch):
    client, _, calls = history_app
    monkeypatch.setattr(main, "SAVED_ONLY", True)
    monkeypatch.setattr(main, "gemini_configured", lambda: True)
    status = client.get("/api/health").json()
    assert status["ai_configured"] and not status["vehicle_lookup"]
    vehicle_id = client.get("/api/vehicles").json()[0]["id"]
    path = f"/api/vehicles/{vehicle_id}"
    assert not client.get(path).json()["complaints"][0]["has_run"]
    assert client.post(PATH + "/analyze").status_code == 200
    assert client.get(path).json()["complaints"][0]["has_run"]
    monkeypatch.setattr(main, "SAVED_ONLY", False)
    monkeypatch.setenv("AFTERBADGE_ENABLE_AI", "false")
    assert not client.get("/api/health").json()["ai_configured"]
    assert client.get(path).json()["complaints"][0]["has_run"]
    assert client.get(PATH + "/ai-runs").json()["runs"]
    assert calls == [ORIGINAL]


def test_all_complaints_use_their_own_text_and_cache(history_app):
    client, engine, calls = history_app
    with Session(engine) as db:
        vehicle = Vehicle(make="SECOND", model="OTHER", year=2021)
        vehicle.complaints.append(Complaint(odi_number="22222222", components="ENGINE",
                                           summary="The engine stalled in traffic."))
        db.add(vehicle)
        db.commit()
    for path in [PATH, "/api/complaints/22222222"]:
        first = client.post(path + "/analyze").json()
        assert not first["cached"]
        assert client.post(path + "/analyze").json()["cached"]
        assert client.get(path + "/ai-runs").json()["runs"] == [first["run"]]
    assert calls == [ORIGINAL, "The engine stalled in traffic."]

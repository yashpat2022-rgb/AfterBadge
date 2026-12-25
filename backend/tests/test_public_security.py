"""Public-mode tests use disposable SQLite and stubbed upstream APIs."""
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app import main, security, service
from app.database import Base, get_db
from app.models import PublicQuota

ORIGIN = "https://afterbadge.example.test"
PATH = "/api/complaints/10459314"
REVIEW = {"kind": "correction", "issue_index": 0, "category": "stall",
          "component": "engine", "evidence": "engine stalled", "note": "Private review"}


@pytest.fixture
def public_app(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'public.db'}")
    Base.metadata.create_all(engine)

    def sessions():
        with Session(engine, expire_on_commit=False) as db:
            yield db

    calls = []

    async def fetch(make, model, year):
        return ([{"odiNumber": "10459314" if year == 2020 else "10459315",
                  "components": "ENGINE", "summary": "The engine stalled while driving."}], [])

    def classify(text):
        calls.append(text)
        return {"issues": [{"category": "stall", "evidence": "engine stalled", "component": "engine"}]}

    monkeypatch.setattr(security, "PUBLIC_MODE", True)
    monkeypatch.setattr(security, "PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setattr(security, "SESSION_SECRET", "test-secret-not-a-production-credential" * 2)
    monkeypatch.setattr(main, "SAVED_ONLY", False)
    monkeypatch.setenv("AFTERBADGE_ENABLE_AI", "true")
    monkeypatch.setenv("AUTOINSIGHT_ENABLE_SYNC", "true")
    monkeypatch.setattr(service, "fetch_vehicle_data", fetch)
    monkeypatch.setattr(main, "classify_complaint", classify)
    main.app.dependency_overrides[get_db] = sessions
    try:
        yield engine, calls
    finally:
        main.app.dependency_overrides.pop(get_db, None)
        engine.dispose()


def client():
    c = TestClient(main.app, base_url=ORIGIN, headers={"Origin": ORIGIN})
    assert c.get("/api/vehicles").status_code == 200
    return c


def search(c, year=2020):
    response = c.post("/api/vehicles/sync", params={"make": "Example", "model": "Test", "year": year})
    assert response.status_code == 200, response.text
    return response.json()["id"]


def test_isolated_garages_and_reports(public_app):
    a, b = client(), client()
    assert a.cookies.get(security.COOKIE_NAME) != b.cookies.get(security.COOKIE_NAME)
    first = search(a)
    second = search(a, 2021)
    assert {v["id"] for v in a.get("/api/vehicles").json()} == {first, second}
    assert b.get("/api/vehicles").json() == []
    assert b.get(f"/api/vehicles/{first}").status_code == 404
    assert b.get("/api/compare", params={"left_id": first, "right_id": second}).status_code == 404
    assert b.get(PATH + "/ai-runs").status_code == 404
    assert b.post(PATH + "/analyze").status_code == 404
    assert search(b) == first  # same public data cache, separate saved-vehicle membership
    assert [v["id"] for v in b.get("/api/vehicles").json()] == [first]
    assert b.get(f"/api/vehicles/{second}").status_code == 404
    assert a.get("/api/compare", params={"left_id": first, "right_id": second}).status_code == 200


def test_run_and_review_access_is_private(public_app):
    a, b = client(), client()
    first = search(a)
    search(b)
    response = a.post(PATH + "/analyze")
    assert response.status_code == 200, response.text
    run = response.json()["run"]
    review_url = f"{PATH}/ai-runs/{run['id']}/reviews"
    assert a.post(review_url, json=REVIEW).status_code == 201
    assert b.post(review_url, json=REVIEW).status_code == 404
    assert b.get(PATH + "/ai-runs").json()["runs"] == []
    assert b.get(f"/api/vehicles/{first}").json()["complaints"][0]["has_run"] is False
    assert a.get(f"/api/vehicles/{first}").json()["complaints"][0]["has_run"] is True
    other = b.post(PATH + "/analyze").json()["run"]
    assert other["id"] != run["id"] and other["reviews"] == []
    assert a.get(PATH + "/ai-runs").json()["runs"][0]["reviews"][0]["note"] == "Private review"
    assert b.get(PATH + "/ai-runs").json()["runs"][0]["reviews"] == []


def test_daily_quota_cannot_be_reset_by_new_browser_or_restart(public_app, monkeypatch):
    engine, calls = public_app
    monkeypatch.setitem(security.LIMITS, "ai", (10, 2, 1))
    a, b, c = client(), client(), client()
    for visitor in (a, b, c):
        search(visitor)
    assert a.post(PATH + "/analyze").status_code == 200
    assert a.post(PATH + "/analyze").json()["cached"] is True
    assert a.post(PATH + "/analyze?rerun=true").status_code == 429
    assert b.post(PATH + "/analyze").status_code == 200
    engine.dispose()
    assert c.post(PATH + "/analyze").status_code == 429
    assert len(calls) == 2
    with Session(engine) as db:
        global_counter = db.scalar(select(PublicQuota).where(PublicQuota.bucket == "ai:global:day"))
        assert global_counter.used == 2


def test_public_cookie_origins_and_body_limits(public_app):
    c = TestClient(main.app, base_url=ORIGIN)
    initial = c.get("/api/vehicles")
    cookie = initial.headers["set-cookie"].lower()
    assert "__host-afterbadge-session" in cookie and "secure" in cookie and "httponly" in cookie and "samesite=strict" in cookie
    assert initial.headers["cache-control"] == "private, no-store"
    assert initial.headers["x-frame-options"] == "DENY"
    assert c.post("/api/vehicles/sync").status_code == 403
    assert c.post("/api/vehicles/sync", headers={"Origin": "https://other.example"}).status_code == 403
    assert c.post("/api/import", headers={"Origin": ORIGIN}).status_code == 403
    assert c.post(PATH + "/analyze", headers={"Origin": ORIGIN}, content=b"x" * 17000).status_code == 413
    original = c.cookies.get(security.COOKIE_NAME)
    c.cookies.clear()
    c.cookies.set(security.COOKIE_NAME, original[:-1] + ("0" if original[-1] != "0" else "1"), domain="afterbadge.example.test", path="/")
    assert c.get("/api/vehicles").status_code == 200
    assert c.cookies.get(security.COOKIE_NAME) != original


def test_public_configuration_fails_closed(monkeypatch):
    monkeypatch.setattr(security, "PUBLIC_MODE", True)
    monkeypatch.setattr(security, "PUBLIC_ORIGIN", "http://example.test")
    with pytest.raises(RuntimeError):
        security.validate_public_config()
    monkeypatch.setattr(security, "PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setattr(security, "SESSION_SECRET", "")
    with pytest.raises(RuntimeError):
        security.validate_public_config()

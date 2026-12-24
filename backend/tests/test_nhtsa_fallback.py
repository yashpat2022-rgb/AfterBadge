"""Network failures must never replace a saved report with an empty one."""
import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app import main, service
from app.database import Base, get_db


@pytest.fixture
def garage(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'garage.db'}")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        service.store_vehicle(db, "BMW", "330I", 2021, [], [{"NHTSACampaignNumber": "TEST01"}])

    def sessions():
        with Session(engine) as db:
            yield db

    monkeypatch.setattr(main, "SAVED_ONLY", False)
    monkeypatch.setenv("AUTOINSIGHT_ENABLE_SYNC", "true")
    monkeypatch.setitem(main.app.dependency_overrides, get_db, sessions)
    try:
        yield TestClient(main.app)
    finally:
        engine.dispose()


@pytest.mark.parametrize("failure", [httpx.ConnectTimeout("timeout"), ImportError("socksio"), ValueError("bad JSON")])
def test_saved_choices_and_refresh(garage, monkeypatch, failure):
    async def offline(*args):
        raise failure

    monkeypatch.setattr(main, "fetch_vehicle_options", offline)
    monkeypatch.setattr(service, "fetch_vehicle_data", offline)
    options = garage.get("/api/vehicle-options?year=2021&make=bmw")
    assert options.headers["cache-control"] == "no-store"
    assert options.json() == {"options": ["330I"], "incomplete": True, "fallback": True}
    before = garage.get("/api/vehicles/1").json()
    refresh = garage.post("/api/vehicles/sync?year=2021&make=bmw&model=330i")
    assert refresh.json() == {**before, "fallback": True}
    assert garage.post("/api/vehicles/sync?year=2020&make=bmw&model=330i").status_code == 502
    assert garage.get("/api/vehicles/1").json() == before
    assert len(garage.get("/api/vehicles").json()) == 1


def test_partial_catalog_and_recovery(garage, monkeypatch):
    async def partial(*args):
        return ["X5"], True

    async def live(*args):
        return ["330I", "X3", "X5"], False

    url = "/api/vehicle-options?year=2021&make=BMW"
    monkeypatch.setattr(main, "fetch_vehicle_options", partial)
    assert garage.get(url).json() == {"options": ["330I", "X5"], "incomplete": True}
    monkeypatch.setattr(main, "fetch_vehicle_options", live)
    assert garage.get(url).json() == {"options": ["330I", "X3", "X5"], "incomplete": False}

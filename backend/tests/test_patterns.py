"""Tests are deterministic and do not require network access."""
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.database import Base, get_db
from app.main import app
from app.models import Complaint, Vehicle
from app.patterns import group_complaints, matched_phrases
from app.service import vehicle_details


def test_detects_specific_phrases_not_just_component():
    found = matched_phrases("While driving, the engine stalled and the brake pedal went to the floor.")
    assert found["engine_stall"].lower() == "engine stalled"
    assert found["brake_pedal_pressure"] == "brake pedal went to the floor"
    assert "steering" not in found
    assert matched_phrases("Routine inspection of engine, steering and brakes") == {}
    assert matched_phrases(None) == {}


def test_case_insensitive_and_no_substring_false_match():
    assert "airbag" in matched_phrases("The AIRBAG FAILED TO DEPLOY during a crash.")
    assert "transmission" in matched_phrases("Experienced a HARD SHIFT on the highway")
    assert matched_phrases("engineering review and shifting schedule") == {}


def test_explicitly_denied_symptoms_do_not_create_groups():
    assert matched_phrases("There was no loss of power.") == {}
    assert matched_phrases("There was no engine oil leak.") == {}
    assert matched_phrases("The mechanic found no evidence of an oil leak.") == {}
    assert matched_phrases("Loss of power was ruled out. Oil leak was not detected.") == {}
    assert matched_phrases("I never experienced hard shifting.") == {}
    assert matched_phrases("There was no oil leaking from the engine.") == {}
    assert matched_phrases("No loss of power or engine oil leak.") == {}
    assert matched_phrases("Oil leaking from the engine was not detected.") == {}


def test_denials_do_not_hide_later_affirmative_reports_or_explicit_failures():
    assert matched_phrases("There was no loss of power yesterday. Today I experienced loss of power.") == {
        "engine_stall": "loss of power",
    }
    assert matched_phrases("No warning before the engine stalled.") == {"engine_stall": "engine stalled"}
    assert matched_phrases("No loss of power, but the engine was overheating.") == {
        "overheating": "engine was overheating",
    }
    assert matched_phrases("Not only loss of power but an oil leak.") == {
        "engine_stall": "loss of power",
        "engine_oil_leak": "oil leak",
    }
    assert matched_phrases("An oil leak was not detected until I went to the mechanic.") == {
        "engine_oil_leak": "oil leak",
    }
    assert matched_phrases("The airbags did not deploy and the brakes would not stop the car.") == {
        "airbag": "airbags did not deploy",
        "braking": "brakes would not stop the car",
    }
    assert matched_phrases("The transmission would not shift.") == {
        "transmission": "transmission would not shift",
    }


def test_groups_one_complaint_once_per_pattern_and_links_source():
    complaints = [
        Complaint(odi_number="1001", summary="Engine stalled. Engine stalled again.", components="ENGINE"),
        Complaint(odi_number="1002", summary="engine stalled while driving; power steering failed", components="ENGINE,STEERING"),
        Complaint(odi_number="1003", summary="Unrelated trim issue", components="UNKNOWN"),
    ]
    groups = group_complaints(complaints)
    engine = next(p for p in groups if p["key"] == "engine_stall")
    assert engine["count"] == 2
    assert engine["odi_numbers"] == ["1001", "1002"]
    assert "odinumber=1001" in engine["examples"][0]["source_url"]
    assert engine["examples"][0]["matched_phrase"] == "Engine stalled"
    assert next(p for p in groups if p["key"] == "steering")["count"] == 1


def test_brake_pedal_group_matches_paraphrases_and_counts_distinct_reports():
    complaints = [
        Complaint(odi_number="2001", summary="The brake pedal went soft. The brake pedal sank to the floor."),
        Complaint(odi_number="2001", summary="My brake pedal dropped to the floor again."),
        Complaint(odi_number="2002", summary="While braking, the pedal sank all the way to the floor."),
        Complaint(odi_number="2003", summary="The BRAKE PEDAL felt very spongy on the way home."),
        Complaint(odi_number="2004", summary="The brake pedal lost pressure."),
        Complaint(odi_number="2005", summary="The clutch pedal sank to the floor. The brakes worked normally."),
        Complaint(odi_number="2006", summary="The brake pedal never felt soft."),
    ]
    [group] = group_complaints(complaints)
    assert group["key"] == "brake_pedal_pressure"
    assert group["count"] == 4
    assert group["odi_numbers"] == ["2001", "2002", "2003", "2004"]
    assert [item["odi_number"] for item in group["examples"]] == ["2001", "2002", "2003"]
    assert group["matched_phrases"] == {
        "2001": "brake pedal went soft",
        "2002": "While braking, the pedal sank all the way to the floor",
        "2003": "BRAKE PEDAL felt very spongy",
        "2004": "brake pedal lost pressure",
    }


def test_vehicle_details_includes_patterns_from_saved_records():
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    try:
        with Session(engine) as db:
            car = Vehicle(make="ACURA", model="RDX", year=2012)
            db.add(car)
            db.flush()
            db.add(Complaint(vehicle_id=car.id, odi_number="101", summary="The engine stalled while merging", components="ENGINE"))
            db.commit()
            result = vehicle_details(db, car)
        assert result["problem_patterns"][0]["key"] == "engine_stall"
        assert result["problem_patterns"][0]["odi_numbers"] == ["101"]
    finally:
        engine.dispose()


def test_api_returns_pattern_evidence_from_existing_database():
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        car = Vehicle(make="BMW", model="330I", year=2022)
        db.add(car)
        db.flush()
        car_id = car.id
        db.add_all([
            Complaint(vehicle_id=car_id, odi_number="54321", summary="The airbag did not deploy", components="AIR BAGS"),
            Complaint(vehicle_id=car_id, odi_number="54322", summary="There was no loss of power or damage.", components="ENGINE"),
            Complaint(vehicle_id=car_id, odi_number="54323", summary="There was no engine oil leak.", components="ENGINE"),
        ])
        db.commit()

    def test_db():
        with Session(engine) as db:
            yield db

    app.dependency_overrides[get_db] = test_db
    try:
        result = TestClient(app).get(f"/api/vehicles/{car_id}")
        assert result.status_code == 200
        body = result.json()
        assert len(body["problem_patterns"]) == 1
        assert body["problem_patterns"][0]["key"] == "airbag"
        assert body["problem_patterns"][0]["count"] == 1
        assert body["problem_patterns"][0]["examples"][0]["odi_number"] == "54321"
        assert body["problem_patterns"][0]["matched_phrases"] == {"54321": "airbag did not deploy"}
    finally:
        app.dependency_overrides.clear()
        engine.dispose()


def test_detects_engine_oil_leaks():
    # Test a real-world style complaint
    complaint = "Vehicle leaking oil at the front of the engine block."
    result = matched_phrases(complaint)

    assert result["engine_oil_leak"] == "leaking oil"

    # Check that uppercase descriptions also work
    result = matched_phrases("ENGINE OIL LEAK DETECTED")
    assert "engine_oil_leak" in result

    # Make sure normal maintenance is not classified as a leak
    result = matched_phrases("Routine engine oil change completed.")
    assert "engine_oil_leak" not in result

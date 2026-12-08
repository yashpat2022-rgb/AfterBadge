
import json
from pathlib import Path
from unittest.mock import MagicMock

import pytest
from app import ai_classifier


def test_classifies_multiple_problems(monkeypatch):
    # Create a fake Gemini client
    fake_client = MagicMock()

    # Pretend Gemini returned two detected problems
    fake_client.models.generate_content.return_value.text = """
    {
        "issues": [
            {
                "category": "engine_stall",
                "evidence": "engine stalled"
            },
            {
                "category": "brake_failure",
                "evidence": "brakes stopped working"
            }
        ]
    }
    """

    # Use the fake client instead of the real Gemini API
    monkeypatch.setattr(
        ai_classifier,
        "create_gemini_client",
        lambda: fake_client
    )

    # Run our classifier
    complaint = "The engine stalled and the brakes stopped working."
    result = ai_classifier.classify_complaint(complaint)

    # Check that both problems were identified
    assert len(result["issues"]) == 2
    assert result["issues"][0]["category"] == "engine_stall"
    assert result["issues"][1]["category"] == "brake_failure"



def test_rejects_invented_evidence(monkeypatch):
    fake_client = MagicMock()

    # Simulate Gemini returning one real and one invented issue
    fake_client.models.generate_content.return_value.text = """
    {
        "issues": [
            {
                "category": "engine_oil_leak",
                "evidence": "engine leaking oil"
            },
            {
                "category": "transmission_failure",
                "evidence": "transmission completely failed"
            }
        ]
    }
    """

    monkeypatch.setattr(
        ai_classifier,
        "create_gemini_client",
        lambda: fake_client
    )

    complaint = "My engine leaking oil was noticed yesterday."

    result = ai_classifier.classify_complaint(complaint)

    # Keep the issue supported by the complaint
    assert len(result["issues"]) == 1
    assert result["issues"][0]["category"] == "engine_oil_leak"



def test_empty_complaint_skips_gemini(monkeypatch):
    # Gemini should never be called for an empty complaint
    def fail_if_called():
        raise AssertionError("Gemini should not be called")

    monkeypatch.setattr(
        ai_classifier,
        "create_gemini_client",
        fail_if_called
    )

    result = ai_classifier.classify_complaint("   ")

    assert result == {"issues": []}



def test_ai_endpoint_disabled_by_default(monkeypatch):
    from fastapi.testclient import TestClient
    from app.main import app

    # Make sure AI is disabled
    monkeypatch.delenv("AFTERBADGE_ENABLE_AI", raising=False)

    # Try calling our AI endpoint
    client = TestClient(app)
    response = client.post("/api/complaints/10459314/analyze")

    # The endpoint should reject the request
    assert response.status_code == 403
    assert response.json()["detail"] == "AI analysis is disabled."



CASES = json.loads((Path(__file__).parent / "fixtures" / "complaint_cases.json").read_text())


@pytest.mark.parametrize("case", CASES, ids=[case["id"] for case in CASES])
def test_labeled_case_keeps_component_and_quote(monkeypatch, case):
    expected = case["expected_issues"]
    for issue in expected:
        assert issue["evidence"] in case["complaint"]
        assert issue["component"] in ai_classifier.COMPONENTS
    if "odi_number" in case:
        assert case["source_url"].endswith("=" + case["odi_number"])

    fake_client = MagicMock()
    fake_client.models.generate_content.return_value.text = json.dumps({"issues": expected})
    monkeypatch.setattr(ai_classifier, "create_gemini_client", lambda: fake_client)

    result = ai_classifier.classify_complaint(case["complaint"])["issues"]
    assert [
        {key: issue[key] for key in ("category", "evidence", "component")} for issue in result
    ] == expected
    expected_flags = {
        "demo-unknown-part": [0],
        "nhtsa-11681478": [2],
        "nhtsa-11184030": [0],
    }
    assert [i for i, issue in enumerate(result) if "uncertainty_reason" in issue] == expected_flags.get(case["id"], [])


def test_unlisted_component_becomes_unknown(monkeypatch):
    fake_client = MagicMock()
    fake_client.models.generate_content.return_value.text = json.dumps({"issues": [
        {"category": "loud_bang", "evidence": "heard a bang", "component": "window motor"},
        {"category": "engine_stall", "evidence": "engine stalled"},
    ]})
    monkeypatch.setattr(ai_classifier, "create_gemini_client", lambda: fake_client)

    result = ai_classifier.classify_complaint("I heard a bang, then the engine stalled.")
    assert [issue["component"] for issue in result["issues"]] == ["unknown", "unknown"]


def test_uncertainty_is_a_flag_not_a_score(monkeypatch):
    fake_client = MagicMock()
    fake_client.models.generate_content.return_value.text = json.dumps({"issues": [
        {"category": "rumble", "evidence": "heard a rumble", "component": "suspension", "uncertain": True, "confidence": 0.95},
        {"category": "warning", "evidence": "brake warning light came on", "component": "brakes", "uncertain": False},
        {"category": "unreported", "evidence": "the wheels fell off", "component": "tires", "uncertain": True},
    ]})
    monkeypatch.setattr(ai_classifier, "create_gemini_client", lambda: fake_client)

    issues = ai_classifier.classify_complaint(
        "I heard a rumble, then the brake warning light came on."
    )["issues"]
    assert len(issues) == 2
    assert issues[0]["uncertainty_reason"] == "Gemini flagged this label as uncertain."
    assert "confidence" not in issues[0]
    assert "uncertainty_reason" not in issues[1]

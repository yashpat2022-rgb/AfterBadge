"""Run from backend with python evaluate.py --live. Only sends the ten fixture texts."""
import argparse
import json
from collections import Counter
from pathlib import Path

from app.ai_classifier import classify_complaint, MODEL


def score(cases, classify):
    found = expected = matched = exact = symptoms = review = 0
    details = []
    for case in cases:
        actual = classify(case["complaint"])["issues"]
        wanted = case["expected_issues"]
        parts = Counter(x["component"] for x in actual)
        labels = Counter(x["component"] for x in wanted)
        found += len(actual)
        expected += len(wanted)
        matched += (parts & labels).total()
        exact += parts == labels
        pairs = lambda items: Counter((x["category"], x["component"]) for x in items)
        symptoms += pairs(actual) == pairs(wanted)
        review += sum(bool(x.get("uncertainty_reason")) for x in actual)
        details.append({"case": case["id"], "expected": wanted, "prediction": actual})
    return {
        "model": MODEL, "cases": len(cases), "exact_part_sets": exact,
        "exact_symptom_and_part_sets": symptoms,
        "part_precision": matched / found if found else None,
        "part_recall": matched / expected if expected else None,
        "issues_for_review": review, "details": details,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", required=True,
                        help="Use the Gemini API once per example. May incur usage charges.")
    parser.parse_args()
    cases = json.loads(Path(__file__).with_name("tests").joinpath("fixtures/complaint_cases.json").read_text())
    try:
        result = score(cases, classify_complaint)
    except Exception as exc:
        raise SystemExit(f"Evaluation stopped ({type(exc).__name__} {getattr(exc, 'code', '')}). Check API access, model and quota. No partial score.") from None
    print(json.dumps(result, indent=2))

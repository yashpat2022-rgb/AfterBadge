from evaluate import score


def test_counts_duplicates_extras_misses_and_empty_cases():
    brake = dict(component="brakes", category="warning")
    stall = dict(component="engine", category="stall")
    cases = [
        dict(id=1, complaint="one", expected_issues=[brake, stall]),
        dict(id=2, complaint="two", expected_issues=[]),
        dict(id=3, complaint="three", expected_issues=[stall]),
    ]
    outputs = {"one": [brake, brake], "two": [], "three": [dict(stall, category="shut_off", uncertainty_reason="check")]}
    result = score(cases, lambda text: {"issues": outputs[text]})
    assert result["exact_part_sets"] == 2
    assert result["exact_symptom_and_part_sets"] == 1
    assert result["part_precision"] == result["part_recall"] == 2/3
    assert result["issues_for_review"] == 1
    assert score(cases, lambda _: {"issues": []})["part_precision"] is None

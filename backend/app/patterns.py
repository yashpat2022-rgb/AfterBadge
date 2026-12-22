"""Transparent, conservative phrase-based grouping of complaint narratives.

This is NOT a defect classifier, a failure estimate, or a diagnosis. Only explicit
phrases from complaint text are counted; each group links to supporting ODI IDs.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
import re
from typing import Iterable
from urllib.parse import quote


@dataclass(frozen=True)
class PatternRule:
    key: str
    title: str
    description: str
    expressions: tuple[str, ...]


BRAKE_PEDAL = r"(?:brake\s+pedal|(?:while braking|when I braked),?\s+(?:the|my)\s+pedal)"


RULES = (
    PatternRule(
        "engine_stall", "Engine stalling / power loss",
        "Narratives mentioning engine stalling or unexpected loss of propulsion.",
        (
            r"\b(?:engine|vehicle|car)\s+(?:suddenly\s+)?(?:stalled|stalls|died|shut\s*(?:off|down)|lost\s+power)\b",
            r"\bloss of (?:engine\s+)?power\b",
            r"\bengine (?:cut|cuts) out\b",
        ),
    ),
    PatternRule(
        "braking", "Brake performance concerns",
        "Reports that describe reduced braking or brakes that would not stop the vehicle.",
        (
            r"\bbrakes?\s+(?:failed|fail|stopped working|not working|lost pressure)\b",
            r"\bbrakes?\s+(?:would not|wouldn't|could not|couldn't)\s+stop\s+(?:the|my)\s+(?:car|vehicle)\b",
            r"\bloss of braking\b",
        ),
    ),
    PatternRule(
        "brake_pedal_pressure", "Brake pedal loses pressure",
        "Reports describing a soft or spongy brake pedal or a pedal that sinks to the floor.",
        (
            rf"\b{BRAKE_PEDAL}\s+(?:felt|feels|went|goes|became|was)\s+(?:very\s+)?(?:soft|spongy)\b",
            rf"\b{BRAKE_PEDAL}\s+(?:went|goes|sank|sinks|dropped|drops)\s+(?:all the way\s+)?to\s+(?:the\s+)?floor\b",
            r"\bbrake pedal\s+(?:lost|loses)\s+pressure\b",
        ),
    ),
    PatternRule(
        "steering", "Steering loss / lockup",
        "Narratives mentioning loss of steering assistance or steering lockup.",
        (
            r"\b(?:loss|lost) of (?:power\s+)?steering\b",
            r"\bsteering (?:wheel\s+)?(?:locked|locks|became stiff)\b",
            r"\bpower steering\s+(?:failed|stopped working)\b",
            r"\bsteering wheel\s+(?:was|became|felt)\s+(?:heavy|hard to turn)\b",
        ),
    ),
    PatternRule(
        "unexpected_acceleration", "Unexpected acceleration",
        "Narratives explicitly alleging acceleration without driver intent.",
        (
            r"\b(?:sudden|unintended|unexpected) acceleration\b",
            r"\baccelerated\s+(?:on its own|without (?:warning|driver input))\b",
            r"\bvehicle surged forward\b",
        ),
    ),
    PatternRule(
        "transmission", "Transmission / shifting concerns",
        "Narratives mentioning rough, delayed, or failed gear changes.",
        (
            r"\b(?:hard|rough|delayed|jerky)\s+shift(?:s|ing)?\b",
            r"\b(?:transmission|gearbox)\s+(?:would not|failed to|did not|does not)\s+shift\b",
            r"\btransmission\s+(?:slipped|slipping)\b",
        ),
    ),
    PatternRule(
        "airbag", "Airbag non-deployment reports",
        "Narratives explicitly reporting that an airbag did not deploy.",
        (
            r"\bair\s?bags?\s+(?:did not|didn't|failed to|never)\s+deploy\b",
            r"\bair\s?bag\s+failure to deploy\b",
        ),
    ),
    PatternRule(
        "electrical", "Electrical power problems",
        "Narratives mentioning electrical failures or unexpectedly drained batteries.",
        (
            r"\b(?:electrical|electronic) system\s+(?:failed|shut down)\b",
            r"\b(?:12[- ]?volt\s+|12v\s+)?battery\s+(?:drained|died|keeps dying)\b",
            r"\b(?:vehicle|car)\s+(?:lost|loses) all electrical power\b",
        ),
    ),
    PatternRule(
        "overheating", "Engine overheating",
        "Narratives explicitly mentioning engine overheating.",
        (
            r"\bengine\s+overheat(?:ed|s|ing)?\b",
            r"\bengine\s+(?:was|is) overheating\b",
        ),
    ),

    PatternRule(
        "engine_oil_leak",
        "Reported engine oil leaks",
        "Complaints explicitly mentioning engine oil leakage.",
        (
            r"\b(?:engine\s+)?oil\s+leak(?:s|ing|ed)?\b",
            r"\bleak(?:s|ing|ed)?\s+(?:engine\s+)?oil\b",
            r"\boil\s+(?:is\s+)?leaking\s+from\s+(?:the\s+)?engine\b",
        ),
    ),
)

# Compile once at module import, not on every complaint.
COMPILED_RULES = tuple(
    (rule, tuple(re.compile(expr, re.IGNORECASE) for expr in rule.expressions))
    for rule in RULES
)


# Match clear denials adjacent to the symptom, rather than suppressing every
# phrase near a negative word. Explicit failures such as "airbag did not deploy"
# and "brakes would not stop the vehicle" contain meaningful negation *inside*
# the matched phrase and must still count.
NEGATED_PREFIX = re.compile(
    r"\b(?:no|without|not|denied|"
    r"(?:did not|didn't|could not|couldn't|never)\s+"
    r"(?:experience[ds]?|notice[ds]?|see|saw|find|found|observe[ds]?|have|had))\s+"
    r"(?:(?:a|an|any|actual|apparent|visible|significant|sudden)\s+)*"
    r"(?:(?:signs?|evidence|indication)\s+of\s+)?"
    r"(?:(?:a|an|any|actual|visible|engine)\s+)*$",
    re.IGNORECASE,
)
NEGATED_SUFFIX = re.compile(
    r"^\s+(?:(?:was|were|is|are)\s+)?"
    r"(?:not\s+(?:detected|found|observed|present|reported)|ruled\s+out)"
    r"\b(?!\s+(?:until|in\s+time)\b)",
    re.IGNORECASE,
)


# A narrowly scoped "or"/"nor" can join two denied symptoms in one list.
# Do not propagate through "and", "but", sentence boundaries or intervening clauses.
DENIED_LIST_CONNECTOR = re.compile(
    r"\s*,?\s*\b(?:or|nor)\s+(?:(?:a|an|any|visible)\s+)*",
    re.IGNORECASE,
)


def explicitly_denied(summary: str, match: re.Match[str]) -> bool:
    # Inspect only a small adjacent context; never let a denial in a previous
    # sentence mask an actual failure elsewhere in the same report.
    before = summary[max(0, match.start() - 120):match.start()]
    after = summary[match.end():match.end() + 100]
    return bool(NEGATED_PREFIX.search(before) or NEGATED_SUFFIX.match(after))


def matched_phrases(summary: str | None) -> dict[str, str]:
    """Return the first non-denied literal phrase per rule, never inferred causes."""
    if not summary or not summary.strip():
        return {}
    candidates = [
        (rule.key, match)
        for rule, expressions in COMPILED_RULES
        for expr in expressions
        for match in expr.finditer(summary)
    ]
    result = {}
    denied_through = None
    # Check longest overlapping phrases first so a specific denial such as
    # "oil leaking from the engine was not detected" also excludes "oil leaking".
    for key, match in sorted(candidates, key=lambda item: (item[1].start(), -item[1].end())):
        denied = explicitly_denied(summary, match)
        if denied_through is not None:
            if match.start() < denied_through:
                denied = denied or match.end() <= denied_through
            else:
                denied = denied or bool(DENIED_LIST_CONNECTOR.fullmatch(
                    summary[denied_through:match.start()]
                ))
        if denied:
            denied_through = max(denied_through or 0, match.end())
        else:
            result.setdefault(key, match.group(0))
    return {rule.key: result[rule.key] for rule in RULES if rule.key in result}


def group_complaints(complaints: Iterable) -> list[dict]:
    """Build evidence-backed groups from SQL Complaint objects, no schema migration.

    Each ODI contributes at most once per group. The response includes a
    quoted match for each report and source links for up to three examples.
    """
    grouped = defaultdict(dict)
    for complaint in complaints:
        odi_number = str(complaint.odi_number)
        for key, phrase in matched_phrases(complaint.summary).items():
            grouped[key].setdefault(odi_number, (complaint.summary, phrase))

    result = []
    for rule in RULES:
        rows = grouped.get(rule.key)
        if not rows:
            continue
        examples = [
            {
                "odi_number": odi,
                "matched_phrase": phrase,
                "summary": summary,
                "source_url": "https://api.nhtsa.gov/complaints/odinumber?odinumber=" + quote(odi, safe=""),
            }
            for odi, (summary, phrase) in list(rows.items())[:3]
        ]
        result.append({
            "key": rule.key,
            "title": rule.title,
            "description": rule.description,
            "count": len(rows),
            "odi_numbers": list(rows),
            "matched_phrases": {odi: phrase for odi, (_, phrase) in rows.items()},
            "examples": examples,
        })
    return sorted(result, key=lambda item: (-item["count"], item["title"]))

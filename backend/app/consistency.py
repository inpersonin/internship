"""Minor Supporting Feature: Cross-Answer Consistency Check.

Detects contradictions between answers in the same questionnaire (e.g., backup frequency
vs backup retention/schedule, 99.9% vs 99.99% uptime, Mumbai vs Singapore residency, 24h vs 72h breach).
"""

import re


CONSISTENCY_PAIRS = [
    {
        "topic": "Backup Frequency",
        "side_a": re.compile(r"\bdaily\s+(?:full\s+)?backups?\b", re.I),
        "side_b": re.compile(r"\bweekly\s+(?:automated\s+|full\s+|backup)?\b", re.I),
        "neg_guard": re.compile(r"\b(?:not|no)\s+(?:currently\s+)?(?:enabled|daily|performed\s+daily)\b", re.I),
        "message": "One answer claims daily backups while another states weekly backups.",
    },
    {
        "topic": "Backup Retention",
        "side_a": re.compile(r"\b30[\s-]*days?\b", re.I),
        "side_b": re.compile(r"\b90[\s-]*days?\b", re.I),
        "neg_guard": None,
        "message": "Conflicting backup retention periods (30 days vs 90 days) across answers.",
    },
    {
        "topic": "Uptime SLA",
        "side_a": re.compile(r"\b99\.99%", re.I),
        "side_b": re.compile(r"\b99\.9%", re.I),
        "neg_guard": re.compile(r"\bdoes\s+not\s+offer\s+a?\s*99\.99%", re.I),
        "message": "Conflicting uptime SLA commitments (99.99% vs 99.9%) across answers.",
    },
    {
        "topic": "Breach Notification",
        "side_a": re.compile(r"\b24[\s-]*hours?\b", re.I),
        "side_b": re.compile(r"\b72[\s-]*hours?\b", re.I),
        "neg_guard": re.compile(r"\bdoes\s+not\s+commit\s+to\s+a?\s*24[\s-]*hour", re.I),
        "message": "Conflicting breach notification timelines (24 hours vs 72 hours) across answers.",
    },
    {
        "topic": "Data Residency",
        "side_a": re.compile(r"\bsingapore\b", re.I),
        "side_b": re.compile(r"\bmumbai\b", re.I),
        "neg_guard": re.compile(r"\bnot\s+(?:hosted\s+in\s+)?singapore\b", re.I),
        "message": "Conflicting hosting regions (Singapore vs Mumbai) across answers.",
    },
]


def check_cross_answer_consistency(answers: list[dict]) -> dict[str, list[dict]]:
    """Return mapping of answer_id -> list of cross-answer conflict flags."""
    conflicts: dict[str, list[dict]] = {}

    for rule in CONSISTENCY_PAIRS:
        group_a = []
        group_b = []
        for ans in answers:
            text = (ans.get("edited_text") or ans.get("draft_text") or "").strip()
            if not text:
                continue
            aid = str(ans["id"])
            # For retention, require backup/retention context
            if rule["topic"] == "Backup Retention" and "backup" not in text.lower() and "retent" not in text.lower():
                continue

            if rule["side_a"].search(text):
                if rule["neg_guard"] and rule["neg_guard"].search(text):
                    pass
                else:
                    group_a.append(ans)
            if rule["side_b"].search(text):
                group_b.append(ans)

        if group_a and group_b:
            for a in group_a:
                for b in group_b:
                    if str(a["id"]) == str(b["id"]):
                        continue
                    conflicts.setdefault(str(a["id"]), []).append(
                        {
                            "topic": rule["topic"],
                            "conflicts_with_question_index": b["question_index"],
                            "conflicts_with_answer_id": str(b["id"]),
                            "message": rule["message"],
                        }
                    )
                    conflicts.setdefault(str(b["id"]), []).append(
                        {
                            "topic": rule["topic"],
                            "conflicts_with_question_index": a["question_index"],
                            "conflicts_with_answer_id": str(a["id"]),
                            "message": rule["message"],
                        }
                    )

    return conflicts

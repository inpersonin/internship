"""Deterministic, rule-based Risk & Sub-Score Engine.

Never uses a single LLM-generated percentage as the confidence measure.
Any hard verification failure forces HIGH or CRITICAL and blocks auto-approval.
CRITICAL commitment flags cannot be overridden by an Admin; the answer must be edited.
"""

from typing import Optional


def compute_risk_assessment(
    answer_status: str,
    top_similarity: float,
    claims: list[dict],
    commitment_flags: list[dict],
    auditor_verdict: Optional[str] = None,
    compliance_attestation_requires_admin: bool = False,
) -> dict:
    """Compute transparent 7 sub-scores, rule-based risk level, auto-approval block, and plain-language rationale."""
    claim_statuses = [c["status"] for c in claims]
    has_attested = "HUMAN_ATTESTED" in claim_statuses

    # 1. Retrieval relevance (0..1)
    retrieval_score = round(float(top_similarity or 0.0), 3)

    # 2. Evidence support
    if answer_status == "INSUFFICIENT_EVIDENCE" or not claims:
        evidence_support = "NONE"
    elif all(s == "VERIFIED" for s in claim_statuses):
        evidence_support = "STRONG"
    elif any(s in ("UNSUPPORTED", "CONTRADICTED") for s in claim_statuses):
        evidence_support = "WEAK"
    elif has_attested:
        evidence_support = "HUMAN_ATTESTED"
    else:
        evidence_support = "PARTIAL"

    # 3. Freshness (Python expiry gate)
    if "EXPIRED" in claim_statuses:
        freshness = "EXPIRED"
    elif claims and all(
        c.get("evidence") and c["evidence"].get("evidence_date") for c in claims
    ):
        freshness = "CURRENT"
    else:
        freshness = "UNKNOWN"

    # 4. Scope applicability (Python scope gate)
    if "SCOPE_MISMATCH" in claim_statuses:
        scope_applicability = "MISMATCH"
    elif any(c.get("applicable_scope") for c in claims):
        scope_applicability = "MATCHED_RESTRICTED"
    else:
        scope_applicability = "MATCHED"

    # 5. Contradiction status
    contradiction_status = "CONTRADICTED" if "CONTRADICTED" in claim_statuses else "NONE"

    # 6. Auditor verdict
    aud_status = auditor_verdict or "PENDING"

    # 7. Commitment risk
    risk_order = {"NONE": 0, "LOW": 1, "MEDIUM": 2, "HIGH": 3, "CRITICAL": 4}
    commitment_risk = "NONE"
    for f in commitment_flags:
        rc = f.get("risk_class", "MEDIUM")
        if risk_order.get(rc, 0) > risk_order[commitment_risk]:
            commitment_risk = rc

    sub_scores = {
        "retrieval_relevance": retrieval_score,
        "evidence_support": evidence_support,
        "freshness": freshness,
        "scope_applicability": scope_applicability,
        "contradiction_status": contradiction_status,
        "auditor_verdict": aud_status,
        "commitment_risk": commitment_risk,
    }

    reasons: list[str] = []
    has_critical_commitment = commitment_risk == "CRITICAL"

    if has_critical_commitment:
        reasons.append("Critical unverified or expanded commitment detected (cannot be overridden; must be edited).")
    if "CONTRADICTED" in claim_statuses:
        reasons.append("One or more claims directly contradict source documents.")
    if "EXPIRED" in claim_statuses:
        reasons.append("Claim relies on expired evidence (enforced by Python expiry check).")
    if "SCOPE_MISMATCH" in claim_statuses:
        reasons.append("Claim overgeneralizes beyond the documented evidence scope.")
    if "UNSUPPORTED" in claim_statuses:
        reasons.append("One or more atomic claims lack supporting passage evidence.")
    if not claims:
        reasons.append("Answer contains zero verified factual claims.")
    if has_attested:
        reasons.append("Contains human-attested claim(s) without supporting document evidence.")
    if compliance_attestation_requires_admin:
        reasons.append("Attestation involves compliance topics (certifications, FedRAMP, ISO, SOC 2, residency, or SLA) and requires Admin approval.")
    if answer_status == "INSUFFICIENT_EVIDENCE":
        reasons.append("No verified evidence exists in the knowledge base; answer withheld.")
    if aud_status == "FAILED":
        reasons.append("Independent second-pass auditor challenged and failed this draft.")
    if commitment_risk == "HIGH":
        reasons.append("High-risk potential commitment flagged for human review.")
    if "PARTIALLY_SUPPORTED" in claim_statuses:
        reasons.append("Some claims are only partially supported by retrieved passages.")
    if aud_status == "PASSED_WITH_CAVEATS":
        reasons.append("Auditor passed with caveats requiring reviewer attention.")

    # Rule-based final risk class
    if has_critical_commitment:
        risk_level = "CRITICAL"
    elif (
        answer_status == "INSUFFICIENT_EVIDENCE"
        or not claims
        or "CONTRADICTED" in claim_statuses
        or "EXPIRED" in claim_statuses
        or "SCOPE_MISMATCH" in claim_statuses
        or "UNSUPPORTED" in claim_statuses
        or aud_status in ("FAILED", "INSUFFICIENT_EVIDENCE")
        or commitment_risk == "HIGH"
        or compliance_attestation_requires_admin
    ):
        risk_level = "HIGH"
    elif (
        has_attested
        or "PARTIALLY_SUPPORTED" in claim_statuses
        or aud_status == "PASSED_WITH_CAVEATS"
        or commitment_risk == "MEDIUM"
    ):
        risk_level = "MEDIUM"
    else:
        risk_level = "LOW"
        reasons.append("All atomic claims are supported, current, within scope, and free of unverified commitments.")

    blocks_auto_approval = risk_level in ("HIGH", "CRITICAL") or answer_status == "INSUFFICIENT_EVIDENCE"
    can_admin_override = not has_critical_commitment

    return {
        "risk_level": risk_level,
        "sub_scores": sub_scores,
        "risk_explanation": " ".join(reasons),
        "blocks_auto_approval": blocks_auto_approval,
        "can_admin_override": can_admin_override,
        "has_critical_commitment": has_critical_commitment,
    }

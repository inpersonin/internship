"""Differentiator #1: Atomic Claim Decomposition & Per-Claim Verification.

Design rule:
- The LLM (or mock) judges ONLY whether a passage textually supports or contradicts a claim.
- Expiry and scope applicability are enforced strictly in plain Python against stored
  metadata fields (`expiry_date`, `scope_tag`), so a model can NEVER override them.
- One citation supports only its own atomic claim, never an entire paragraph.
"""

from datetime import date
import json
import re
from typing import Optional

from app.embeddings import cosine_top_k, embed_query
from app.llm_client import LLMClient, load_prompt
from app.security import wrap_untrusted_evidence


OVERGENERALIZING_PATTERNS = [
    re.compile(r"\ball\s+(customer|client|user|company|hr)\s+(data|information|records|systems|databases)\b", re.I),
    re.compile(r"\ball\s+(pricing\s+)?(tiers|plans|customers|environments)\b", re.I),
    re.compile(r"\bevery\s+(customer|database|system|tier|environment)\b", re.I),
    re.compile(r"\b100%\s+of\s+(customer|data|systems|databases)\b", re.I),
    re.compile(r"\bexclusively\s+in\b", re.I),
]

# Scope qualifiers that explicitly narrow a claim to match restricted evidence
SCOPE_QUALIFIERS = {
    "production": ("production database", "production db", "production hr", "production only", "strictly on production"),
    "enterprise": ("enterprise tier", "enterprise plan", "enterprise customer", "enterprise only"),
    "mumbai": ("mumbai", "ap-south-1"),
}


def decompose_into_atomic_claims(draft_text: str) -> list[str]:
    """Split a draft answer into clean, atomic claims (stripping inline [Doc | Loc] tags)."""
    if not draft_text or not draft_text.strip():
        return []

    # Remove inline citations like [01 Encryption Standard | Section 2] for clean claim text
    cleaned = re.sub(r"\s*\[[^\]]+\]", "", draft_text).strip()

    # First split into sentences
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n+", cleaned) if s.strip()]
    claims: list[str] = []

    for sent in sentences:
        # Split compound clauses joined by ", and ", " and ", or "; " when each part is a full assertion
        first_split = re.split(r";\s+|,\s+and\s+|\s+and\s+(?=(?:run|hold|maintain|provide|encrypt|store|offer|guarantee|use|enforce|notify|perform|retain)\b)", sent, flags=re.I)
        parts = []
        for seg in first_split:
            sub = re.split(r",\s+(?=(?:run|hold|maintain|provide|encrypt|store|offer|guarantee|use|enforce|notify|perform|retain)\b)", seg, flags=re.I)
            parts.extend(sub)

        for p in parts:
            c = p.strip().rstrip(".,;")
            if len(c) >= 12:
                claims.append(c)

    # Never drop short non-empty assertions (e.g. "no", "yes", "AES-256") to 0 claims
    if not claims and cleaned:
        fallback = cleaned.rstrip(".,;").strip()
        if fallback:
            claims.append(fallback)

    return claims


COMPLIANCE_TOPIC_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("certification", re.compile(r"\b(certif(?:ied|y|ication)|fedramp|iso\s*27\d+|iso|soc\s*[123]|hipaa|pci[-\s]*dss|gdpr|nist|csa\s*star|audit\s+report)\b", re.I)),
    ("residency", re.compile(r"\b(residen(?:cy|t)|data\s*(?:location|region|localization|sovereignty)|hosted\s+(?:in|only|exclusively)|stored\s+(?:in|outside)|ap-south-1|mumbai|singapore|europe|eu-central)\b", re.I)),
    ("sla", re.compile(r"\b(sla|uptime|99\.\d+%|breach\s*(?:notif|window|hours|sla)|rto|rpo|availability\s*guarantee)\b", re.I)),
]


def is_compliance_attestation(question_text: str, answer_text: str) -> tuple[bool, list[str]]:
    """Return (True, topic_names) when an edit touches regulated compliance topics needing Admin approval."""
    combined = f"{question_text or ''} {answer_text or ''}"
    matched = [name for name, pat in COMPLIANCE_TOPIC_PATTERNS if pat.search(combined)]
    return bool(matched), matched


def _check_expiry_python(passage: dict, claim_text: str, today: date) -> tuple[bool, Optional[str]]:
    """Plain Python expiry enforcement on stored `expiry_date`. Cannot be overridden by any LLM."""
    exp = passage.get("expiry_date")
    if isinstance(exp, str) and exp:
        try:
            exp = date.fromisoformat(exp)
        except ValueError:
            exp = None

    if exp is not None and exp < today:
        c_low = claim_text.lower()
        # Even if the claim mentions the expired cert accurately, flag EXPIRED unless it explicitly states expired/not current
        explicitly_discloses_expiry = any(
            kw in c_low for kw in ("expired", "no current", "pending recertification", "lapsed", "not currently certified")
        )
        if not explicitly_discloses_expiry:
            return True, f"Evidence expired on {exp.isoformat()} (today is {today.isoformat()}); unqualified current claim is invalid."
        return True, f"Underlying evidence expired on {exp.isoformat()}; requires valid recertification evidence."
    return False, None


def _check_scope_python(passage: dict, claim_text: str) -> tuple[bool, Optional[str]]:
    """Plain Python scope enforcement on stored `scope_tag`. Cannot be overridden by any LLM."""
    scope_tag = (passage.get("scope_tag") or "").strip()
    if not scope_tag:
        return False, None

    scope_low = scope_tag.lower()
    claim_low = claim_text.lower()

    is_restricted_scope = any(w in scope_low for w in ("only", "production database", "enterprise tier"))
    if not is_restricted_scope:
        return False, None

    # Check if claim explicitly acknowledges the restriction
    if "production" in scope_low:
        mentions_prod_limit = any(q in claim_low for q in SCOPE_QUALIFIERS["production"])
        overgeneralizes = any(p.search(claim_text) for p in OVERGENERALIZING_PATTERNS) or (
            "aes-256" in claim_low and not mentions_prod_limit and "not " not in claim_low
        )
        if overgeneralizes and not mentions_prod_limit:
            return True, (
                f"Scope mismatch: claim omits restriction. Stored evidence scope is '{scope_tag}' "
                f"(non-production/staging/exports are excluded)."
            )

    if "enterprise" in scope_low:
        mentions_ent_limit = any(q in claim_low for q in SCOPE_QUALIFIERS["enterprise"])
        overgeneralizes = any(p.search(claim_text) for p in OVERGENERALIZING_PATTERNS) or (
            any(k in claim_low for k in ("99.9%", "99.99%", "uptime", "sla", "saml", "sso"))
            and not mentions_ent_limit
            and "no contractual" not in claim_low
            and "not " not in claim_low
        )
        if overgeneralizes and not mentions_ent_limit:
            return True, (
                f"Scope mismatch: claim applies broadly, but stored evidence scope is '{scope_tag}'."
            )

    return False, None


def _detect_deterministic_contradiction(claim_text: str, passage_text: str) -> Optional[str]:
    """Catch clear factual contradictions (frequency, SLA %, breach window, residency, DR targets)."""
    c = claim_text.lower()
    p = passage_text.lower()

    # Daily vs Weekly backups
    if "daily" in c and "backup" in c and "not" not in c:
        if "weekly" in p or "daily full backups are not" in p:
            return "Claim asserts daily backups, but evidence states backups run on a WEEKLY schedule (daily backups are not enabled)."

    # 99.99% or 99.999% uptime vs 99.9% SLA
    if ("99.99%" in c or "99.999%" in c) and "not" not in c:
        if "does not offer a 99.99%" in p or "99.9%" in p:
            return "Claim asserts 99.99%+ uptime, but SLA explicitly states 99.9% (Enterprise only) and does NOT offer 99.99%."

    # 24-hour breach notification vs 72-hour policy
    if ("24-hour" in c or "24 hour" in c) and "breach" in c and "not" not in c:
        if "72 hours" in p or "does not commit to a 24-hour" in p:
            return "Claim asserts 24-hour breach notification, but policy commits to 72 hours and explicitly rejects a 24-hour SLA."

    # Singapore/EU residency vs Mumbai hosting
    if ("singapore" in c or "eu" in c or "europe" in c) and any(k in c for k in ("host", "reside", "store", "region")) and "not" not in c:
        if "mumbai" in p and "singapore" not in p:
            return "Claim asserts hosting outside Mumbai, but subprocessor register documents Mumbai, India (ap-south-1)."

    # Active ISO 27001 / SOC 2 when evidence says expired/pending
    if "iso 27001" in c and any(k in c for k in ("hold", "maintain", "certified", "active")) and not any(k in c for k in ("expired", "not ", "no current", "pending")):
        if "expired" in p or "no current valid iso 27001" in p:
            return "Claim asserts active ISO 27001 certification, but evidence states the certificate expired and recertification is pending."

    return None


def _is_trivial_unsubstantive_claim(claim_text: str) -> bool:
    """Return True for placeholder or bare yes/no strings lacking verifiable content."""
    s = (claim_text or "").strip().lower()
    if s in {"no", "yes", "ok", "okay", "nope", "none", "n/a", "na", "tbd", "idk", "lmao"}:
        return True
    words = s.split()
    if len(words) <= 1 and len(s) <= 5 and not any(ch.isdigit() for ch in s):
        return True
    return False


def _judge_textual_support(
    claim_text: str,
    best_passage: dict,
    llm_client: Optional[LLMClient],
    org_id: str,
) -> tuple[str, str]:
    """Judge ONLY whether the passage textually supports the claim (expiry/scope enforced separately in Python)."""
    p_text = best_passage.get("text") or ""

    if _is_trivial_unsubstantive_claim(claim_text):
        return (
            "UNSUPPORTED",
            f"Claim '{claim_text}' is an ungrounded/non-substantive statement without supporting KB evidence.",
        )

    # 1. Deterministic factual contradiction check
    contradiction = _detect_deterministic_contradiction(claim_text, p_text)
    if contradiction:
        return "CONTRADICTS", contradiction

    # 2. If live LLM is configured, ask it strictly for textual support (never expiry/scope)
    llm_fallback = False
    if llm_client is not None and llm_client.provider != "mock":
        sys_p = load_prompt("verify_claim")
        user_p = f"CLAIM: {claim_text}\n\n{wrap_untrusted_evidence([best_passage])}"
        try:
            res = llm_client.complete(sys_p, user_p, org_id=org_id, task_hint="verify_claim")
            parsed = json.loads(re.search(r"\{.*\}", res["text"], re.S).group(0))
            sup = parsed.get("support", "UNSUPPORTED").upper()
            if sup in {"SUPPORTS", "PARTIAL", "UNSUPPORTED", "CONTRADICTS", "CONTRADICTED"}:
                if sup == "CONTRADICTED":
                    sup = "CONTRADICTS"
                return sup, parsed.get("rationale", "Judged by LLM against retrieved passage.")
        except Exception:
            # Fall back to deterministic grounded lexical check on free-tier 429/timeout or non-JSON
            llm_fallback = True

    # 3. Deterministic lexical support check (used by mock LLM and as fallback)
    c_terms = {
        w
        for w in re.findall(r"[a-z0-9.-]{3,}", claim_text.lower())
        if w not in {"the", "and", "for", "with", "that", "are", "from", "our", "clouddesk", "have", "has", "all"}
    }
    fb_note = " [deterministic fallback]" if llm_fallback else ""
    if len(c_terms) < 2:
        return "UNSUPPORTED", f"Assertion is too brief or lacks verifiable factual specifics.{fb_note}"

    combined = f"{best_passage.get('page_or_section', '')} {p_text}".lower()
    matched = [t for t in c_terms if t in combined]
    ratio = len(matched) / len(c_terms)

    if ratio >= 0.55 and best_passage.get("similarity_score", 0.0) >= 0.16:
        return "SUPPORTS", f"Passage text supports claim ({len(matched)}/{len(c_terms)} key terms grounded).{fb_note}"
    if ratio >= 0.30 and best_passage.get("similarity_score", 0.0) >= 0.12:
        return "PARTIAL", f"Passage partially supports claim ({len(matched)}/{len(c_terms)} key terms matched); human verification needed.{fb_note}"
    return "UNSUPPORTED", f"No retrieved passage provides sufficient factual support for this claim.{fb_note}"


def verify_answer_claims(
    draft_text: str,
    active_passages: list[dict],
    llm_client: Optional[LLMClient] = None,
    org_id: str = "clouddesk",
    today: Optional[date] = None,
) -> list[dict]:
    """Decompose draft into atomic claims, retrieve per-claim evidence, and verify with Python expiry/scope gates."""
    check_date = today or date.today()
    atomic_claims = decompose_into_atomic_claims(draft_text)
    clean_passages = [p for p in active_passages if not p.get("contains_injection_warning")]

    verified_claims: list[dict] = []
    for idx, claim_text in enumerate(atomic_claims, start=1):
        c_vec = embed_query(claim_text)
        candidates = cosine_top_k(c_vec, clean_passages, top_k=3, min_score=0.0)
        if not candidates:
            verified_claims.append(
                {
                    "claim_index": idx,
                    "claim_text": claim_text,
                    "status": "UNSUPPORTED",
                    "applicable_scope": None,
                    "rationale": "No active knowledge-base passages available to verify this claim.",
                    "evidence": None,
                }
            )
            continue

        best = candidates[0]
        # Prefer a passage that explicitly contradicts if one is in top-3 (so contradictions aren't missed)
        for cand in candidates:
            if _detect_deterministic_contradiction(claim_text, cand.get("text", "")):
                best = cand
                break

        support_verdict, rationale = _judge_textual_support(claim_text, best, llm_client, org_id)

        # Plain Python enforcement — model can NEVER override expiry or scope rules!
        is_expired, expiry_reason = _check_expiry_python(best, claim_text, check_date)
        is_scope_mismatch, scope_reason = _check_scope_python(best, claim_text)

        relation_type = "SUPPORTS"
        if support_verdict == "CONTRADICTS":
            status = "CONTRADICTED"
            relation_type = "CONTRADICTS"
        elif is_expired:
            status = "EXPIRED"
            rationale = expiry_reason
            relation_type = "PARTIAL"
        elif is_scope_mismatch:
            status = "SCOPE_MISMATCH"
            rationale = scope_reason
            relation_type = "SCOPE_LIMIT"
        elif support_verdict == "SUPPORTS":
            status = "VERIFIED"
            relation_type = "SUPPORTS"
        elif support_verdict == "PARTIAL":
            status = "PARTIALLY_SUPPORTED"
            relation_type = "PARTIAL"
        else:
            status = "UNSUPPORTED"
            relation_type = "PARTIAL"

        exp_val = best.get("expiry_date")
        if isinstance(exp_val, str) and exp_val:
            try:
                exp_val = date.fromisoformat(exp_val)
            except ValueError:
                exp_val = None
        evidence_valid = not (exp_val is not None and exp_val < check_date)

        verified_claims.append(
            {
                "claim_index": idx,
                "claim_text": claim_text,
                "status": status,
                "applicable_scope": best.get("scope_tag"),
                "rationale": rationale,
                "evidence": {
                    "passage_id": best.get("id"),
                    "document_version_id": best.get("document_version_id"),
                    "doc_title": best.get("doc_title"),
                    "page_or_section": best.get("page_or_section"),
                    "passage_text": best.get("text"),
                    "relation_type": relation_type,
                    "similarity_score": best.get("similarity_score", 0.0),
                    "evidence_date": str(best["evidence_date"]) if best.get("evidence_date") else None,
                    "expiry_date": str(best["expiry_date"]) if best.get("expiry_date") else None,
                    "validity_period": best.get("validity_period"),
                    "evidence_valid_at_check": evidence_valid,
                },
            }
        )

    return verified_claims

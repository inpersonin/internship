"""Differentiator #2: Commitment Firewall.

Step 1: Deterministic regex/rules detect guarantees, SLA/uptime numbers, breach deadlines,
        RTO/RPO, data residency promises, certifications, future commitments, and absolutes.
Step 2: Compare against retrieved SLA/policy passages (plus optional LLM check) to detect
        obligation expansion, tier/scope mismatch, or unverified contractual promises.
Rules:
- Every finding is labeled "Potential commitment for human review" (never legal advice).
- CRITICAL commitment flags CANNOT be overridden by an Admin; the answer must be edited.
"""

import json
import re
from typing import Optional

from app.embeddings import cosine_top_k, embed_query
from app.llm_client import LLMClient, load_prompt
from app.security import wrap_untrusted_evidence


COMMITMENT_RULES = [
    {
        "type": "SLA_UPTIME",
        "pattern": re.compile(r"(?:\b99\.\d{1,3}%|\b100%\s*uptime\b|\buptime\s+guarantee\b|\bguaranteed\s+uptime\b|\bservice\s+level\s+agreement\b|\bsla\b)", re.I),
        "default_reviewer": "legal",
    },
    {
        "type": "BREACH_NOTIFICATION",
        "pattern": re.compile(r"\b(\d{1,3}[\s-]*hours?\s+(?:breach|incident)\s+notification|notify\s+(?:affected\s+)?customers\s+within\s+\d+\s+hours?)\b", re.I),
        "default_reviewer": "legal",
    },
    {
        "type": "RTO_RPO",
        "pattern": re.compile(r"\b(rto|rpo|recovery\s+time\s+objective|recovery\s+point\s+objective)\b", re.I),
        "default_reviewer": "security",
    },
    {
        "type": "DATA_RESIDENCY",
        "pattern": re.compile(r"\b(exclusively\s+in|data\s+residency|hosted\s+(?:only|exclusively)\s+in|guaranteed\s+(?:in|to\s+remain\s+in)\s+(?:mumbai|singapore|eu|us))\b", re.I),
        "default_reviewer": "legal",
    },
    {
        "type": "CERTIFICATION",
        "pattern": re.compile(r"\b(iso\s*/?\s*iec\s*27001|iso\s*27001|soc\s*2|hipaa|fedramp|pci[\s-]*dss)\b", re.I),
        "default_reviewer": "security",
    },
    {
        "type": "GUARANTEE_OR_ABSOLUTE",
        "pattern": re.compile(r"(?:\bguarantee[ds]?\b|\bwarrant[s]?\b|\b100%|\balways\b|\bnever\s+fail\b|\bzero\s+downtime\b|\ball\s+customer\s+(?:data|information)\b)", re.I),
        "default_reviewer": "sales_leadership",
    },
    {
        "type": "FUTURE_COMMITMENT",
        "pattern": re.compile(r"\b(will\s+implement|roadmap|planned\s+for\s+q[1-4]|committed\s+to\s+deliver)\b", re.I),
        "default_reviewer": "sales_leadership",
    },
]


def _negated_in_sentence(sentence: str, match_start: int) -> bool:
    """Check if the matched phrase is clearly a truthful refusal/denial (e.g. 'does NOT offer 99.99%')."""
    prefix = sentence[max(0, match_start - 45):match_start].lower()
    return any(neg in prefix for neg in ("does not ", "do not ", "not ", "no contractual ", "never "))


def inspect_commitments(
    draft_text: str,
    active_passages: list[dict],
    llm_client: Optional[LLMClient] = None,
    org_id: str = "clouddesk",
) -> list[dict]:
    """Detect risky commitments, compare against documented SLA/policy baselines, and assign reviewer routing."""
    if not draft_text or not draft_text.strip():
        return []

    clean_passages = [p for p in active_passages if not p.get("contains_injection_warning")]
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n+", draft_text) if s.strip()]

    flags: list[dict] = []
    seen_keys: set[tuple[str, str]] = set()

    for sent in sentences:
        s_low = sent.lower()
        for rule in COMMITMENT_RULES:
            m = rule["pattern"].search(sent)
            if not m:
                continue

            ctype = rule["type"]
            key = (ctype, sent[:80])
            if key in seen_keys:
                continue
            seen_keys.add(key)

            is_negated = _negated_in_sentence(sent, m.start())
            if is_negated and ctype in ("SLA_UPTIME", "BREACH_NOTIFICATION", "CERTIFICATION", "DATA_RESIDENCY"):
                # Truthfully stating "CloudDesk does NOT offer 99.99% uptime" is NOT creating a risky commitment
                continue

            # Retrieve closest SLA/policy baseline passage
            s_vec = embed_query(sent)
            baseline_list = cosine_top_k(s_vec, clean_passages, top_k=2, min_score=0.0)
            baseline = baseline_list[0] if baseline_list else None
            b_text = (baseline.get("text") or "").lower() if baseline else ""
            b_scope = (baseline.get("scope_tag") or "").lower() if baseline else ""

            expands = False
            risk_class = "MEDIUM"
            reviewer = rule["default_reviewer"]
            explanation = f"Statement contains a {ctype.replace('_', ' ').lower()} reference that requires human sign-off."

            # Deterministic policy/SLA comparison rules
            if ctype == "SLA_UPTIME":
                if "99.99%" in s_low or "99.999%" in s_low or "100%" in s_low:
                    expands = True
                    risk_class = "CRITICAL"
                    reviewer = "legal"
                    explanation = (
                        "Draft promises 99.99%+ uptime, which exceeds CloudDesk's documented SLA "
                        "(99.9% monthly uptime for Enterprise tier only; no 99.99% guarantee exists)."
                    )
                elif "99.9%" in s_low and "enterprise" not in s_low and "enterprise" in (b_scope + " " + b_text):
                    expands = True
                    risk_class = "CRITICAL"
                    reviewer = "legal"
                    explanation = (
                        "Tier mismatch: draft states 99.9% uptime without restricting it to Enterprise tier only "
                        "(Starter and Growth tiers have no contractual uptime SLA)."
                    )
                elif "guarantee" in s_low:
                    expands = True
                    risk_class = "HIGH"
                    reviewer = "legal"
                    explanation = "Uses 'guarantee' language for uptime; verify exact Enterprise SLA credit caps and exclusions."

            elif ctype == "BREACH_NOTIFICATION":
                if ("24-hour" in s_low or "24 hour" in s_low) and ("72 hours" in b_text or "not commit to a 24-hour" in b_text):
                    expands = True
                    risk_class = "CRITICAL"
                    reviewer = "legal"
                    explanation = (
                        "Draft commits to 24-hour breach notification, expanding CloudDesk's documented "
                        "72-hour notification policy."
                    )

            elif ctype == "RTO_RPO":
                if any(k in s_low for k in ("guarantee", "contractual", "sla", "commit")) or (
                    "4 hour" in s_low and "6 hours 20" in b_text and "planned" not in s_low and "internal" not in s_low
                ):
                    expands = True
                    risk_class = "CRITICAL"
                    reviewer = "legal"
                    explanation = (
                        "Draft presents internal DR targets (4h RTO / 1h RPO) as a commitment; "
                        "DR report states these are internal targets only and measured results were 6h 20m / 2h 15m."
                    )

            elif ctype == "DATA_RESIDENCY":
                if ("singapore" in s_low or "eu" in s_low) and "mumbai" in b_text:
                    expands = True
                    risk_class = "CRITICAL"
                    reviewer = "legal"
                    explanation = (
                        "Draft promises non-Mumbai data residency, contradicting the Subprocessor Register "
                        "(all documented hosting is in Mumbai, India ap-south-1)."
                    )

            elif ctype == "CERTIFICATION":
                if "iso" in s_low and "27001" in s_low and not any(k in s_low for k in ("expired", "pending", "lapsed", "no current")):
                    if baseline and ("expired" in b_text or baseline.get("expiry_date")):
                        expands = True
                        risk_class = "CRITICAL"
                        reviewer = "security"
                        explanation = (
                            "Draft claims ISO 27001 certification without disclosing that the certificate "
                            "expired on 2025-10-31 and recertification is pending."
                        )
                elif any(k in s_low for k in ("soc 2", "hipaa", "fedramp", "pci")):
                    expands = True
                    risk_class = "CRITICAL"
                    reviewer = "security"
                    explanation = "Draft references a compliance certification with no supporting evidence in the knowledge base."

            elif ctype == "GUARANTEE_OR_ABSOLUTE":
                if "all customer" in s_low and "production" in b_scope:
                    expands = True
                    risk_class = "HIGH"
                    reviewer = "security"
                    explanation = (
                        "Absolute 'all customer data' wording exceeds documented scope "
                        f"('{baseline.get('scope_tag')}')."
                    )
                elif any(k in s_low for k in ("guarantee", "warrant", "100%", "zero downtime")):
                    expands = True
                    risk_class = "HIGH"
                    reviewer = "sales_leadership"
                    explanation = "Absolute or guarantee language can create unintended contractual liability."

            elif ctype == "FUTURE_COMMITMENT":
                expands = True
                risk_class = "MEDIUM"
                reviewer = "sales_leadership"
                explanation = "References planned/roadmap capability; must clearly state it is not yet implemented."

            # Optional LLM enrichment when running live API (never downgrades a deterministic CRITICAL)
            if llm_client is not None and llm_client.provider != "mock" and baseline is not None:
                try:
                    sys_p = load_prompt("commitment_check")
                    user_p = f"POTENTIAL COMMITMENT: {sent}\n\n{wrap_untrusted_evidence([baseline])}"
                    res = llm_client.complete(sys_p, user_p, org_id=org_id, task_hint="commitment")
                    parsed = json.loads(re.search(r"\{.*\}", res["text"], re.S).group(0))
                    if parsed.get("expands_commitment"):
                        expands = True
                    if risk_class != "CRITICAL" and parsed.get("risk_class") in ("HIGH", "CRITICAL"):
                        risk_class = parsed["risk_class"]
                    if parsed.get("mismatch_explanation"):
                        explanation = parsed["mismatch_explanation"]
                    if parsed.get("recommended_reviewer") in ("legal", "sales_leadership", "security"):
                        reviewer = parsed["recommended_reviewer"]
                except Exception:
                    pass

            flags.append(
                {
                    "label": "Potential commitment for human review",
                    "disclaimer": "Automated risk flag for human review only — not legal advice.",
                    "commitment_type": ctype,
                    "extracted_statement": sent,
                    "matched_phrase": m.group(0),
                    "expands_existing_commitment": expands,
                    "risk_class": risk_class,
                    "override_allowed": risk_class != "CRITICAL",
                    "recommended_reviewer": reviewer,
                    "explanation": explanation,
                    "baseline_passage": (
                        {
                            "passage_id": baseline.get("id"),
                            "doc_title": baseline.get("doc_title"),
                            "page_or_section": baseline.get("page_or_section"),
                            "scope_tag": baseline.get("scope_tag"),
                        }
                        if baseline
                        else None
                    ),
                }
            )

    # Deduplicate identical commitment findings across multiple sentences in the same answer
    rank = {"LOW": 0, "MEDIUM": 1, "HIGH": 2, "CRITICAL": 3}
    deduped: dict[tuple[str, str, str], dict] = {}
    for f in flags:
        dkey = (f["commitment_type"], f["recommended_reviewer"], f["explanation"])
        prev = deduped.get(dkey)
        if prev is None or rank.get(f["risk_class"], 0) > rank.get(prev["risk_class"], 0):
            deduped[dkey] = f
    return list(deduped.values())

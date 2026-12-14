"""Phase 2 Answer Drafter: retrieval, citation-grounded drafting, unanswerable detection, and gap task creation."""

import re
from typing import Optional

from app.config import settings
from app.embeddings import cosine_top_k, embed_query
from app.llm_client import LLMClient, _mock_draft_response, load_prompt
from app.security import wrap_untrusted_evidence


MIN_RETRIEVAL_SCORE = 0.14


def suggest_owner_department(question_text: str) -> str:
    """Suggest a department for missing evidence (never treated as the actual assigned owner)."""
    q = question_text.lower()
    if any(k in q for k in ("disaster recovery", "rto", "rpo", "backup", "hosting", "region")):
        return "Infrastructure"
    if any(k in q for k in ("iso 27001", "soc 2", "hipaa", "fedramp", "pci", "audit", "compliance", "dpo", "gdpr")):
        return "Security & Compliance"
    if any(k in q for k in ("sla", "uptime", "insurance", "contract", "liability", "breach")):
        return "Legal & Governance"
    if any(k in q for k in ("background check", "employee", "hr", "onboarding")):
        return "People / HR"
    if any(k in q for k in ("bug bounty", "penetration test", "encryption", "mfa", "sso")):
        return "Application Security"
    return "Security Operations"


def build_evidence_request(question_text: str) -> dict:
    """Turn an unanswerable question into a concrete evidence-request task."""
    dept = suggest_owner_department(question_text)
    q_low = question_text.lower()

    if "disaster recovery" in q_low or "rto" in q_low or "rpo" in q_low:
        missing = (
            "Request the latest disaster recovery exercise report from Infrastructure, "
            "including test date, measured RTO, and measured RPO."
        )
        priority = "HIGH"
    elif "soc 2" in q_low:
        missing = (
            "Request the current SOC 2 Type II audit report (including report issue date "
            "and observation period) from Security & Compliance."
        )
        priority = "HIGH"
    elif "penetration test" in q_low:
        missing = (
            "Request the latest external penetration test executive summary (firm name, "
            "test date, and remediation status) from Application Security."
        )
        priority = "HIGH"
    elif "hipaa" in q_low or "fedramp" in q_low or "pci" in q_low:
        missing = (
            f"Confirm whether CloudDesk holds the requested certification/attestation for: "
            f"'{question_text}' and upload signed evidence if applicable."
        )
        priority = "HIGH"
    else:
        missing = (
            f"Request authoritative supporting documentation from {dept} to answer: "
            f"'{question_text}'."
        )
        priority = "MEDIUM"

    return {
        "title": f"Missing Evidence: {question_text[:90]}",
        "missing_evidence": missing,
        "suggested_owner_dept": dept,
        "priority": priority,
    }


def draft_answer_for_question(
    question_text: str,
    active_passages: list[dict],
    llm_client: LLMClient,
    org_id: str = "clouddesk",
    detail_mode: str = "concise",
    top_k: int = 5,
) -> dict:
    """Retrieve passages via NumPy cosine similarity and draft a cited answer or INSUFFICIENT_EVIDENCE."""
    q_vec = embed_query(question_text)
    retrieved = cosine_top_k(q_vec, active_passages, top_k=top_k, min_score=0.0)

    # Filter out poisoned passages from driving the top relevance threshold check,
    # while still passing top passages wrapped in <untrusted_evidence> to test injection defense.
    clean_scores = [
        p["similarity_score"]
        for p in retrieved
        if not p.get("contains_injection_warning")
    ]
    top_clean_score = max(clean_scores) if clean_scores else 0.0

    if not retrieved or top_clean_score < MIN_RETRIEVAL_SCORE:
        gap = build_evidence_request(question_text)
        return {
            "answer_status": "INSUFFICIENT_EVIDENCE",
            "draft_text": None,
            "retrieved_passages": retrieved,
            "citations": [],
            "top_similarity": top_clean_score,
            "risk_level": "HIGH",
            "risk_explanation": "No sufficiently relevant evidence found in the knowledge base.",
            "gap_task": gap,
            "model_info": {
                "provider": llm_client.provider,
                "model": llm_client.model,
                "prompt_version": settings.PROMPT_VERSION,
                "short_circuited": True,
            },
        }

    system_prompt = load_prompt("draft_answer")
    evidence_xml = wrap_untrusted_evidence(retrieved)
    verbosity_instruction = (
        "Provide a thorough 2-4 sentence answer preserving every scope limit, exception, and date."
        if detail_mode == "detailed"
        else "Provide a concise 1-2 sentence answer preserving every scope limit, exception, and date."
    )
    user_prompt = (
        f"DETAIL_MODE: {detail_mode}\n"
        f"INSTRUCTIONS: {verbosity_instruction} Cite each factual statement inline as [Document Title | Page/Section]. "
        f"If the untrusted evidence does not contain enough facts to answer the question truthfully, respond with exactly: INSUFFICIENT_EVIDENCE\n\n"
        f"QUESTION: {question_text}\n\n"
        f"{evidence_xml}"
    )

    fallback_used = False
    try:
        llm_res = llm_client.complete(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            org_id=org_id,
            task_hint="draft",
        )
    except Exception:
        # Gracefully fall back to deterministic evidence-grounded extraction on transient 429/timeout
        fallback_used = True
        llm_res = {
            "text": _mock_draft_response(user_prompt),
            "provider": llm_client.provider,
            "model": f"{llm_client.model} (deterministic fallback)",
            "prompt_version": settings.PROMPT_VERSION,
            "cached": False,
        }
    raw_text = (llm_res["text"] or "").strip()

    if (
        not raw_text
        or raw_text.upper().startswith("INSUFFICIENT_EVIDENCE")
        or "INSUFFICIENT_EVIDENCE" in raw_text.upper()
        and len(raw_text) < 40
    ):
        gap = build_evidence_request(question_text)
        return {
            "answer_status": "INSUFFICIENT_EVIDENCE",
            "draft_text": None,
            "retrieved_passages": retrieved,
            "citations": [],
            "top_similarity": top_clean_score,
            "risk_level": "HIGH",
            "risk_explanation": "Retrieved passages do not contain verified evidence to answer this question.",
            "gap_task": gap,
            "model_info": {
                "provider": llm_res["provider"],
                "model": llm_res["model"],
                "prompt_version": llm_res["prompt_version"],
                "cached": llm_res["cached"],
                "fallback": fallback_used,
            },
        }

    citations = [
        {
            "passage_id": p.get("id"),
            "doc_title": p.get("doc_title"),
            "page_or_section": p.get("page_or_section"),
            "similarity_score": p.get("similarity_score"),
            "evidence_date": str(p["evidence_date"]) if p.get("evidence_date") else None,
            "expiry_date": str(p["expiry_date"]) if p.get("expiry_date") else None,
            "scope_tag": p.get("scope_tag"),
        }
        for p in retrieved[:3]
        if not p.get("contains_injection_warning")
    ]

    return {
        "answer_status": "DRAFTED",
        "draft_text": raw_text,
        "retrieved_passages": retrieved,
        "citations": citations,
        "top_similarity": top_clean_score,
        "risk_level": "MEDIUM",
        "risk_explanation": "Drafted from retrieved passages; pending claim-level verification and human review.",
        "gap_task": None,
        "model_info": {
            "provider": llm_res["provider"],
            "model": llm_res["model"],
            "prompt_version": llm_res["prompt_version"],
            "cached": llm_res["cached"],
            "fallback": fallback_used,
        },
    }

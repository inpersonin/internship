"""Differentiator #3: Change Impact (Document Re-Upload Diffing & What-If Simulator).

Rules:
- Explicitly distinguishes OBSERVED, APPROVED, and SIMULATED changes.
- A SIMULATED change never mutates historical approvals or live answers.
- An OBSERVED document re-upload preserves historical `approvals` rows untouched while
  separately updating `answers.validity_status` to STALE_SOURCE_CHANGED / STALE_SOURCE_EXPIRED.
"""

import re
from typing import Optional

import numpy as np

from app.embeddings import embed_query


def _cosine(a: list[float], b: list[float]) -> float:
    va = np.asarray(a, dtype=np.float32)
    vb = np.asarray(b, dtype=np.float32)
    na = float(np.linalg.norm(va))
    nb = float(np.linalg.norm(vb))
    if na == 0.0 or nb == 0.0:
        return 0.0
    return float(np.dot(va, vb) / (na * nb))


def diff_document_passages(old_passages: list[dict], new_passages: list[dict]) -> dict:
    """Diff passages between document v(N) and v(N+1) via exact text_hash + cosine similarity.

    Returns lists of unchanged, modified, removed, and added passage records.
    """
    new_by_hash = {p["text_hash"]: p for p in new_passages}
    matched_new_indices: set[int] = set()

    unchanged: list[dict] = []
    modified: list[dict] = []
    removed: list[dict] = []

    for old_p in old_passages:
        if old_p["text_hash"] in new_by_hash:
            np_match = new_by_hash[old_p["text_hash"]]
            matched_new_indices.add(np_match["passage_index"])
            unchanged.append({"old_passage_id": old_p["id"], "new_section": np_match["page_or_section"]})
            continue

        # Check semantic similarity against remaining new passages
        best_sim = -1.0
        best_new = None
        for new_p in new_passages:
            if new_p["passage_index"] in matched_new_indices:
                continue
            if old_p.get("embedding") and new_p.get("embedding"):
                sim = _cosine(old_p["embedding"], new_p["embedding"])
                if sim > best_sim:
                    best_sim = sim
                    best_new = new_p

        if best_new is not None and best_sim >= 0.96:
            matched_new_indices.add(best_new["passage_index"])
            unchanged.append({"old_passage_id": old_p["id"], "new_section": best_new["page_or_section"]})
        elif best_new is not None and best_sim >= 0.70:
            matched_new_indices.add(best_new["passage_index"])
            modified.append(
                {
                    "old_passage_id": old_p["id"],
                    "old_section": old_p["page_or_section"],
                    "new_section": best_new["page_or_section"],
                    "similarity": round(best_sim, 3),
                    "old_snippet": old_p["text"][:160],
                    "new_snippet": best_new["text"][:160],
                }
            )
        else:
            removed.append(
                {
                    "old_passage_id": old_p["id"],
                    "old_section": old_p["page_or_section"],
                    "old_snippet": old_p["text"][:160],
                }
            )

    added = [
        {
            "new_section": p["page_or_section"],
            "new_snippet": p["text"][:160],
        }
        for p in new_passages
        if p["passage_index"] not in matched_new_indices
    ]

    affected_old_passage_ids = [m["old_passage_id"] for m in modified] + [r["old_passage_id"] for r in removed]

    return {
        "change_type": "OBSERVED",
        "unchanged_count": len(unchanged),
        "modified_count": len(modified),
        "removed_count": len(removed),
        "added_count": len(added),
        "modified": modified,
        "removed": removed,
        "added": added,
        "affected_old_passage_ids": affected_old_passage_ids,
    }


def _extract_change_keywords(hypothetical_change: str) -> set[str]:
    stop = {
        "move", "moves", "moving", "from", "to", "into", "change", "changes", "changing",
        "update", "updates", "switch", "switches", "replace", "with", "the", "and", "for",
        "our", "what", "if", "hypothetically", "suppose", "new", "will", "be",
    }
    return {w for w in re.findall(r"[a-z0-9-]{3,}", hypothetical_change.lower()) if w not in stop}


def simulate_what_if_change(
    hypothetical_change: str,
    active_passages: list[dict],
    answers_with_claims: list[dict],
) -> dict:
    """What-if simulator (`SIMULATED`): list affected evidence, dependent claims/answers with reasons,
    and answers with no detected dependency. Never modifies approvals or live answers.
    """
    q_vec = embed_query(hypothetical_change)
    keywords = _extract_change_keywords(hypothetical_change)

    # 1. Identify affected passages (semantic similarity OR explicit keyword match)
    affected_passages: list[dict] = []
    affected_passage_ids: set[str] = set()
    for p in active_passages:
        if p.get("contains_injection_warning"):
            continue
        p_low = f"{p.get('doc_title', '')} {p.get('page_or_section', '')} {p.get('text', '')}".lower()
        kw_hits = [k for k in keywords if k in p_low]
        sim = _cosine(q_vec, p["embedding"]) if p.get("embedding") else 0.0
        if kw_hits or sim >= 0.30:
            affected_passage_ids.add(str(p["id"]))
            affected_passages.append(
                {
                    "passage_id": str(p["id"]),
                    "doc_title": p.get("doc_title"),
                    "page_or_section": p.get("page_or_section"),
                    "matched_terms": kw_hits,
                    "similarity": round(sim, 3),
                    "snippet": (p.get("text") or "")[:180],
                }
            )

    # 2. Trace dependent claims & answers vs independent answers
    affected_answers: list[dict] = []
    unaffected_answers: list[dict] = []

    for ans in answers_with_claims:
        dependent_claims: list[dict] = []
        ans_text_low = f"{ans.get('question_text', '')} {ans.get('edited_text') or ans.get('draft_text') or ''}".lower()

        for c in ans.get("claims") or []:
            c_low = (c.get("claim_text") or "").lower()
            c_pid = str(c.get("passage_id") or "")
            c_kw_hits = [k for k in keywords if k in c_low]
            via_lineage = c_pid in affected_passage_ids

            if via_lineage or c_kw_hits:
                reason_parts = []
                if via_lineage:
                    reason_parts.append(
                        f"Claim depends on affected passage in {c.get('doc_title') or 'source doc'} ({c.get('page_or_section') or 'section'})."
                    )
                if c_kw_hits:
                    reason_parts.append(f"Claim directly references changed concept(s): {', '.join(sorted(c_kw_hits))}.")
                dependent_claims.append(
                    {
                        "claim_id": str(c.get("id") or ""),
                        "claim_text": c.get("claim_text"),
                        "reason": " ".join(reason_parts),
                    }
                )

        # Fallback check if answer has no decomposed claims yet but mentions changed entity directly
        ans_kw_hits = [k for k in keywords if k in ans_text_low]
        cur_status = ans.get("answer_status") or "DRAFTED"
        cur_risk = ans.get("risk_level") or "MEDIUM"
        if dependent_claims or ans_kw_hits:
            reason = (
                " ".join(dict.fromkeys(dc["reason"] for dc in dependent_claims))
                if dependent_claims
                else f"Answer text directly references changed concept(s): {', '.join(sorted(ans_kw_hits))}."
            )
            proj_status = "REVALIDATION_REQUIRED" if cur_status == "APPROVED" else "NEEDS_REVIEW"
            proj_risk = "CRITICAL" if cur_status == "APPROVED" or cur_risk == "CRITICAL" else "HIGH"
            if dependent_claims:
                diff_summary = (
                    f"Original: {cur_status.replace('_', ' ').title()} ({cur_risk} Risk, evidence current) -> "
                    f"Simulated: {proj_status.replace('_', ' ').title()} ({proj_risk} Risk; {len(dependent_claims)} dependent claim(s) invalidated)."
                )
            else:
                diff_summary = (
                    f"Original: {cur_status.replace('_', ' ').title()} ({cur_risk} Risk) -> "
                    f"Simulated: {proj_status.replace('_', ' ').title()} ({proj_risk} Risk; wording conflicts with hypothetical scenario)."
                )
            affected_answers.append(
                {
                    "answer_id": str(ans["id"]),
                    "question_index": ans["question_index"],
                    "question_text": ans["question_text"],
                    "answer_status": cur_status,
                    "current_status": cur_status,
                    "current_risk": cur_risk,
                    "projected_status": proj_status,
                    "projected_risk": proj_risk,
                    "status": proj_status,
                    "dependent_claims": dependent_claims,
                    "reason": reason,
                    "difference_from_original": diff_summary,
                }
            )
        else:
            unaffected_answers.append(
                {
                    "answer_id": str(ans["id"]),
                    "question_index": ans["question_index"],
                    "question_text": ans["question_text"],
                    "answer_status": cur_status,
                }
            )

    approved_at_risk = sum(1 for a in affected_answers if a["current_status"] == "APPROVED")
    claims_impacted = sum(len(a["dependent_claims"]) for a in affected_answers)

    return {
        "change_type": "SIMULATED",
        "notice": "Simulated what-if analysis only — no evidence, answers, or historical approvals were modified.",
        "hypothetical_change": hypothetical_change,
        "affected_evidence_count": len(affected_passages),
        "affected_answers_count": len(affected_answers),
        "unaffected_answers_count": len(unaffected_answers),
        "approved_at_risk_count": approved_at_risk,
        "claims_impacted_count": claims_impacted,
        "affected_evidence": affected_passages,
        "affected_answers": affected_answers,
        "unaffected_answers": unaffected_answers,
    }

"""Shared verification pipeline helpers used by both API routes and background jobs."""

import json
import uuid
from typing import Optional

from app.auditor import audit_answer
from app.claim_verifier import is_compliance_attestation, verify_answer_claims
from app.commitment_firewall import inspect_commitments
from app.db import get_conn
from app.llm_client import LLMClient, make_postgres_cache_hooks
from app.risk_engine import compute_risk_assessment


def load_active_org_passages(org_id: str) -> list[dict]:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    p.id::text AS id,
                    p.document_version_id::text AS document_version_id,
                    d.id::text AS document_id,
                    d.title AS doc_title,
                    d.category AS doc_category,
                    p.page_or_section,
                    p.text,
                    p.text_hash,
                    p.embedding,
                    p.scope_tag,
                    p.evidence_date,
                    p.expiry_date,
                    p.validity_period,
                    p.contains_injection_warning
                FROM passages p
                JOIN document_versions dv ON dv.id = p.document_version_id
                JOIN documents d ON d.id = dv.document_id
                WHERE p.org_id = %s
                  AND p.is_active = TRUE
                  AND dv.status = 'active'
                  AND d.doc_kind = 'knowledge_base'
                ORDER BY d.created_at ASC, p.passage_index ASC
                """,
                (org_id,),
            )
            return cur.fetchall()


def make_llm_client() -> LLMClient:
    getter, setter = make_postgres_cache_hooks(get_conn)
    return LLMClient(cache_getter=getter, cache_setter=setter)


def run_verification_and_persist(
    *,
    cur,
    org_id: str,
    answer_id: str,
    question_text: str,
    text_to_verify: Optional[str],
    base_status: str,
    top_similarity: float,
    retrieved_passages: list[dict],
    active_passages: list[dict],
    llm: LLMClient,
    actor_name: str,
    actor_role: str,
    detail_mode: str,
    model_info: dict,
    gap_task: Optional[dict] = None,
    is_human_edit: bool = False,
    reused_from_answer_id: Optional[str] = None,
    auditor_backend_override: Optional[str] = None,
    attest_without_evidence: bool = False,
    attestation_reason: Optional[str] = None,
) -> dict:
    """Shared pipeline: claim verification -> commitment firewall -> independent auditor -> risk -> DB persist."""
    claims = (
        verify_answer_claims(text_to_verify, active_passages, llm_client=llm, org_id=org_id)
        if text_to_verify
        else []
    )

    reason_clean = (attestation_reason or "").strip()
    attestation_info: dict = {}
    if attest_without_evidence and claims and reason_clean:
        any_attested = False
        for c in claims:
            if c["status"] in ("UNSUPPORTED", "PARTIALLY_SUPPORTED"):
                c["status"] = "HUMAN_ATTESTED"
                c["rationale"] = f"attested by {actor_name}, no document evidence — Reason: {reason_clean}"
                c["evidence"] = None
                any_attested = True
        if any_attested:
            is_comp, topics = is_compliance_attestation(question_text, text_to_verify or "")
            attestation_info = {
                "attested": True,
                "attested_by": actor_name,
                "attested_role": actor_role,
                "reason": reason_clean,
                "label": f"attested by {actor_name}, no document evidence",
                "requires_admin_approval": is_comp,
                "compliance_topics": topics,
            }

    commitments = (
        inspect_commitments(text_to_verify, active_passages, llm_client=llm, org_id=org_id)
        if text_to_verify
        else []
    )
    getter, setter = make_postgres_cache_hooks(get_conn)
    auditor_res = audit_answer(
        question_text=question_text,
        draft_text=text_to_verify,
        claims=claims,
        commitment_flags=commitments,
        retrieved_passages=retrieved_passages,
        org_id=org_id,
        cache_getter=getter,
        cache_setter=setter,
        backend_override=auditor_backend_override,
    )
    risk = compute_risk_assessment(
        answer_status=base_status,
        top_similarity=top_similarity,
        claims=claims,
        commitment_flags=commitments,
        auditor_verdict=auditor_res["verdict"],
        compliance_attestation_requires_admin=bool(attestation_info.get("requires_admin_approval")),
    )

    used_fallback = bool(
        (model_info or {}).get("fallback")
        or auditor_res.get("fallback")
        or any("[deterministic fallback]" in (c.get("rationale") or "") for c in claims)
    )
    if used_fallback:
        model_info = {**(model_info or {}), "fallback": True}

    final_status = base_status
    if base_status != "INSUFFICIENT_EVIDENCE":
        final_status = (
            "NEEDS_REVIEW"
            if risk["blocks_auto_approval"] or risk["risk_level"] != "LOW"
            else "DRAFTED"
        )

    cur.execute("DELETE FROM claims WHERE answer_id = %s AND org_id = %s", (answer_id, org_id))
    for c in claims:
        claim_id = str(uuid.uuid4())
        matched_comm = next(
            (f for f in commitments if c["claim_text"][:40].lower() in f["extracted_statement"].lower()),
            None,
        )
        cur.execute(
            """
            INSERT INTO claims (
                id, org_id, answer_id, claim_index, claim_text, status,
                applicable_scope, rationale, is_commitment, commitment_details
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb)
            """,
            (
                claim_id,
                org_id,
                answer_id,
                c["claim_index"],
                c["claim_text"],
                c["status"],
                c["applicable_scope"],
                c["rationale"],
                matched_comm is not None,
                json.dumps(matched_comm) if matched_comm else None,
            ),
        )
        ev = c.get("evidence")
        if ev and ev.get("passage_id") and ev.get("document_version_id"):
            cur.execute(
                "SELECT 1 FROM passages WHERE id = %s AND document_version_id = %s AND org_id = %s",
                (ev["passage_id"], ev["document_version_id"], org_id),
            )
            if cur.fetchone():
                cur.execute(
                    """
                    INSERT INTO claim_evidence (
                        org_id, claim_id, passage_id, document_version_id, relation_type,
                        similarity_score, evidence_date, expiry_date, validity_period, evidence_valid_at_check
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        org_id,
                        claim_id,
                        ev["passage_id"],
                        ev["document_version_id"],
                        ev["relation_type"],
                        ev["similarity_score"],
                        ev["evidence_date"],
                        ev["expiry_date"],
                        ev["validity_period"],
                        ev["evidence_valid_at_check"],
                    ),
                )
            else:
                from app.embeddings import invalidate_org_cache
                invalidate_org_cache(org_id)

    if is_human_edit:
        cur.execute(
            """
            UPDATE answers
            SET edited_text = %s,
                answer_status = %s,
                validity_status = 'CURRENT',
                risk_level = %s,
                sub_scores = %s::jsonb,
                risk_explanation = %s,
                auditor_verdict = %s,
                auditor_findings = %s::jsonb,
                commitment_flags = %s::jsonb,
                attestation_info = %s::jsonb,
                updated_at = NOW()
            WHERE id = %s AND org_id = %s
            """,
            (
                text_to_verify,
                final_status,
                risk["risk_level"],
                json.dumps(risk["sub_scores"]),
                risk["risk_explanation"],
                auditor_res["verdict"],
                json.dumps(auditor_res),
                json.dumps(commitments),
                json.dumps(attestation_info),
                answer_id,
                org_id,
            ),
        )
    else:
        cur.execute(
            """
            UPDATE answers
            SET detail_mode = %s,
                draft_text = %s,
                answer_status = %s,
                validity_status = 'CURRENT',
                risk_level = %s,
                sub_scores = %s::jsonb,
                risk_explanation = %s,
                auditor_verdict = %s,
                auditor_findings = %s::jsonb,
                commitment_flags = %s::jsonb,
                attestation_info = '{}'::jsonb,
                reused_from_answer_id = COALESCE(%s, reused_from_answer_id),
                model_info = %s::jsonb,
                updated_at = NOW()
            WHERE id = %s AND org_id = %s
            """,
            (
                detail_mode,
                text_to_verify,
                final_status,
                risk["risk_level"],
                json.dumps(risk["sub_scores"]),
                risk["risk_explanation"],
                auditor_res["verdict"],
                json.dumps(auditor_res),
                json.dumps(commitments),
                reused_from_answer_id,
                json.dumps(model_info),
                answer_id,
                org_id,
            ),
        )

    cur.execute(
        """
        INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
        VALUES (%s, 'answer', %s, %s, %s, %s, %s::jsonb)
        """,
        (
            org_id,
            answer_id,
            "HUMAN_EDITED"
            if is_human_edit
            else ("REUSED_AND_REVALIDATED" if reused_from_answer_id else "DRAFT_GENERATED"),
            actor_name,
            actor_role,
            json.dumps(
                {
                    "detail_mode": detail_mode,
                    "answer_status": final_status,
                    "text": text_to_verify,
                    "risk_level": risk["risk_level"],
                    "sub_scores": risk["sub_scores"],
                    "auditor_verdict": auditor_res["verdict"],
                    "auditor_model": auditor_res["auditor_model"],
                    "claim_count": len(claims),
                    "commitment_count": len(commitments),
                    "model_info": model_info,
                    "attestation_info": attestation_info,
                }
            ),
        ),
    )

    if attestation_info.get("attested"):
        cur.execute(
            """
            INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
            VALUES (%s, 'answer', %s, 'HUMAN_ATTESTED', %s, %s, %s::jsonb)
            """,
            (org_id, answer_id, actor_name, actor_role, json.dumps(attestation_info)),
        )

    if gap_task:
        cur.execute(
            """
            INSERT INTO tasks (
                org_id, answer_id, task_type, title, missing_evidence,
                suggested_owner_dept, priority, status
            )
            VALUES (%s, %s, 'EVIDENCE_GAP', %s, %s, %s, %s, 'OPEN')
            """,
            (
                org_id,
                answer_id,
                gap_task["title"],
                gap_task["missing_evidence"],
                gap_task["suggested_owner_dept"],
                gap_task["priority"],
            ),
        )

    for flag in commitments:
        if flag["risk_class"] in ("HIGH", "CRITICAL"):
            cur.execute(
                """
                INSERT INTO tasks (
                    org_id, answer_id, task_type, title, missing_evidence,
                    suggested_owner_dept, priority, status
                )
                VALUES (%s, %s, 'COMMITMENT_REVIEW', %s, %s, %s, %s, 'OPEN')
                """,
                (
                    org_id,
                    answer_id,
                    f"Commitment Review ({flag['commitment_type']}): {flag['matched_phrase']}",
                    flag["explanation"],
                    flag["recommended_reviewer"],
                    flag["risk_class"],
                ),
            )

    return {
        "status": final_status,
        "risk": risk,
        "claims": claims,
        "commitments": commitments,
        "auditor": auditor_res,
        "attestation_info": attestation_info,
    }

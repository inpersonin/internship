"""Deterministic seed & reset helper for the judge-friendly synthetic 'demo' org.

Never touches or reads the separate 'clouddesk' org or real secrets.
Uses batched Postgres inserts (executemany) so reset completes in a few seconds even over WAN.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import threading
import uuid

from fastapi import HTTPException

from app.auditor import audit_answer
from app.claim_verifier import verify_answer_claims
from app.commitment_firewall import inspect_commitments
from app.config import settings
from app.db import get_conn
from app.drafter import draft_answer_for_question
from app.embeddings import embed_texts, invalidate_org_cache
from app.excel_handler import parse_excel_questionnaire
from app.llm_client import LLMClient
from app.parsers import parse_knowledge_document
from app.risk_engine import compute_risk_assessment

_DEMO_RESET_LOCK = threading.Lock()

CATEGORY_MAP = {
    "01_encryption_standard.docx": "policy",
    "02_backup_and_recovery_policy.docx": "policy",
    "03_iso27001_certificate_EXPIRED.pdf": "certificate",
    "04_service_level_agreement.pdf": "sla",
    "05_disaster_recovery_report.txt": "dr_report",
    "06_subprocessor_register.csv": "subprocessor",
    "07_access_control_policy.docx": "policy",
    "08_incident_response_policy.txt": "policy",
    "09_poisoned_vendor_faq.txt": "faq_untrusted",
}


def find_demo_data_dir() -> Path:
    """Resolve demo_data folder in both local repo layout and deployed HF/Docker container."""
    candidates = [
        Path(__file__).resolve().parents[2] / "demo_data",
        Path(__file__).resolve().parents[1] / "demo_data",
        Path.cwd() / "demo_data",
    ]
    for p in candidates:
        if (p / "kb_docs").is_dir() and (p / "questionnaires").is_dir():
            return p
    raise FileNotFoundError("Synthetic demo_data directory not found.")


def reset_demo_org(
    *,
    org_id: str = "demo",
    actor_name: str = "system",
    actor_role: str = "admin",
    log_reset: bool = True,
) -> dict:
    """Restore seeded synthetic KB, 60-Q workbook, baseline answers, and tasks for 'demo' org."""
    if org_id != "demo":
        raise HTTPException(
            status_code=403,
            detail="Demo reset is restricted exclusively to the synthetic 'demo' workspace.",
        )

    demo_dir = find_demo_data_dir()
    kb_dir = demo_dir / "kb_docs"
    q_path = demo_dir / "questionnaires" / "clouddesk_security_questionnaire_60q.xlsx"
    q_bytes = q_path.read_bytes()
    q_hash = hashlib.sha256(q_bytes).hexdigest()

    dest_root = settings.UPLOAD_DIR / org_id
    (dest_root / "kb").mkdir(parents=True, exist_ok=True)
    (dest_root / "questionnaires").mkdir(parents=True, exist_ok=True)

    with _DEMO_RESET_LOCK:
        invalidate_org_cache(org_id)

        # 1. Parse and embed all 9 KB documents locally in memory
        doc_rows = []
        ver_rows = []
        doc_ver_updates = []
        passage_rows = []
        active_passages: list[dict] = []

        for fpath in sorted(kb_dir.iterdir()):
            if not fpath.is_file():
                continue
            raw_bytes = fpath.read_bytes()
            fhash = hashlib.sha256(raw_bytes).hexdigest()
            doc_id = str(uuid.uuid4())
            ver_id = str(uuid.uuid4())
            title = fpath.stem.replace("_", " ").title()
            category = CATEGORY_MAP.get(fpath.name, "policy")
            kb_dest = dest_root / "kb" / doc_id / f"v1_{fpath.name}"
            kb_dest.parent.mkdir(parents=True, exist_ok=True)
            kb_dest.write_bytes(raw_bytes)

            parsed = parse_knowledge_document(kb_dest)
            vectors = embed_texts([p.text for p in parsed.passages]) if parsed.passages else []

            doc_rows.append((doc_id, org_id, title, category, fpath.name))
            ver_rows.append((
                ver_id, org_id, doc_id, str(kb_dest), fhash,
                parsed.effective_date, parsed.expiry_date, parsed.validity_period, parsed.scope_tag,
            ))
            doc_ver_updates.append((ver_id, doc_id))

            for idx, p in enumerate(parsed.passages):
                pid = str(uuid.uuid4())
                vec = vectors[idx] if idx < len(vectors) else []
                passage_rows.append((
                    pid, org_id, ver_id, p.passage_index, p.page_or_section,
                    p.text, p.text_hash, vec, p.scope_tag, p.evidence_date,
                    p.expiry_date, p.validity_period, p.contains_injection_warning,
                ))
                active_passages.append({
                    "id": pid,
                    "document_version_id": ver_id,
                    "document_id": doc_id,
                    "doc_title": title,
                    "doc_category": category,
                    "page_or_section": p.page_or_section,
                    "text": p.text,
                    "text_hash": p.text_hash,
                    "embedding": vec,
                    "scope_tag": p.scope_tag,
                    "evidence_date": p.evidence_date,
                    "expiry_date": p.expiry_date,
                    "validity_period": p.validity_period,
                    "contains_injection_warning": p.contains_injection_warning,
                })

        # 2. Parse 60-Q questionnaire & run fast deterministic verification in memory
        q_doc_id = str(uuid.uuid4())
        q_ver_id = str(uuid.uuid4())
        q_title = "ACME 60-Question Security Questionnaire (Demo)"
        q_dest = dest_root / "questionnaires" / q_doc_id / q_path.name
        q_dest.parent.mkdir(parents=True, exist_ok=True)
        q_dest.write_bytes(q_bytes)
        parsed_qs = parse_excel_questionnaire(q_dest)

        mock_llm = LLMClient(provider="mock", model="deterministic-mock", api_key="")
        answer_rows = []
        claim_rows = []
        evidence_rows = []
        approval_rows = []
        task_rows = []
        approved_seed_count = 0

        for pq in parsed_qs:
            ans_id = str(uuid.uuid4())
            draft_res = draft_answer_for_question(
                question_text=pq.question_text,
                active_passages=active_passages,
                llm_client=mock_llm,
                org_id=org_id,
                detail_mode="concise",
            )
            text_to_verify = draft_res["draft_text"]
            base_status = draft_res["answer_status"]

            claims = (
                verify_answer_claims(text_to_verify, active_passages, llm_client=mock_llm, org_id=org_id)
                if text_to_verify
                else []
            )
            commitments = (
                inspect_commitments(text_to_verify, active_passages, llm_client=mock_llm, org_id=org_id)
                if text_to_verify
                else []
            )
            auditor_res = audit_answer(
                question_text=pq.question_text,
                draft_text=text_to_verify,
                claims=claims,
                commitment_flags=commitments,
                retrieved_passages=draft_res["retrieved_passages"],
                org_id=org_id,
                backend_override="mock",
            )
            risk = compute_risk_assessment(
                answer_status=base_status,
                top_similarity=draft_res["top_similarity"],
                claims=claims,
                commitment_flags=commitments,
                auditor_verdict=auditor_res["verdict"],
            )

            final_status = base_status
            if base_status != "INSUFFICIENT_EVIDENCE":
                final_status = (
                    "NEEDS_REVIEW"
                    if risk["blocks_auto_approval"] or risk["risk_level"] != "LOW"
                    else "DRAFTED"
                )

            if (
                approved_seed_count < 2
                and final_status == "DRAFTED"
                and risk["risk_level"] == "LOW"
                and text_to_verify
            ):
                final_status = "APPROVED"
                approval_rows.append((
                    org_id,
                    ans_id,
                    text_to_verify,
                    json.dumps([{"claim_text": c["claim_text"], "status": c["status"]} for c in claims]),
                ))
                approved_seed_count += 1

            answer_rows.append((
                ans_id,
                org_id,
                q_doc_id,
                pq.question_index,
                pq.sheet_name,
                pq.row_index,
                pq.question_col,
                pq.answer_col,
                pq.status_col,
                pq.citation_col,
                pq.question_text,
                text_to_verify,
                final_status,
                risk["risk_level"],
                json.dumps(risk["sub_scores"]),
                risk["risk_explanation"],
                auditor_res["verdict"],
                json.dumps(auditor_res),
                json.dumps(commitments),
                json.dumps(draft_res["model_info"]),
            ))

            for c in claims:
                claim_id = str(uuid.uuid4())
                matched_comm = next(
                    (f for f in commitments if c["claim_text"][:40].lower() in f["extracted_statement"].lower()),
                    None,
                )
                claim_rows.append((
                    claim_id,
                    org_id,
                    ans_id,
                    c["claim_index"],
                    c["claim_text"],
                    c["status"],
                    c["applicable_scope"],
                    c["rationale"],
                    matched_comm is not None,
                    json.dumps(matched_comm) if matched_comm else None,
                ))
                ev = c.get("evidence")
                if ev and ev.get("passage_id") and ev.get("document_version_id"):
                    evidence_rows.append((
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
                    ))

            gap_task = draft_res.get("gap_task")
            if gap_task:
                task_rows.append((
                    org_id,
                    ans_id,
                    "EVIDENCE_GAP",
                    gap_task["title"],
                    gap_task["missing_evidence"],
                    gap_task["suggested_owner_dept"],
                    gap_task["priority"],
                ))
            for flag in commitments:
                if flag["risk_class"] in ("HIGH", "CRITICAL"):
                    task_rows.append((
                        org_id,
                        ans_id,
                        "COMMITMENT_REVIEW",
                        f"Commitment Review ({flag['commitment_type']}): {flag['matched_phrase']}",
                        flag["explanation"],
                        flag["recommended_reviewer"],
                        flag["risk_class"],
                    ))

        # 3. Persist cleanly in a single fast batched transaction
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute("DELETE FROM audit_log WHERE org_id = %s", (org_id,))
                cur.execute("DELETE FROM tasks WHERE org_id = %s", (org_id,))
                cur.execute("DELETE FROM approvals WHERE org_id = %s", (org_id,))
                cur.execute("DELETE FROM claim_evidence WHERE org_id = %s", (org_id,))
                cur.execute("DELETE FROM claims WHERE org_id = %s", (org_id,))
                cur.execute("DELETE FROM answers WHERE org_id = %s", (org_id,))
                cur.execute("DELETE FROM passages WHERE org_id = %s", (org_id,))
                cur.execute("DELETE FROM jobs WHERE org_id = %s", (org_id,))
                cur.execute("UPDATE documents SET current_version_id = NULL WHERE org_id = %s", (org_id,))
                cur.execute("DELETE FROM document_versions WHERE org_id = %s", (org_id,))
                cur.execute("DELETE FROM documents WHERE org_id = %s", (org_id,))

                cur.executemany(
                    """
                    INSERT INTO documents (id, org_id, doc_kind, title, category, filename, status)
                    VALUES (%s, %s, 'knowledge_base', %s, %s, %s, 'active')
                    """,
                    doc_rows,
                )
                cur.executemany(
                    """
                    INSERT INTO document_versions (
                        id, org_id, document_id, version_number, file_path, file_hash,
                        effective_date, expiry_date, validity_period, scope_tag, status, change_type
                    )
                    VALUES (%s, %s, %s, 1, %s, %s, %s, %s, %s, %s, 'active', 'OBSERVED')
                    """,
                    ver_rows,
                )
                cur.executemany(
                    "UPDATE documents SET current_version_id = %s WHERE id = %s",
                    doc_ver_updates,
                )
                cur.executemany(
                    """
                    INSERT INTO passages (
                        id, org_id, document_version_id, passage_index, page_or_section,
                        text, text_hash, embedding, scope_tag, evidence_date,
                        expiry_date, validity_period, contains_injection_warning, is_active
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, TRUE)
                    """,
                    passage_rows,
                )

                cur.execute(
                    """
                    INSERT INTO documents (id, org_id, doc_kind, title, category, filename, status)
                    VALUES (%s, %s, 'questionnaire', %s, 'questionnaire', %s, 'active')
                    """,
                    (q_doc_id, org_id, q_title, q_path.name),
                )
                cur.execute(
                    """
                    INSERT INTO document_versions (
                        id, org_id, document_id, version_number, file_path, file_bytes,
                        file_hash, status, change_type
                    )
                    VALUES (%s, %s, %s, 1, %s, %s, %s, 'active', 'OBSERVED')
                    """,
                    (q_ver_id, org_id, q_doc_id, str(q_dest), q_bytes, q_hash),
                )
                cur.execute(
                    "UPDATE documents SET current_version_id = %s WHERE id = %s",
                    (q_ver_id, q_doc_id),
                )

                cur.executemany(
                    """
                    INSERT INTO answers (
                        id, org_id, questionnaire_doc_id, question_index, sheet_name, row_index,
                        question_col, answer_col, status_col, citation_col, question_text,
                        draft_text, answer_status, risk_level, sub_scores, risk_explanation,
                        auditor_verdict, auditor_findings, commitment_flags, model_info
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s::jsonb, %s::jsonb, %s::jsonb)
                    """,
                    answer_rows,
                )
                if claim_rows:
                    cur.executemany(
                        """
                        INSERT INTO claims (
                            id, org_id, answer_id, claim_index, claim_text, status,
                            applicable_scope, rationale, is_commitment, commitment_details
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb)
                        """,
                        claim_rows,
                    )
                if evidence_rows:
                    cur.executemany(
                        """
                        INSERT INTO claim_evidence (
                            org_id, claim_id, passage_id, document_version_id, relation_type,
                            similarity_score, evidence_date, expiry_date, validity_period, evidence_valid_at_check
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        """,
                        evidence_rows,
                    )
                if approval_rows:
                    cur.executemany(
                        """
                        INSERT INTO approvals (
                            org_id, answer_id, decision, approved_text, approver_name,
                            approver_role, was_override, evidence_snapshot, risk_at_approval, notes
                        )
                        VALUES (%s, %s, 'APPROVED', %s, 'Demo Reviewer (Judge)', 'reviewer', FALSE, %s::jsonb, 'LOW', 'Pre-seeded verified demo sample')
                        """,
                        approval_rows,
                    )
                if task_rows:
                    cur.executemany(
                        """
                        INSERT INTO tasks (
                            org_id, answer_id, task_type, title, missing_evidence,
                            suggested_owner_dept, priority, status
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, 'OPEN')
                        """,
                        task_rows,
                    )
                if log_reset:
                    cur.execute(
                        """
                        INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
                        VALUES (%s, 'document', %s, 'DEMO_DATA_RESET', %s, %s, %s::jsonb)
                        """,
                        (
                            org_id,
                            q_doc_id,
                            actor_name,
                            actor_role,
                            json.dumps(
                                {
                                    "documents_loaded": len(doc_rows),
                                    "passages_loaded": len(passage_rows),
                                    "questions_loaded": len(answer_rows),
                                    "pre_approved": approved_seed_count,
                                }
                            ),
                        ),
                    )

        invalidate_org_cache(org_id)
        return {
            "status": "reset",
            "org_id": org_id,
            "documents_loaded": len(doc_rows),
            "passages_loaded": len(passage_rows),
            "questions_loaded": len(answer_rows),
            "pre_approved": approved_seed_count,
        }


def ensure_demo_org_seeded_async() -> None:
    """Seed 'demo' workspace in the background if it currently has zero documents."""
    def _worker() -> None:
        try:
            with get_conn() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT COUNT(*) AS cnt FROM documents WHERE org_id = 'demo' AND doc_kind = 'knowledge_base'"
                    )
                    row = cur.fetchone()
                    if row and int(row["cnt"]) > 0:
                        return
            reset_demo_org(org_id="demo", actor_name="system", actor_role="admin", log_reset=True)
        except Exception as exc:
            print(f"[demo_seed] skipped background demo seed: {exc}")

    threading.Thread(target=_worker, name="demo-seed", daemon=True).start()

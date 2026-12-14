"""ProofGuard AI — FastAPI application (Phase 4: auditor, change impact, consistency, reuse, tasks, audit, CSV report)."""

import csv
import io
import json
import uuid
from pathlib import Path
from typing import Optional

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse

from app.auditor import audit_answer
from app.change_impact import diff_document_passages, simulate_what_if_change
from app.claim_verifier import verify_answer_claims
from app.commitment_firewall import inspect_commitments
from app.config import settings
from app.consistency import check_cross_answer_consistency
from app.db import check_db_health, get_conn, init_schema
from app.drafter import draft_answer_for_question
from app.embeddings import cosine_top_k, embed_query, embed_texts, get_cached_org_passages, invalidate_org_cache
from app.excel_handler import (
    export_filled_excel,
    parse_csv_questionnaire,
    parse_excel_questionnaire,
)
from app.llm_client import LLMClient, make_postgres_cache_hooks
from app.models import (
    AnswerEditRequest,
    AnswerReviewRequest,
    DocumentMetadataUpdate,
    HealthResponse,
    PassageMetadataUpdate,
    TaskUpdateRequest,
    WhatIfRequest,
)
from app.parsers import parse_knowledge_document
from app.risk_engine import compute_risk_assessment
from app.security import (
    RequestContext,
    get_request_context,
    read_and_validate_upload,
    require_admin,
)

app = FastAPI(
    title="ProofGuard AI",
    description=(
        "Evidence-first RFP & Security Questionnaire Autofill Agent. "
        "Note: X-Role is a demo role switch, not real authentication."
    ),
    version="0.4.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _load_active_org_passages(org_id: str) -> list[dict]:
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


def _make_llm_client() -> LLMClient:
    getter, setter = make_postgres_cache_hooks(get_conn)
    return LLMClient(cache_getter=getter, cache_setter=setter)


@app.on_event("startup")
def on_startup() -> None:
    ok, _ = check_db_health()
    if ok:
        init_schema()


@app.get("/api/health", response_model=HealthResponse)
def health() -> HealthResponse:
    ok, msg = check_db_health()
    return HealthResponse(
        status="ok" if ok else "degraded",
        database=msg,
        models=settings.model_disclosure(),
    )


@app.get("/api/dashboard")
def get_dashboard(ctx: RequestContext = Depends(get_request_context)) -> dict:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    COUNT(*) FILTER (WHERE answer_status IN ('DRAFTED', 'NEEDS_REVIEW', 'APPROVED')) AS questions_answered,
                    COUNT(*) FILTER (WHERE answer_status = 'NEEDS_REVIEW') AS needs_review,
                    COUNT(*) FILTER (WHERE answer_status = 'INSUFFICIENT_EVIDENCE') AS insufficient_evidence,
                    COUNT(*) FILTER (WHERE validity_status <> 'CURRENT') AS answers_affected_by_changes,
                    COUNT(*) FILTER (WHERE risk_level = 'LOW') AS risk_low,
                    COUNT(*) FILTER (WHERE risk_level = 'MEDIUM') AS risk_medium,
                    COUNT(*) FILTER (WHERE risk_level = 'HIGH') AS risk_high,
                    COUNT(*) FILTER (WHERE risk_level = 'CRITICAL') AS risk_critical,
                    COUNT(*) AS total_questions
                FROM answers
                WHERE org_id = %s
                """,
                (ctx.org_id,),
            )
            a_stats = cur.fetchone()

            cur.execute(
                """
                SELECT
                    COUNT(*) FILTER (WHERE status = 'UNSUPPORTED') AS unsupported_claims,
                    COUNT(*) FILTER (WHERE status = 'EXPIRED') AS expired_evidence,
                    COUNT(*) FILTER (WHERE is_commitment = TRUE) AS high_risk_commitments
                FROM claims
                WHERE org_id = %s
                """,
                (ctx.org_id,),
            )
            c_stats = cur.fetchone()

            cur.execute(
                "SELECT COUNT(*) AS pending_tasks FROM tasks WHERE org_id = %s AND status <> 'RESOLVED'",
                (ctx.org_id,),
            )
            t_stats = cur.fetchone()

            cur.execute(
                "SELECT COUNT(*) AS kb_documents FROM documents WHERE org_id = %s AND doc_kind = 'knowledge_base'",
                (ctx.org_id,),
            )
            d_stats = cur.fetchone()

    return {
        "org_id": ctx.org_id,
        "role": ctx.role,
        "metrics": {
            "total_questions": a_stats["total_questions"],
            "questions_answered": a_stats["questions_answered"],
            "needs_review": a_stats["needs_review"],
            "insufficient_evidence": a_stats["insufficient_evidence"],
            "unsupported_claims": c_stats["unsupported_claims"],
            "expired_evidence": c_stats["expired_evidence"],
            "high_risk_commitments": c_stats["high_risk_commitments"],
            "pending_tasks": t_stats["pending_tasks"],
            "answers_affected_by_changes": a_stats["answers_affected_by_changes"],
            "kb_documents": d_stats["kb_documents"],
            "risk_distribution": {
                "LOW": a_stats["risk_low"],
                "MEDIUM": a_stats["risk_medium"],
                "HIGH": a_stats["risk_high"],
                "CRITICAL": a_stats["risk_critical"],
            },
        },
        "models": settings.model_disclosure(),
    }


@app.get("/api/documents")
def list_documents(ctx: RequestContext = Depends(get_request_context)) -> list[dict]:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    d.id, d.title, d.category, d.filename, d.created_at,
                    dv.id AS version_id, dv.version_number, dv.status,
                    dv.effective_date, dv.expiry_date, dv.validity_period, dv.scope_tag,
                    (SELECT COUNT(*) FROM passages p WHERE p.document_version_id = dv.id) AS passage_count,
                    (SELECT COUNT(*) FROM passages p WHERE p.document_version_id = dv.id AND p.contains_injection_warning = TRUE) AS injection_warnings
                FROM documents d
                LEFT JOIN document_versions dv ON dv.id = d.current_version_id
                WHERE d.org_id = %s AND d.doc_kind = 'knowledge_base'
                ORDER BY d.created_at DESC
                """,
                (ctx.org_id,),
            )
            return cur.fetchall()


@app.post("/api/documents")
async def upload_knowledge_document(
    file: UploadFile = File(...),
    title: Optional[str] = Form(default=None),
    category: str = Form(default="policy"),
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    require_admin(ctx)
    safe_name, content, file_hash = await read_and_validate_upload(
        file, settings.ALLOWED_KB_EXTENSIONS
    )

    doc_id = str(uuid.uuid4())
    version_id = str(uuid.uuid4())
    dest_dir = settings.UPLOAD_DIR / ctx.org_id / "kb" / doc_id
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest_path = dest_dir / f"v1_{safe_name}"
    dest_path.write_bytes(content)

    parsed = parse_knowledge_document(dest_path)
    doc_title = (title or Path(safe_name).stem.replace("_", " ").title()).strip()
    vectors = embed_texts([f"{p.page_or_section}\n{p.text}" for p in parsed.passages])

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO documents (id, org_id, doc_kind, title, category, filename, current_version_id)
                VALUES (%s, %s, 'knowledge_base', %s, %s, %s, NULL)
                """,
                (doc_id, ctx.org_id, doc_title, category, safe_name),
            )
            cur.execute(
                """
                INSERT INTO document_versions (
                    id, org_id, document_id, version_number, file_path, file_hash,
                    status, effective_date, expiry_date, validity_period, scope_tag, change_type
                )
                VALUES (%s, %s, %s, 1, %s, %s, 'active', %s, %s, %s, %s, 'OBSERVED')
                """,
                (
                    version_id,
                    ctx.org_id,
                    doc_id,
                    str(dest_path),
                    file_hash,
                    parsed.effective_date,
                    parsed.expiry_date,
                    parsed.validity_period,
                    parsed.scope_tag,
                ),
            )
            cur.execute(
                "UPDATE documents SET current_version_id = %s WHERE id = %s AND org_id = %s",
                (version_id, doc_id, ctx.org_id),
            )
            for p, vec in zip(parsed.passages, vectors):
                cur.execute(
                    """
                    INSERT INTO passages (
                        org_id, document_version_id, passage_index, page_or_section,
                        text, text_hash, embedding, scope_tag, evidence_date, expiry_date,
                        validity_period, contains_injection_warning, is_active
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, TRUE)
                    """,
                    (
                        ctx.org_id,
                        version_id,
                        p.passage_index,
                        p.page_or_section,
                        p.text,
                        p.text_hash,
                        vec,
                        p.scope_tag,
                        p.evidence_date,
                        p.expiry_date,
                        p.validity_period,
                        p.contains_injection_warning,
                    ),
                )
            cur.execute(
                """
                INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
                VALUES (%s, 'document', %s, 'DOCUMENT_UPLOADED', %s, %s, %s::jsonb)
                """,
                (
                    ctx.org_id,
                    doc_id,
                    ctx.user_name,
                    ctx.role,
                    json.dumps(
                        {
                            "version_number": 1,
                            "filename": safe_name,
                            "passages": len(parsed.passages),
                            "injection_warnings": sum(
                                1 for p in parsed.passages if p.contains_injection_warning
                            ),
                        }
                    ),
                ),
            )

    invalidate_org_cache(ctx.org_id)
    return {
        "document_id": doc_id,
        "version_id": version_id,
        "title": doc_title,
        "passage_count": len(parsed.passages),
        "effective_date": parsed.effective_date,
        "expiry_date": parsed.expiry_date,
        "validity_period": parsed.validity_period,
        "scope_tag": parsed.scope_tag,
        "injection_warnings": sum(1 for p in parsed.passages if p.contains_injection_warning),
    }


@app.post("/api/documents/{document_id}/versions")
async def upload_new_document_version(
    document_id: str,
    file: UploadFile = File(...),
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    """Differentiator #3(a): Store new immutable version, diff passages, and flag dependent answers
    as STALE_SOURCE_CHANGED without ever overwriting historical approvals.
    """
    require_admin(ctx)
    safe_name, content, file_hash = await read_and_validate_upload(
        file, settings.ALLOWED_KB_EXTENSIONS
    )

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT d.id, d.title, d.current_version_id, dv.version_number
                FROM documents d
                JOIN document_versions dv ON dv.id = d.current_version_id
                WHERE d.id = %s AND d.org_id = %s AND d.doc_kind = 'knowledge_base'
                """,
                (document_id, ctx.org_id),
            )
            doc = cur.fetchone()
            if not doc:
                raise HTTPException(status_code=404, detail="Knowledge document not found.")

            old_ver_id = str(doc["current_version_id"])
            new_ver_num = int(doc["version_number"]) + 1
            new_ver_id = str(uuid.uuid4())

            dest_dir = settings.UPLOAD_DIR / ctx.org_id / "kb" / document_id
            dest_dir.mkdir(parents=True, exist_ok=True)
            dest_path = dest_dir / f"v{new_ver_num}_{safe_name}"
            dest_path.write_bytes(content)

            parsed = parse_knowledge_document(dest_path)
            vectors = embed_texts([f"{p.page_or_section}\n{p.text}" for p in parsed.passages])

            # Load old passages for diffing
            cur.execute(
                """
                SELECT id::text AS id, passage_index, page_or_section, text, text_hash, embedding
                FROM passages
                WHERE org_id = %s AND document_version_id = %s
                ORDER BY passage_index ASC
                """,
                (ctx.org_id, old_ver_id),
            )
            old_passages = cur.fetchall()

            new_passage_dicts = [
                {
                    "passage_index": p.passage_index,
                    "page_or_section": p.page_or_section,
                    "text": p.text,
                    "text_hash": p.text_hash,
                    "embedding": vec,
                }
                for p, vec in zip(parsed.passages, vectors)
            ]
            diff = diff_document_passages(old_passages, new_passage_dicts)

            # Supersede old version (NEVER delete old passages or approvals!)
            cur.execute(
                "UPDATE document_versions SET status = 'superseded', updated_at = NOW() WHERE id = %s AND org_id = %s",
                (old_ver_id, ctx.org_id),
            )
            cur.execute(
                "UPDATE passages SET is_active = FALSE, updated_at = NOW() WHERE document_version_id = %s AND org_id = %s",
                (old_ver_id, ctx.org_id),
            )

            # Insert new active version & passages
            cur.execute(
                """
                INSERT INTO document_versions (
                    id, org_id, document_id, version_number, file_path, file_hash,
                    status, effective_date, expiry_date, validity_period, scope_tag,
                    change_type, diff_summary
                )
                VALUES (%s, %s, %s, %s, %s, %s, 'active', %s, %s, %s, %s, 'OBSERVED', %s::jsonb)
                """,
                (
                    new_ver_id,
                    ctx.org_id,
                    document_id,
                    new_ver_num,
                    str(dest_path),
                    file_hash,
                    parsed.effective_date,
                    parsed.expiry_date,
                    parsed.validity_period,
                    parsed.scope_tag,
                    json.dumps(diff),
                ),
            )
            cur.execute(
                "UPDATE documents SET current_version_id = %s, updated_at = NOW() WHERE id = %s AND org_id = %s",
                (new_ver_id, document_id, ctx.org_id),
            )
            for p, vec in zip(parsed.passages, vectors):
                cur.execute(
                    """
                    INSERT INTO passages (
                        org_id, document_version_id, passage_index, page_or_section,
                        text, text_hash, embedding, scope_tag, evidence_date, expiry_date,
                        validity_period, contains_injection_warning, is_active
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, TRUE)
                    """,
                    (
                        ctx.org_id,
                        new_ver_id,
                        p.passage_index,
                        p.page_or_section,
                        p.text,
                        p.text_hash,
                        vec,
                        p.scope_tag,
                        p.evidence_date,
                        p.expiry_date,
                        p.validity_period,
                        p.contains_injection_warning,
                    ),
                )

            # Flag all answers whose claims depended on modified or removed passages
            affected_answers = []
            if diff["affected_old_passage_ids"]:
                cur.execute(
                    """
                    SELECT DISTINCT a.id::text AS id, a.question_index, a.question_text, a.answer_status
                    FROM claim_evidence ce
                    JOIN claims c ON c.id = ce.claim_id
                    JOIN answers a ON a.id = c.answer_id
                    WHERE ce.org_id = %s AND ce.passage_id::text = ANY(%s)
                    """,
                    (ctx.org_id, diff["affected_old_passage_ids"]),
                )
                affected_answers = cur.fetchall()

                for ans in affected_answers:
                    # Preserve historical approval state; update current validity_status separately!
                    cur.execute(
                        """
                        UPDATE answers
                        SET validity_status = 'STALE_SOURCE_CHANGED', updated_at = NOW()
                        WHERE id = %s AND org_id = %s
                        """,
                        (ans["id"], ctx.org_id),
                    )
                    cur.execute(
                        """
                        INSERT INTO tasks (
                            org_id, answer_id, task_type, title, missing_evidence,
                            suggested_owner_dept, priority, status
                        )
                        VALUES (%s, %s, 'STALE_REVALIDATION', %s, %s, 'Security & Compliance', 'HIGH', 'OPEN')
                        """,
                        (
                            ctx.org_id,
                            ans["id"],
                            f"Revalidate Q{ans['question_index']}: source '{doc['title']}' updated to v{new_ver_num}",
                            f"Supporting passage(s) in '{doc['title']}' changed in v{new_ver_num}. Revalidate answer before reuse or export.",
                        ),
                    )
                    cur.execute(
                        """
                        INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
                        VALUES (%s, 'answer', %s, 'SOURCE_CHANGED_INVALIDATED', %s, %s, %s::jsonb)
                        """,
                        (
                            ctx.org_id,
                            ans["id"],
                            ctx.user_name,
                            ctx.role,
                            json.dumps(
                                {
                                    "document_id": document_id,
                                    "new_version_id": new_ver_id,
                                    "version_number": new_ver_num,
                                    "previous_answer_status": ans["answer_status"],
                                }
                            ),
                        ),
                    )

            cur.execute(
                """
                INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
                VALUES (%s, 'document', %s, 'DOCUMENT_VERSION_UPLOADED', %s, %s, %s::jsonb)
                """,
                (
                    ctx.org_id,
                    document_id,
                    ctx.user_name,
                    ctx.role,
                    json.dumps(
                        {
                            "version_number": new_ver_num,
                            "diff_counts": {
                                "unchanged": diff["unchanged_count"],
                                "modified": diff["modified_count"],
                                "removed": diff["removed_count"],
                                "added": diff["added_count"],
                            },
                            "affected_answers_count": len(affected_answers),
                        }
                    ),
                ),
            )

    invalidate_org_cache(ctx.org_id)
    return {
        "document_id": document_id,
        "new_version_id": new_ver_id,
        "version_number": new_ver_num,
        "change_type": "OBSERVED",
        "diff": diff,
        "affected_answers": affected_answers,
    }


@app.get("/api/documents/{document_id}/versions")
def list_document_versions(
    document_id: str,
    ctx: RequestContext = Depends(get_request_context),
) -> list[dict]:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, version_number, status, effective_date, expiry_date,
                       validity_period, scope_tag, change_type, diff_summary, created_at
                FROM document_versions
                WHERE org_id = %s AND document_id = %s
                ORDER BY version_number DESC
                """,
                (ctx.org_id, document_id),
            )
            return cur.fetchall()


@app.patch("/api/documents/{document_id}/metadata")
def update_document_metadata(
    document_id: str,
    body: DocumentMetadataUpdate,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    require_admin(ctx)
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT current_version_id FROM documents WHERE id = %s AND org_id = %s",
                (document_id, ctx.org_id),
            )
            doc = cur.fetchone()
            if not doc or not doc["current_version_id"]:
                raise HTTPException(status_code=404, detail="Document not found.")
            ver_id = doc["current_version_id"]

            if body.category is not None:
                cur.execute(
                    "UPDATE documents SET category = %s, updated_at = NOW() WHERE id = %s AND org_id = %s",
                    (body.category, document_id, ctx.org_id),
                )

            cur.execute(
                """
                UPDATE document_versions
                SET effective_date = COALESCE(%s, effective_date),
                    expiry_date = COALESCE(%s, expiry_date),
                    validity_period = COALESCE(%s, validity_period),
                    scope_tag = COALESCE(%s, scope_tag),
                    updated_at = NOW()
                WHERE id = %s AND org_id = %s
                """,
                (
                    body.effective_date,
                    body.expiry_date,
                    body.validity_period,
                    body.scope_tag,
                    ver_id,
                    ctx.org_id,
                ),
            )
            cur.execute(
                """
                UPDATE passages
                SET evidence_date = COALESCE(%s, evidence_date),
                    expiry_date = COALESCE(%s, expiry_date),
                    validity_period = COALESCE(%s, validity_period),
                    scope_tag = COALESCE(%s, scope_tag),
                    updated_at = NOW()
                WHERE document_version_id = %s AND org_id = %s
                """,
                (
                    body.effective_date,
                    body.expiry_date,
                    body.validity_period,
                    body.scope_tag,
                    ver_id,
                    ctx.org_id,
                ),
            )

            # If expiry_date was updated into the past, flag dependent answers as STALE_SOURCE_EXPIRED
            if body.expiry_date is not None:
                from datetime import date as _date

                if body.expiry_date < _date.today():
                    cur.execute(
                        """
                        UPDATE answers a
                        SET validity_status = 'STALE_SOURCE_EXPIRED', updated_at = NOW()
                        FROM claims c
                        JOIN claim_evidence ce ON ce.claim_id = c.id
                        WHERE c.answer_id = a.id
                          AND ce.document_version_id = %s
                          AND a.org_id = %s
                        """,
                        (ver_id, ctx.org_id),
                    )

            cur.execute(
                """
                INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
                VALUES (%s, 'document', %s, 'METADATA_UPDATED', %s, %s, %s::jsonb)
                """,
                (ctx.org_id, document_id, ctx.user_name, ctx.role, body.model_dump_json()),
            )
    invalidate_org_cache(ctx.org_id)
    return {"status": "updated", "document_id": document_id, "version_id": str(ver_id)}


@app.patch("/api/passages/{passage_id}/metadata")
def update_passage_metadata(
    passage_id: str,
    body: PassageMetadataUpdate,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    require_admin(ctx)
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE passages
                SET evidence_date = COALESCE(%s, evidence_date),
                    expiry_date = COALESCE(%s, expiry_date),
                    validity_period = COALESCE(%s, validity_period),
                    scope_tag = COALESCE(%s, scope_tag),
                    updated_at = NOW()
                WHERE id = %s AND org_id = %s
                RETURNING id
                """,
                (
                    body.evidence_date,
                    body.expiry_date,
                    body.validity_period,
                    body.scope_tag,
                    passage_id,
                    ctx.org_id,
                ),
            )
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail="Passage not found.")
    invalidate_org_cache(ctx.org_id)
    return {"status": "updated", "passage_id": passage_id}


@app.post("/api/impact/simulate")
def simulate_impact(
    body: WhatIfRequest,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    """Differentiator #3(b): What-if change simulator (SIMULATED — never modifies answers or approvals)."""
    active_passages = get_cached_org_passages(ctx.org_id, _load_active_org_passages)
    with get_conn() as conn:
        with conn.cursor() as cur:
            sql = """
                SELECT id::text AS id, question_index, question_text, draft_text, edited_text, answer_status
                FROM answers
                WHERE org_id = %s
            """
            params = [ctx.org_id]
            if body.questionnaire_doc_id:
                sql += " AND questionnaire_doc_id = %s"
                params.append(body.questionnaire_doc_id)
            sql += " ORDER BY question_index ASC"
            cur.execute(sql, params)
            answers = cur.fetchall()

            for ans in answers:
                cur.execute(
                    """
                    SELECT
                        c.id::text AS id, c.claim_text,
                        ce.passage_id::text AS passage_id,
                        d.title AS doc_title, p.page_or_section
                    FROM claims c
                    LEFT JOIN claim_evidence ce ON ce.claim_id = c.id
                    LEFT JOIN passages p ON p.id = ce.passage_id
                    LEFT JOIN document_versions dv ON dv.id = ce.document_version_id
                    LEFT JOIN documents d ON d.id = dv.document_id
                    WHERE c.answer_id = %s AND c.org_id = %s
                    """,
                    (ans["id"], ctx.org_id),
                )
                ans["claims"] = cur.fetchall()

            result = simulate_what_if_change(body.hypothetical_change, active_passages, answers)

            cur.execute(
                """
                INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
                VALUES (%s, 'simulation', %s, 'WHAT_IF_SIMULATED', %s, %s, %s::jsonb)
                """,
                (
                    ctx.org_id,
                    str(uuid.uuid4()),
                    ctx.user_name,
                    ctx.role,
                    json.dumps(
                        {
                            "change_type": "SIMULATED",
                            "hypothetical_change": body.hypothetical_change,
                            "affected_answers_count": result["affected_answers_count"],
                            "unaffected_answers_count": result["unaffected_answers_count"],
                        }
                    ),
                ),
            )
    return result


@app.get("/api/questionnaires")
def list_questionnaires(ctx: RequestContext = Depends(get_request_context)) -> list[dict]:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    d.id, d.title, d.filename, d.created_at,
                    COUNT(a.id) AS total_questions,
                    COUNT(a.id) FILTER (WHERE a.answer_status = 'APPROVED') AS approved_count,
                    COUNT(a.id) FILTER (WHERE a.answer_status = 'NEEDS_REVIEW') AS needs_review_count,
                    COUNT(a.id) FILTER (WHERE a.answer_status = 'INSUFFICIENT_EVIDENCE') AS insufficient_count,
                    COUNT(a.id) FILTER (WHERE a.answer_status = 'DRAFTED') AS drafted_count
                FROM documents d
                LEFT JOIN answers a ON a.questionnaire_doc_id = d.id AND a.org_id = d.org_id
                WHERE d.org_id = %s AND d.doc_kind = 'questionnaire'
                GROUP BY d.id
                ORDER BY d.created_at DESC
                """,
                (ctx.org_id,),
            )
            return cur.fetchall()


@app.post("/api/questionnaires")
async def upload_questionnaire(
    file: UploadFile = File(...),
    title: Optional[str] = Form(default=None),
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    require_admin(ctx)
    safe_name, content, file_hash = await read_and_validate_upload(
        file, settings.ALLOWED_QUESTIONNAIRE_EXTENSIONS
    )

    doc_id = str(uuid.uuid4())
    version_id = str(uuid.uuid4())
    dest_dir = settings.UPLOAD_DIR / ctx.org_id / "questionnaires" / doc_id
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest_path = dest_dir / safe_name
    dest_path.write_bytes(content)

    ext = dest_path.suffix.lower()
    rows = (
        parse_excel_questionnaire(dest_path)
        if ext == ".xlsx"
        else parse_csv_questionnaire(dest_path)
    )
    if not rows:
        raise HTTPException(status_code=400, detail="No questions detected in uploaded questionnaire.")

    doc_title = (title or Path(safe_name).stem.replace("_", " ").title()).strip()

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO documents (id, org_id, doc_kind, title, category, filename, current_version_id)
                VALUES (%s, %s, 'questionnaire', %s, 'questionnaire', %s, NULL)
                """,
                (doc_id, ctx.org_id, doc_title, safe_name),
            )
            cur.execute(
                """
                INSERT INTO document_versions (
                    id, org_id, document_id, version_number, file_path, file_hash, file_bytes, status, change_type
                )
                VALUES (%s, %s, %s, 1, %s, %s, %s, 'active', 'OBSERVED')
                """,
                (version_id, ctx.org_id, doc_id, str(dest_path), file_hash, content),
            )
            cur.execute(
                "UPDATE documents SET current_version_id = %s WHERE id = %s AND org_id = %s",
                (version_id, doc_id, ctx.org_id),
            )
            for q in rows:
                cur.execute(
                    """
                    INSERT INTO answers (
                        org_id, questionnaire_doc_id, question_index, sheet_name, row_index,
                        question_col, answer_col, status_col, citation_col, question_text
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        ctx.org_id,
                        doc_id,
                        q.question_index,
                        q.sheet_name,
                        q.row_index,
                        q.question_col,
                        q.answer_col,
                        q.status_col,
                        q.citation_col,
                        q.question_text,
                    ),
                )

    return {
        "questionnaire_doc_id": doc_id,
        "title": doc_title,
        "filename": safe_name,
        "questions_parsed": len(rows),
    }


def _run_verification_and_persist(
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
    ctx: RequestContext,
    detail_mode: str,
    model_info: dict,
    gap_task: Optional[dict] = None,
    is_human_edit: bool = False,
    reused_from_answer_id: Optional[str] = None,
) -> dict:
    """Run Claim Verification -> Commitment Firewall -> Second-Pass Auditor -> Rule-Based Risk."""
    claims = (
        verify_answer_claims(text_to_verify, active_passages, llm_client=llm, org_id=org_id)
        if text_to_verify
        else []
    )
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
    )
    risk = compute_risk_assessment(
        answer_status=base_status,
        top_similarity=top_similarity,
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
            ctx.user_name,
            ctx.role,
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
                }
            ),
        ),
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
    }


@app.post("/api/questionnaires/{doc_id}/run")
def run_questionnaire_pipeline(
    doc_id: str,
    detail_mode: str = Query(default="concise", pattern="^(concise|detailed)$"),
    limit: Optional[int] = Query(default=None, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    require_admin(ctx)
    active_passages = get_cached_org_passages(ctx.org_id, _load_active_org_passages)
    if not active_passages:
        raise HTTPException(
            status_code=400,
            detail="No active knowledge-base passages found. Upload KB documents first.",
        )

    llm = _make_llm_client()
    drafted = 0
    insufficient = 0
    flagged_high_risk = 0

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT COUNT(*) AS total FROM answers WHERE org_id = %s AND questionnaire_doc_id = %s",
                (ctx.org_id, doc_id),
            )
            total_questions = cur.fetchone()["total"]
            if total_questions == 0:
                raise HTTPException(status_code=404, detail="Questionnaire has no questions.")

            sql = """
                SELECT id::text AS id, question_index, question_text
                FROM answers
                WHERE org_id = %s AND questionnaire_doc_id = %s
                ORDER BY question_index ASC
            """
            params: list = [ctx.org_id, doc_id]
            if limit is not None:
                sql += " LIMIT %s OFFSET %s"
                params.extend([limit, offset])
            elif offset > 0:
                sql += " OFFSET %s"
                params.append(offset)
            cur.execute(sql, params)
            rows = cur.fetchall()

            for row in rows:
                draft_res = draft_answer_for_question(
                    question_text=row["question_text"],
                    active_passages=active_passages,
                    llm_client=llm,
                    org_id=ctx.org_id,
                    detail_mode=detail_mode,
                )
                ver_res = _run_verification_and_persist(
                    cur=cur,
                    org_id=ctx.org_id,
                    answer_id=row["id"],
                    question_text=row["question_text"],
                    text_to_verify=draft_res["draft_text"],
                    base_status=draft_res["answer_status"],
                    top_similarity=draft_res["top_similarity"],
                    retrieved_passages=draft_res["retrieved_passages"],
                    active_passages=active_passages,
                    llm=llm,
                    ctx=ctx,
                    detail_mode=detail_mode,
                    model_info=draft_res["model_info"],
                    gap_task=draft_res.get("gap_task"),
                )
                if draft_res["answer_status"] == "INSUFFICIENT_EVIDENCE":
                    insufficient += 1
                else:
                    drafted += 1
                if ver_res["risk"]["risk_level"] in ("HIGH", "CRITICAL"):
                    flagged_high_risk += 1

            # Minor feature: cross-answer consistency check across all answers in this questionnaire
            cur.execute(
                """
                SELECT id::text AS id, question_index, draft_text, edited_text
                FROM answers
                WHERE org_id = %s AND questionnaire_doc_id = %s
                ORDER BY question_index ASC
                """,
                (ctx.org_id, doc_id),
            )
            all_answers_for_consistency = cur.fetchall()
            conflicts = check_cross_answer_consistency(all_answers_for_consistency)
            for aid, cflags in conflicts.items():
                cur.execute(
                    "UPDATE answers SET consistency_flags = %s::jsonb WHERE id = %s AND org_id = %s",
                    (json.dumps(cflags), aid, ctx.org_id),
                )

    return {
        "questionnaire_doc_id": doc_id,
        "total_questions": total_questions,
        "processed": drafted + insufficient,
        "drafted": drafted,
        "insufficient_evidence": insufficient,
        "high_or_critical_risk": flagged_high_risk,
        "consistency_conflicts": len(conflicts),
        "llm_api_calls": llm.api_call_count,
        "llm_cache_hits": llm.cache_hit_count,
    }


@app.post("/api/answers/{answer_id}/reprocess")
def reprocess_single_answer(
    answer_id: str,
    detail_mode: str = Query(default="concise", pattern="^(concise|detailed)$"),
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    require_admin(ctx)
    active_passages = get_cached_org_passages(ctx.org_id, _load_active_org_passages)
    llm = _make_llm_client()

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id::text AS id, question_text FROM answers WHERE id = %s AND org_id = %s",
                (answer_id, ctx.org_id),
            )
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Answer not found.")

            draft_res = draft_answer_for_question(
                question_text=row["question_text"],
                active_passages=active_passages,
                llm_client=llm,
                org_id=ctx.org_id,
                detail_mode=detail_mode,
            )
            ver_res = _run_verification_and_persist(
                cur=cur,
                org_id=ctx.org_id,
                answer_id=row["id"],
                question_text=row["question_text"],
                text_to_verify=draft_res["draft_text"],
                base_status=draft_res["answer_status"],
                top_similarity=draft_res["top_similarity"],
                retrieved_passages=draft_res["retrieved_passages"],
                active_passages=active_passages,
                llm=llm,
                ctx=ctx,
                detail_mode=detail_mode,
                model_info=draft_res["model_info"],
                gap_task=draft_res.get("gap_task"),
            )

    return {
        "answer_id": answer_id,
        "answer_status": ver_res["status"],
        "risk": ver_res["risk"],
        "claims": ver_res["claims"],
        "commitments": ver_res["commitments"],
        "auditor": ver_res["auditor"],
    }


@app.post("/api/answers/{answer_id}/reuse")
def reuse_approved_answer(
    answer_id: str,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    """Bonus: Reuse a prior approved answer across questionnaires, ALWAYS revalidating first."""
    require_admin(ctx)
    active_passages = get_cached_org_passages(ctx.org_id, _load_active_org_passages)
    llm = _make_llm_client()

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id::text AS id, question_text, detail_mode FROM answers WHERE id = %s AND org_id = %s",
                (answer_id, ctx.org_id),
            )
            target = cur.fetchone()
            if not target:
                raise HTTPException(status_code=404, detail="Target answer not found.")

            cur.execute(
                """
                SELECT id::text AS id, question_text, COALESCE(edited_text, draft_text) AS approved_text
                FROM answers
                WHERE org_id = %s AND answer_status = 'APPROVED' AND id <> %s
                """,
                (ctx.org_id, answer_id),
            )
            candidates = cur.fetchall()
            if not candidates:
                raise HTTPException(status_code=404, detail="No prior approved answers found to reuse.")

            vecs = embed_texts([c["question_text"] for c in candidates])
            for c, v in zip(candidates, vecs):
                c["embedding"] = v
            matches = cosine_top_k(embed_query(target["question_text"]), candidates, top_k=1, min_score=0.55)
            if not matches:
                raise HTTPException(status_code=404, detail="No sufficiently similar prior approved answer found.")

            best = matches[0]
            retrieved = cosine_top_k(embed_query(target["question_text"]), active_passages, top_k=4, min_score=0.0)
            ver_res = _run_verification_and_persist(
                cur=cur,
                org_id=ctx.org_id,
                answer_id=answer_id,
                question_text=target["question_text"],
                text_to_verify=best["approved_text"],
                base_status="DRAFTED",
                top_similarity=best["similarity_score"],
                retrieved_passages=retrieved,
                active_passages=active_passages,
                llm=llm,
                ctx=ctx,
                detail_mode=target["detail_mode"],
                model_info={"reused_from": best["id"], "revalidated": True},
                reused_from_answer_id=best["id"],
            )

    return {
        "answer_id": answer_id,
        "reused_from_answer_id": best["id"],
        "question_similarity": best["similarity_score"],
        "revalidated_status": ver_res["status"],
        "risk": ver_res["risk"],
    }


@app.patch("/api/answers/{answer_id}")
def edit_answer(
    answer_id: str,
    body: AnswerEditRequest,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    active_passages = get_cached_org_passages(ctx.org_id, _load_active_org_passages)
    llm = _make_llm_client()

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id::text AS id, question_text, detail_mode, sub_scores, model_info FROM answers WHERE id = %s AND org_id = %s",
                (answer_id, ctx.org_id),
            )
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Answer not found.")

            top_sim = float((row["sub_scores"] or {}).get("retrieval_relevance", 0.5))
            retrieved = cosine_top_k(embed_query(row["question_text"]), active_passages, top_k=4, min_score=0.0)
            ver_res = _run_verification_and_persist(
                cur=cur,
                org_id=ctx.org_id,
                answer_id=answer_id,
                question_text=row["question_text"],
                text_to_verify=body.edited_text,
                base_status="DRAFTED",
                top_similarity=top_sim,
                retrieved_passages=retrieved,
                active_passages=active_passages,
                llm=llm,
                ctx=ctx,
                detail_mode=body.detail_mode or row["detail_mode"],
                model_info=row["model_info"] or {},
                is_human_edit=True,
            )

    return {
        "answer_id": answer_id,
        "answer_status": ver_res["status"],
        "risk": ver_res["risk"],
        "claims": ver_res["claims"],
        "commitments": ver_res["commitments"],
        "auditor": ver_res["auditor"],
    }


@app.post("/api/answers/{answer_id}/review")
def review_answer(
    answer_id: str,
    body: AnswerReviewRequest,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM answers WHERE id = %s AND org_id = %s",
                (answer_id, ctx.org_id),
            )
            ans = cur.fetchone()
            if not ans:
                raise HTTPException(status_code=404, detail="Answer not found.")

            approved_text = (ans["edited_text"] or ans["draft_text"] or "").strip()
            flags = ans["commitment_flags"] or []
            has_critical_commitment = any(f.get("risk_class") == "CRITICAL" for f in flags)
            is_blocked = ans["risk_level"] in ("HIGH", "CRITICAL") or ans["answer_status"] == "INSUFFICIENT_EVIDENCE"

            was_override = False
            if body.decision == "APPROVED":
                if not approved_text:
                    raise HTTPException(
                        status_code=400,
                        detail="Cannot approve an empty or INSUFFICIENT_EVIDENCE answer without verified text.",
                    )
                if has_critical_commitment:
                    raise HTTPException(
                        status_code=403,
                        detail=(
                            "Approval blocked: CRITICAL commitment flag cannot be overridden. "
                            "Edit the answer to remove the unverified or expanded commitment first."
                        ),
                    )
                if is_blocked:
                    if not body.override_blocked:
                        raise HTTPException(
                            status_code=403,
                            detail="Answer is blocked due to HIGH risk. Resolve issues or request an Admin override with rationale.",
                        )
                    if ctx.role != "admin":
                        raise HTTPException(
                            status_code=403,
                            detail="Only an Admin can override a HIGH-risk block.",
                        )
                    if not (body.override_reason and body.override_reason.strip()):
                        raise HTTPException(
                            status_code=400,
                            detail="An explicit override_reason is required to log an Admin override.",
                        )
                    was_override = True

            cur.execute(
                """
                SELECT
                    c.id::text AS claim_id,
                    c.claim_text,
                    c.status AS claim_status,
                    ce.passage_id::text AS passage_id,
                    ce.document_version_id::text AS document_version_id,
                    ce.evidence_valid_at_check AS evidence_valid_at_approval
                FROM claims c
                LEFT JOIN claim_evidence ce ON ce.claim_id = c.id
                WHERE c.answer_id = %s AND c.org_id = %s
                """,
                (answer_id, ctx.org_id),
            )
            snapshot = cur.fetchall()

            cur.execute(
                """
                INSERT INTO approvals (
                    org_id, answer_id, decision, approved_text, approver_name,
                    approver_role, was_override, override_reason, evidence_snapshot,
                    risk_at_approval, notes
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s)
                RETURNING id::text AS id, created_at
                """,
                (
                    ctx.org_id,
                    answer_id,
                    body.decision,
                    approved_text,
                    ctx.user_name,
                    ctx.role,
                    was_override,
                    body.override_reason,
                    json.dumps(snapshot, default=str),
                    ans["risk_level"],
                    body.notes,
                ),
            )
            approval_row = cur.fetchone()

            cur.execute(
                "UPDATE answers SET answer_status = %s, updated_at = NOW() WHERE id = %s AND org_id = %s",
                (body.decision, answer_id, ctx.org_id),
            )
            cur.execute(
                """
                INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
                VALUES (%s, 'answer', %s, %s, %s, %s, %s::jsonb)
                """,
                (
                    ctx.org_id,
                    answer_id,
                    "APPROVED_WITH_OVERRIDE" if was_override else body.decision,
                    ctx.user_name,
                    ctx.role,
                    json.dumps(
                        {
                            "approval_id": approval_row["id"],
                            "was_override": was_override,
                            "override_reason": body.override_reason,
                            "risk_at_approval": ans["risk_level"],
                            "notes": body.notes,
                        }
                    ),
                ),
            )

    return {
        "approval_id": approval_row["id"],
        "decision": body.decision,
        "was_override": was_override,
        "approver": ctx.user_name,
    }


@app.get("/api/questionnaires/{doc_id}/answers")
def list_questionnaire_answers(
    doc_id: str,
    status_filter: Optional[str] = None,
    ctx: RequestContext = Depends(get_request_context),
) -> list[dict]:
    with get_conn() as conn:
        with conn.cursor() as cur:
            query = """
                SELECT
                    a.id, a.question_index, a.sheet_name, a.row_index, a.question_text,
                    a.detail_mode, a.draft_text, a.edited_text, a.answer_status, a.validity_status,
                    a.risk_level, a.sub_scores, a.risk_explanation, a.auditor_verdict,
                    a.auditor_findings, a.commitment_flags, a.consistency_flags, a.model_info, a.updated_at
                FROM answers a
                WHERE a.org_id = %s AND a.questionnaire_doc_id = %s
            """
            params = [ctx.org_id, doc_id]
            if status_filter == "approved":
                query += " AND a.answer_status = 'APPROVED'"
            elif status_filter == "needs_review":
                query += " AND a.answer_status IN ('NEEDS_REVIEW', 'INSUFFICIENT_EVIDENCE')"
            elif status_filter == "insufficient":
                query += " AND a.answer_status = 'INSUFFICIENT_EVIDENCE'"
            elif status_filter == "high_risk":
                query += " AND a.risk_level IN ('HIGH', 'CRITICAL')"
            elif status_filter == "stale":
                query += " AND a.validity_status <> 'CURRENT'"
            elif status_filter in ("verified", "unsupported", "contradicted", "expired"):
                query += """
                    AND EXISTS (
                        SELECT 1 FROM claims c
                        WHERE c.answer_id = a.id AND c.status = %s
                    )
                """
                params.append(status_filter.upper())
            query += " ORDER BY a.question_index ASC"
            cur.execute(query, params)
            return cur.fetchall()


@app.get("/api/answers/{answer_id}")
def get_answer_detail(
    answer_id: str,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM answers WHERE id = %s AND org_id = %s",
                (answer_id, ctx.org_id),
            )
            ans = cur.fetchone()
            if not ans:
                raise HTTPException(status_code=404, detail="Answer not found.")

            cur.execute(
                """
                SELECT
                    c.id, c.claim_index, c.claim_text, c.status, c.applicable_scope,
                    c.rationale, c.is_commitment, c.commitment_details,
                    ce.relation_type, ce.similarity_score, ce.evidence_date,
                    ce.expiry_date, ce.validity_period, ce.evidence_valid_at_check,
                    p.id AS passage_id, p.page_or_section, p.text AS passage_text,
                    d.title AS doc_title
                FROM claims c
                LEFT JOIN claim_evidence ce ON ce.claim_id = c.id
                LEFT JOIN passages p ON p.id = ce.passage_id
                LEFT JOIN document_versions dv ON dv.id = ce.document_version_id
                LEFT JOIN documents d ON d.id = dv.document_id
                WHERE c.answer_id = %s AND c.org_id = %s
                ORDER BY c.claim_index ASC
                """,
                (answer_id, ctx.org_id),
            )
            claims = cur.fetchall()

            cur.execute(
                """
                SELECT id, decision, approved_text, approver_name, approver_role,
                       was_override, override_reason, risk_at_approval, notes, created_at
                FROM approvals
                WHERE org_id = %s AND answer_id = %s
                ORDER BY created_at DESC
                """,
                (ctx.org_id, answer_id),
            )
            approvals = cur.fetchall()

            cur.execute(
                """
                SELECT action, actor, actor_role, payload, created_at
                FROM audit_log
                WHERE org_id = %s AND entity_type = 'answer' AND entity_id = %s
                ORDER BY created_at DESC
                """,
                (ctx.org_id, answer_id),
            )
            history = cur.fetchall()

    return {
        "answer": ans,
        "claims": claims,
        "approvals": approvals,
        "audit_history": history,
    }


@app.get("/api/claims")
def list_claims(
    status: Optional[str] = None,
    ctx: RequestContext = Depends(get_request_context),
) -> list[dict]:
    with get_conn() as conn:
        with conn.cursor() as cur:
            sql = """
                SELECT
                    c.id, c.answer_id, c.claim_text, c.status, c.applicable_scope,
                    c.rationale, c.is_commitment,
                    a.question_index, a.question_text,
                    d.title AS doc_title, p.page_or_section,
                    ce.evidence_date, ce.expiry_date, ce.validity_period, ce.relation_type
                FROM claims c
                JOIN answers a ON a.id = c.answer_id
                LEFT JOIN claim_evidence ce ON ce.claim_id = c.id
                LEFT JOIN passages p ON p.id = ce.passage_id
                LEFT JOIN document_versions dv ON dv.id = ce.document_version_id
                LEFT JOIN documents d ON d.id = dv.document_id
                WHERE c.org_id = %s
            """
            params = [ctx.org_id]
            if status:
                sql += " AND c.status = %s"
                params.append(status.upper())
            sql += " ORDER BY a.question_index ASC, c.claim_index ASC"
            cur.execute(sql, params)
            return cur.fetchall()


@app.get("/api/claims/{claim_id}")
def get_claim_detail(
    claim_id: str,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    c.*, ce.passage_id, ce.document_version_id, ce.relation_type,
                    ce.similarity_score, ce.evidence_date, ce.expiry_date,
                    ce.validity_period, ce.evidence_valid_at_check,
                    p.page_or_section, p.text AS passage_text, p.scope_tag AS passage_scope,
                    d.title AS doc_title
                FROM claims c
                LEFT JOIN claim_evidence ce ON ce.claim_id = c.id
                LEFT JOIN passages p ON p.id = ce.passage_id
                LEFT JOIN document_versions dv ON dv.id = ce.document_version_id
                LEFT JOIN documents d ON d.id = dv.document_id
                WHERE c.id = %s AND c.org_id = %s
                """,
                (claim_id, ctx.org_id),
            )
            claim = cur.fetchone()
            if not claim:
                raise HTTPException(status_code=404, detail="Claim not found.")

            related = []
            if claim.get("passage_id"):
                cur.execute(
                    """
                    SELECT DISTINCT a.id, a.question_index, a.question_text, a.answer_status, a.validity_status
                    FROM claim_evidence ce
                    JOIN claims c2 ON c2.id = ce.claim_id
                    JOIN answers a ON a.id = c2.answer_id
                    WHERE ce.passage_id = %s AND ce.org_id = %s
                    ORDER BY a.question_index ASC
                    """,
                    (claim["passage_id"], ctx.org_id),
                )
                related = cur.fetchall()

    return {"claim": claim, "related_answers": related}


@app.get("/api/commitments")
def list_commitments(ctx: RequestContext = Depends(get_request_context)) -> list[dict]:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, question_index, question_text, answer_status, risk_level, commitment_flags
                FROM answers
                WHERE org_id = %s AND jsonb_array_length(commitment_flags) > 0
                ORDER BY question_index ASC
                """,
                (ctx.org_id,),
            )
            rows = cur.fetchall()

    grouped: list[dict] = []
    for r in rows:
        for flag in r["commitment_flags"] or []:
            grouped.append(
                {
                    "answer_id": str(r["id"]),
                    "question_index": r["question_index"],
                    "question_text": r["question_text"],
                    "answer_status": r["answer_status"],
                    **flag,
                }
            )
    return grouped


@app.get("/api/tasks")
def list_tasks(
    task_type: Optional[str] = None,
    status: Optional[str] = None,
    ctx: RequestContext = Depends(get_request_context),
) -> list[dict]:
    with get_conn() as conn:
        with conn.cursor() as cur:
            sql = """
                SELECT t.*, a.question_index, a.question_text
                FROM tasks t
                LEFT JOIN answers a ON a.id = t.answer_id
                WHERE t.org_id = %s
            """
            params = [ctx.org_id]
            if task_type:
                sql += " AND t.task_type = %s"
                params.append(task_type.upper())
            if status:
                sql += " AND t.status = %s"
                params.append(status.upper())
            sql += " ORDER BY t.created_at DESC"
            cur.execute(sql, params)
            return cur.fetchall()


@app.patch("/api/tasks/{task_id}")
def update_task(
    task_id: str,
    body: TaskUpdateRequest,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    require_admin(ctx)
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE tasks
                SET assigned_owner = COALESCE(%s, assigned_owner),
                    priority = COALESCE(%s, priority),
                    due_date = COALESCE(%s, due_date),
                    status = COALESCE(%s, status),
                    updated_at = NOW()
                WHERE id = %s AND org_id = %s
                RETURNING id::text AS id, status, assigned_owner
                """,
                (
                    body.assigned_owner,
                    body.priority,
                    body.due_date,
                    body.status,
                    task_id,
                    ctx.org_id,
                ),
            )
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Task not found.")
            cur.execute(
                """
                INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
                VALUES (%s, 'task', %s, 'TASK_UPDATED', %s, %s, %s::jsonb)
                """,
                (ctx.org_id, task_id, ctx.user_name, ctx.role, body.model_dump_json()),
            )
    return row


@app.get("/api/audit-log")
def list_audit_log(
    entity_type: Optional[str] = None,
    action: Optional[str] = None,
    limit: int = Query(default=100, ge=1, le=500),
    ctx: RequestContext = Depends(get_request_context),
) -> list[dict]:
    with get_conn() as conn:
        with conn.cursor() as cur:
            sql = """
                SELECT id, entity_type, entity_id, action, actor, actor_role, payload, created_at
                FROM audit_log
                WHERE org_id = %s
            """
            params = [ctx.org_id]
            if entity_type:
                sql += " AND entity_type = %s"
                params.append(entity_type)
            if action:
                sql += " AND action = %s"
                params.append(action)
            sql += " ORDER BY created_at DESC LIMIT %s"
            params.append(limit)
            cur.execute(sql, params)
            return cur.fetchall()


@app.post("/api/questionnaires/{doc_id}/export/excel")
def export_questionnaire_excel(
    doc_id: str,
    ctx: RequestContext = Depends(get_request_context),
):
    require_admin(ctx)
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT d.filename, dv.file_path, dv.file_bytes
                FROM documents d
                JOIN document_versions dv ON dv.id = d.current_version_id
                WHERE d.id = %s AND d.org_id = %s AND d.doc_kind = 'questionnaire'
                """,
                (doc_id, ctx.org_id),
            )
            doc = cur.fetchone()
            if not doc:
                raise HTTPException(status_code=404, detail="Questionnaire not found.")
            original_path = Path(doc["file_path"])
            if original_path.suffix.lower() != ".xlsx":
                raise HTTPException(status_code=400, detail="Only .xlsx questionnaires support Excel export.")
            if not original_path.exists():
                if doc.get("file_bytes"):
                    original_path.parent.mkdir(parents=True, exist_ok=True)
                    original_path.write_bytes(bytes(doc["file_bytes"]))
                else:
                    raise HTTPException(
                        status_code=404,
                        detail="Original workbook file missing from ephemeral storage; re-upload questionnaire to export.",
                    )

            cur.execute(
                """
                SELECT
                    a.sheet_name, a.row_index, a.answer_col, a.status_col, a.citation_col,
                    a.draft_text, a.edited_text, a.answer_status, a.validity_status, a.risk_level,
                    COALESCE(
                        (
                            SELECT string_agg(DISTINCT d2.title || ' (' || p2.page_or_section || ')', '; ')
                            FROM claims c2
                            JOIN claim_evidence ce2 ON ce2.claim_id = c2.id
                            JOIN passages p2 ON p2.id = ce2.passage_id
                            JOIN document_versions dv2 ON dv2.id = ce2.document_version_id
                            JOIN documents d2 ON d2.id = dv2.document_id
                            WHERE c2.answer_id = a.id
                        ),
                        ''
                    ) AS citations_summary
                FROM answers a
                WHERE a.org_id = %s AND a.questionnaire_doc_id = %s
                ORDER BY a.question_index ASC
                """,
                (ctx.org_id, doc_id),
            )
            rows = cur.fetchall()

            out_path = original_path.parent / f"filled_{original_path.name}"
            summary = export_filled_excel(original_path, out_path, rows)

            cur.execute(
                """
                INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
                VALUES (%s, 'export', %s, 'EXCEL_EXPORTED', %s, %s, %s::jsonb)
                """,
                (ctx.org_id, doc_id, ctx.user_name, ctx.role, json.dumps(summary)),
            )

    return FileResponse(
        path=str(out_path),
        filename=out_path.name,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


@app.get("/api/questionnaires/{doc_id}/export/audit-report")
def export_audit_report_csv(
    doc_id: str,
    ctx: RequestContext = Depends(get_request_context),
):
    """Export CSV-only claim-verification & approval lineage report."""
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    a.question_index, a.sheet_name, a.row_index, a.question_text,
                    a.answer_status, a.validity_status, a.risk_level, a.auditor_verdict,
                    COALESCE(a.edited_text, a.draft_text, '') AS answer_text,
                    c.claim_index, c.claim_text, c.status AS claim_status,
                    c.applicable_scope, c.rationale,
                    d.title AS source_doc, p.page_or_section,
                    ce.evidence_date, ce.expiry_date,
                    (
                        SELECT ap.approver_name || ' (' || ap.created_at::text || ')'
                        FROM approvals ap
                        WHERE ap.answer_id = a.id AND ap.decision = 'APPROVED'
                        ORDER BY ap.created_at DESC
                        LIMIT 1
                    ) AS latest_approval
                FROM answers a
                LEFT JOIN claims c ON c.answer_id = a.id
                LEFT JOIN claim_evidence ce ON ce.claim_id = c.id
                LEFT JOIN passages p ON p.id = ce.passage_id
                LEFT JOIN document_versions dv ON dv.id = ce.document_version_id
                LEFT JOIN documents d ON d.id = dv.document_id
                WHERE a.org_id = %s AND a.questionnaire_doc_id = %s
                ORDER BY a.question_index ASC, c.claim_index ASC
                """,
                (ctx.org_id, doc_id),
            )
            rows = cur.fetchall()

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "Q#",
            "Sheet",
            "Row",
            "Question",
            "Answer Status",
            "Current Validity",
            "Risk Level",
            "Auditor Verdict",
            "Answer Text",
            "Claim #",
            "Claim Text",
            "Claim Status",
            "Scope",
            "Source Doc",
            "Page/Section",
            "Evidence Date",
            "Expiry Date",
            "Latest Human Approval",
            "Rationale",
        ]
    )
    for r in rows:
        writer.writerow(
            [
                r["question_index"],
                r["sheet_name"],
                r["row_index"],
                r["question_text"],
                r["answer_status"],
                r["validity_status"],
                r["risk_level"],
                r["auditor_verdict"] or "",
                r["answer_text"],
                r["claim_index"] or "",
                r["claim_text"] or "",
                r["claim_status"] or "",
                r["applicable_scope"] or "",
                r["source_doc"] or "",
                r["page_or_section"] or "",
                r["evidence_date"] or "",
                r["expiry_date"] or "",
                r["latest_approval"] or "",
                r["rationale"] or "",
            ]
        )

    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="proofguard_audit_report_{doc_id[:8]}.csv"'},
    )

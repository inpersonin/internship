"""ProofGuard AI — FastAPI application (Real Auth, Background Jobs, Slim Paginated APIs)."""

import csv
import io
import json
from pathlib import Path
from typing import Optional
import uuid

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse

from app.auth import (
    clear_login_failures,
    create_access_token,
    get_client_ip,
    hash_password,
    invalidate_user_cache,
    is_demo_email,
    is_login_rate_limited,
    record_login_failure,
    run_dummy_scrypt,
    seed_default_users,
    verify_password,
)
from app.change_impact import simulate_what_if_change
from app.config import settings
from app.db import check_db_health, get_conn, init_schema
from app.demo_seed import ensure_demo_org_seeded_async, reset_demo_org
from app.drafter import draft_answer_for_question
from app.embeddings import (
    cosine_top_k,
    embed_query,
    embed_texts,
    get_cached_org_passages,
    get_embedding_status,
    invalidate_org_cache,
    start_embedding_warmup,
)
from app.excel_handler import (
    export_filled_excel,
    parse_csv_questionnaire,
    parse_excel_questionnaire,
)
from app.jobs import (
    enqueue_document_job,
    enqueue_questionnaire_job,
    enqueue_verify_answer_job,
    mark_orphaned_jobs_failed,
    request_job_cancel,
)
from app.models import (
    AnswerEditRequest,
    AnswerReviewRequest,
    CreateUserRequest,
    DocumentMetadataUpdate,
    HealthResponse,
    LoginRequest,
    PassageMetadataUpdate,
    SaveSimulationRequest,
    TaskCreateRequest,
    TaskUpdateRequest,
    UpdateUserRequest,
    WhatIfRequest,
)
from app.parsers import parse_knowledge_document
from app.pipeline import (
    load_active_org_passages,
    make_llm_client,
    run_verification_and_persist,
)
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
        "Authenticated with scrypt password hashes and HMAC-SHA256 Bearer tokens."
    ),
    version="1.0.0",
)

app.add_middleware(GZipMiddleware, minimum_size=500)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.ALLOWED_ORIGINS,
    allow_origin_regex=settings.ALLOWED_ORIGIN_REGEX or None,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
def on_startup() -> None:
    settings.validate_auth_secret()
    ok, _ = check_db_health()
    if ok:
        init_schema()
        mark_orphaned_jobs_failed()
        seed_default_users(get_conn)
        ensure_demo_org_seeded_async()
    start_embedding_warmup()


@app.get("/api/health", response_model=HealthResponse)
def health() -> HealthResponse:
    ok, msg = check_db_health()
    return HealthResponse(
        status="ok" if ok else "degraded",
        database=msg,
        embedding_status=get_embedding_status(),
        models=settings.model_disclosure(),
    )


# ---------------------------------------------------------------------------
# Phase 1: Authentication & User Management
# ---------------------------------------------------------------------------


@app.post("/api/auth/login")
def login(body: LoginRequest, request: Request) -> dict:
    client_ip = get_client_ip(request)
    email = body.email.strip().lower()
    requested_role = body.role.strip().lower()

    if is_login_rate_limited(client_ip, email):
        raise HTTPException(
            status_code=429,
            detail="Too many failed login attempts. Please wait a few minutes and try again.",
        )

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id::text AS id, org_id, email, name, role, password_hash, is_active
                FROM users
                WHERE LOWER(email) = %s
                """,
                (email,),
            )
            user = cur.fetchone()

    # Always execute scrypt work even if email does not exist to equalize login timing.
    if user is None:
        run_dummy_scrypt(body.password)
        pw_ok = False
    else:
        pw_ok = verify_password(body.password, user["password_hash"])

    valid = (
        user is not None
        and pw_ok
        and bool(user["is_active"])
        and user["role"] == requested_role
    )
    if not valid:
        record_login_failure(client_ip, email)
        raise HTTPException(status_code=401, detail="Invalid credentials.")

    clear_login_failures(client_ip, email)
    token, expires_in = create_access_token(
        user_id=user["id"],
        org_id=user["org_id"],
        role=user["role"],
        user_name=user["name"],
        email=user["email"],
    )
    return {
        "access_token": token,
        "token_type": "bearer",
        "expires_in": expires_in,
        "user": {
            "id": user["id"],
            "org_id": user["org_id"],
            "email": user["email"],
            "name": user["name"],
            "role": user["role"],
        },
    }


@app.get("/api/auth/me")
def get_me(ctx: RequestContext = Depends(get_request_context)) -> dict:
    return {
        "id": ctx.user_id,
        "org_id": ctx.org_id,
        "email": ctx.email,
        "name": ctx.user_name,
        "role": ctx.role,
    }


@app.post("/api/auth/logout")
def logout(ctx: RequestContext = Depends(get_request_context)) -> dict:
    # Stateless HMAC token is discarded by the client; endpoint confirms session sign-out.
    return {"status": "logged_out"}


@app.get("/api/users")
def list_users(ctx: RequestContext = Depends(get_request_context)) -> list[dict]:
    require_admin(ctx)
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id::text AS id, org_id, email, name, role, is_active, created_at, updated_at
                FROM users
                WHERE org_id = %s
                ORDER BY created_at ASC
                """,
                (ctx.org_id,),
            )
            return cur.fetchall()


@app.post("/api/users", status_code=201)
def create_user(
    body: CreateUserRequest,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    require_admin(ctx)
    email = body.email.strip().lower()
    pw_hash = hash_password(body.password)
    with get_conn() as conn:
        with conn.cursor() as cur:
            if ctx.org_id == "demo":
                cur.execute("SELECT COUNT(*) AS cnt FROM users WHERE org_id = 'demo'")
                if int(cur.fetchone()["cnt"]) >= settings.DEMO_MAX_USERS:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Demo workspace user limit reached (max {settings.DEMO_MAX_USERS}). Delete a custom user or reset demo data.",
                    )
            cur.execute("SELECT id FROM users WHERE LOWER(email) = %s", (email,))
            if cur.fetchone():
                raise HTTPException(status_code=409, detail="An account with this email already exists.")
            cur.execute(
                """
                INSERT INTO users (org_id, email, name, role, password_hash, is_active)
                VALUES (%s, %s, %s, %s, %s, TRUE)
                RETURNING id::text AS id, org_id, email, name, role, is_active, created_at
                """,
                (ctx.org_id, email, body.name.strip(), body.role, pw_hash),
            )
            row = cur.fetchone()
    return row


@app.patch("/api/users/{user_id}")
def update_user(
    user_id: str,
    body: UpdateUserRequest,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    require_admin(ctx)
    if user_id == ctx.user_id and body.is_active is False:
        raise HTTPException(status_code=400, detail="You cannot deactivate your own active admin session.")
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id::text AS id, org_id, email, role, is_active FROM users WHERE id = %s AND org_id = %s FOR UPDATE",
                (user_id, ctx.org_id),
            )
            target = cur.fetchone()
            if not target:
                raise HTTPException(status_code=404, detail="User not found.")

            next_active = target["is_active"] if body.is_active is None else body.is_active
            next_role = target["role"] if body.role is None else body.role
            if ctx.org_id == "demo" and is_demo_email(target.get("email", "")) and (not next_active or next_role != target["role"]):
                raise HTTPException(
                    status_code=400,
                    detail="Seeded demo accounts cannot be deactivated or demoted.",
                )
            if target["role"] == "admin" and target["is_active"] and (not next_active or next_role != "admin"):
                cur.execute(
                    """
                    SELECT COUNT(*) AS cnt
                    FROM users
                    WHERE org_id = %s AND role = 'admin' AND is_active = TRUE AND id <> %s
                    """,
                    (ctx.org_id, user_id),
                )
                other_admins = int(cur.fetchone()["cnt"])
                if other_admins == 0:
                    raise HTTPException(
                        status_code=400,
                        detail="Cannot deactivate or demote the last active admin.",
                    )

            cur.execute(
                """
                UPDATE users
                SET is_active = %s,
                    role = %s,
                    name = COALESCE(%s, name),
                    updated_at = NOW()
                WHERE id = %s AND org_id = %s
                RETURNING id::text AS id, org_id, email, name, role, is_active, updated_at
                """,
                (
                    next_active,
                    next_role,
                    body.name.strip() if body.name else None,
                    user_id,
                    ctx.org_id,
                ),
            )
            row = cur.fetchone()
    invalidate_user_cache(user_id)
    return row


@app.delete("/api/users/{user_id}")
def delete_user(
    user_id: str,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    require_admin(ctx)
    if user_id == ctx.user_id:
        raise HTTPException(
            status_code=400,
            detail="You cannot delete your own active admin session.",
        )
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id::text AS id, org_id, email, name, role, is_active FROM users WHERE id = %s AND org_id = %s FOR UPDATE",
                (user_id, ctx.org_id),
            )
            target = cur.fetchone()
            if not target:
                raise HTTPException(status_code=404, detail="User not found.")

            if ctx.org_id == "demo" and is_demo_email(target.get("email", "")):
                raise HTTPException(
                    status_code=400,
                    detail="Seeded demo accounts cannot be deleted.",
                )

            if target["role"] == "admin" and target["is_active"]:
                cur.execute(
                    """
                    SELECT COUNT(*) AS cnt
                    FROM users
                    WHERE org_id = %s AND role = 'admin' AND is_active = TRUE AND id <> %s
                    """,
                    (ctx.org_id, user_id),
                )
                other_admins = int(cur.fetchone()["cnt"])
                if other_admins == 0:
                    raise HTTPException(
                        status_code=400,
                        detail="Cannot delete the last active admin.",
                    )

            cur.execute(
                "DELETE FROM users WHERE id = %s AND org_id = %s",
                (user_id, ctx.org_id),
            )
            cur.execute(
                """
                INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
                VALUES (%s, 'user', %s, 'USER_DELETED', %s, %s, %s::jsonb)
                """,
                (
                    ctx.org_id,
                    user_id,
                    ctx.user_name,
                    ctx.role,
                    json.dumps({"email": target["email"], "name": target["name"], "role": target["role"]}),
                ),
            )
    invalidate_user_cache(user_id)
    return {"deleted": True, "id": user_id}


@app.post("/api/demo/reset")
def reset_demo_workspace(ctx: RequestContext = Depends(get_request_context)) -> dict:
    """Admin-only reset for the synthetic 'demo' org so judges can safely experiment."""
    require_admin(ctx)
    return reset_demo_org(
        org_id=ctx.org_id,
        actor_name=ctx.user_name,
        actor_role=ctx.role,
        log_reset=True,
    )


# ---------------------------------------------------------------------------
# Phase 3: Lightweight Summary & Merged Dashboard
# ---------------------------------------------------------------------------


def _query_summary(cur, org_id: str) -> dict:
    cur.execute(
        """
        SELECT
            (SELECT COUNT(*) FROM answers WHERE org_id = %s AND answer_status IN ('NEEDS_REVIEW', 'INSUFFICIENT_EVIDENCE')) AS needs_review,
            (SELECT COUNT(*) FROM answers WHERE org_id = %s AND validity_status <> 'CURRENT') AS stale_answers,
            (SELECT COUNT(*) FROM claims WHERE org_id = %s AND status = 'UNSUPPORTED') AS unsupported_claims,
            (SELECT COUNT(*) FROM claims WHERE org_id = %s AND status = 'EXPIRED') AS expired_evidence,
            (SELECT COUNT(*) FROM claims WHERE org_id = %s AND is_commitment = TRUE) AS commitments,
            (SELECT COUNT(*) FROM tasks WHERE org_id = %s AND status <> 'RESOLVED') AS open_tasks,
            (SELECT COUNT(*) FROM tasks WHERE org_id = %s AND status <> 'RESOLVED' AND (assigned_owner IS NULL OR assigned_owner = '')) AS unassigned_tasks,
            (SELECT COUNT(*) FROM jobs WHERE org_id = %s AND status = 'failed') AS failed_jobs
        """,
        (org_id,) * 8,
    )
    counts = cur.fetchone()
    cur.execute(
        """
        SELECT id::text AS id, kind, target_id::text AS target_id, status, total, done, failed, current_label
        FROM jobs
        WHERE org_id = %s AND status IN ('queued', 'running')
        ORDER BY created_at DESC
        LIMIT 5
        """,
        (org_id,),
    )
    active_jobs = cur.fetchall()
    return {"counts": counts, "active_jobs": active_jobs}


def _query_dashboard(cur, org_id: str, role: str) -> dict:
    cur.execute(
        """
        SELECT
            a_stats.total_questions,
            a_stats.questions_answered,
            a_stats.approved_questions,
            a_stats.needs_review,
            a_stats.insufficient_evidence,
            a_stats.answers_affected_by_changes,
            a_stats.risk_low,
            a_stats.risk_medium,
            a_stats.risk_high,
            a_stats.risk_critical,
            c_stats.unsupported_claims,
            c_stats.expired_evidence,
            c_stats.high_risk_commitments,
            t_stats.pending_tasks,
            t_stats.unassigned_tasks,
            d_stats.kb_documents,
            j_stats.running_jobs,
            j_stats.failed_jobs
        FROM (
            SELECT
                COUNT(*) FILTER (WHERE answer_status IN ('DRAFTED', 'NEEDS_REVIEW', 'APPROVED')) AS questions_answered,
                COUNT(*) FILTER (WHERE answer_status = 'APPROVED') AS approved_questions,
                COUNT(*) FILTER (WHERE answer_status = 'NEEDS_REVIEW') AS needs_review,
                COUNT(*) FILTER (WHERE answer_status = 'INSUFFICIENT_EVIDENCE') AS insufficient_evidence,
                COUNT(*) FILTER (WHERE validity_status <> 'CURRENT') AS answers_affected_by_changes,
                COUNT(*) FILTER (WHERE risk_level = 'LOW') AS risk_low,
                COUNT(*) FILTER (WHERE risk_level = 'MEDIUM') AS risk_medium,
                COUNT(*) FILTER (WHERE risk_level = 'HIGH') AS risk_high,
                COUNT(*) FILTER (WHERE risk_level = 'CRITICAL') AS risk_critical,
                COUNT(*) AS total_questions
            FROM answers WHERE org_id = %s
        ) a_stats,
        (
            SELECT
                COUNT(*) FILTER (WHERE status = 'UNSUPPORTED') AS unsupported_claims,
                COUNT(*) FILTER (WHERE status = 'EXPIRED') AS expired_evidence,
                COUNT(*) FILTER (WHERE is_commitment = TRUE) AS high_risk_commitments
            FROM claims WHERE org_id = %s
        ) c_stats,
        (
            SELECT
                COUNT(*) FILTER (WHERE status <> 'RESOLVED') AS pending_tasks,
                COUNT(*) FILTER (WHERE status <> 'RESOLVED' AND (assigned_owner IS NULL OR assigned_owner = '')) AS unassigned_tasks
            FROM tasks WHERE org_id = %s
        ) t_stats,
        (
            SELECT COUNT(*) AS kb_documents
            FROM documents WHERE org_id = %s AND doc_kind = 'knowledge_base'
        ) d_stats,
        (
            SELECT
                COUNT(*) FILTER (WHERE status IN ('queued', 'running')) AS running_jobs,
                COUNT(*) FILTER (WHERE status = 'failed') AS failed_jobs
            FROM jobs WHERE org_id = %s
        ) j_stats
        """,
        (org_id,) * 5,
    )
    stats = cur.fetchone()
    return {
        "org_id": org_id,
        "role": role,
        "metrics": {
            "total_questions": stats["total_questions"],
            "questions_answered": stats["questions_answered"],
            "approved_questions": stats["approved_questions"],
            "needs_review": stats["needs_review"],
            "insufficient_evidence": stats["insufficient_evidence"],
            "unsupported_claims": stats["unsupported_claims"],
            "expired_evidence": stats["expired_evidence"],
            "high_risk_commitments": stats["high_risk_commitments"],
            "pending_tasks": stats["pending_tasks"],
            "unassigned_tasks": stats["unassigned_tasks"],
            "answers_affected_by_changes": stats["answers_affected_by_changes"],
            "kb_documents": stats["kb_documents"],
            "running_jobs": stats["running_jobs"],
            "failed_jobs": stats["failed_jobs"],
            "risk_distribution": {
                "LOW": stats["risk_low"],
                "MEDIUM": stats["risk_medium"],
                "HIGH": stats["risk_high"],
                "CRITICAL": stats["risk_critical"],
            },
        },
        "models": settings.model_disclosure(),
    }


@app.get("/api/summary")
def get_summary(ctx: RequestContext = Depends(get_request_context)) -> dict:
    """Lightweight counts for navigation badges + active jobs in 2 SQL queries."""
    with get_conn() as conn:
        with conn.cursor() as cur:
            return _query_summary(cur, ctx.org_id)


@app.get("/api/dashboard")
def get_dashboard(ctx: RequestContext = Depends(get_request_context)) -> dict:
    with get_conn() as conn:
        with conn.cursor() as cur:
            return _query_dashboard(cur, ctx.org_id, ctx.role)


@app.get("/api/bootstrap")
def get_bootstrap(ctx: RequestContext = Depends(get_request_context)) -> dict:
    """Preload core workspace resources in a single HTTP request so page switches are instantaneous."""
    with get_conn() as conn:
        with conn.cursor() as cur:
            summary = _query_summary(cur, ctx.org_id)
            dashboard = _query_dashboard(cur, ctx.org_id, ctx.role)
            cur.execute(
                """
                SELECT
                    d.id::text AS id, d.title, d.filename, d.created_at,
                    COUNT(a.id) AS total_questions,
                    COUNT(a.id) FILTER (WHERE a.answer_status = 'APPROVED') AS approved_count,
                    COUNT(a.id) FILTER (WHERE a.answer_status = 'NEEDS_REVIEW') AS needs_review_count,
                    COUNT(a.id) FILTER (WHERE a.answer_status = 'INSUFFICIENT_EVIDENCE') AS insufficient_count,
                    COUNT(a.id) FILTER (WHERE a.answer_status = 'DRAFTED') AS drafted_count,
                    COUNT(a.id) FILTER (WHERE a.answer_status = 'REJECTED') AS rejected_count
                FROM documents d
                LEFT JOIN answers a ON a.questionnaire_doc_id = d.id AND a.org_id = d.org_id
                WHERE d.org_id = %s AND d.doc_kind = 'questionnaire'
                GROUP BY d.id
                ORDER BY d.created_at DESC
                """,
                (ctx.org_id,),
            )
            questionnaires = cur.fetchall()
            documents = None
            if ctx.role == "admin":
                cur.execute(
                    """
                    SELECT
                        d.id::text AS id, d.title, d.category, d.filename, d.status AS doc_status, d.created_at,
                        dv.id::text AS version_id, COALESCE(dv.version_number, 1) AS version_number,
                        COALESCE(dv.status, d.status) AS status,
                        dv.effective_date, dv.expiry_date, dv.validity_period, dv.scope_tag,
                        (SELECT COUNT(*) FROM passages p WHERE p.document_version_id = dv.id) AS passage_count,
                        (SELECT COUNT(*) FROM passages p WHERE p.document_version_id = dv.id AND p.contains_injection_warning = TRUE) AS injection_warnings,
                        (SELECT COUNT(*) FROM documents d2 WHERE d2.org_id = d.org_id AND d2.doc_kind = 'knowledge_base' AND d2.filename = d.filename) AS duplicate_count
                    FROM documents d
                    LEFT JOIN document_versions dv ON dv.id = d.current_version_id
                    WHERE d.org_id = %s AND d.doc_kind = 'knowledge_base'
                    ORDER BY d.created_at DESC
                    """,
                    (ctx.org_id,),
                )
                documents = cur.fetchall()

            first_answers = None
            first_q_id = questionnaires[0]["id"] if questionnaires else None
            if first_q_id:
                cur.execute(
                    """
                    SELECT
                        COUNT(*) AS filtered_total,
                        COUNT(*) AS all_total,
                        COUNT(*) FILTER (WHERE a.answer_status IN ('APPROVED', 'REJECTED')) AS reviewed_count,
                        ARRAY(
                            SELECT DISTINCT a4.sheet_name FROM answers a4
                            WHERE a4.org_id = %s AND a4.questionnaire_doc_id = %s AND a4.sheet_name IS NOT NULL
                            ORDER BY a4.sheet_name ASC
                        ) AS sheets
                    FROM answers a
                    WHERE a.org_id = %s AND a.questionnaire_doc_id = %s
                    """,
                    (ctx.org_id, first_q_id, ctx.org_id, first_q_id),
                )
                c_row = cur.fetchone()
                cur.execute(
                    """
                    SELECT
                        a.id::text AS id, a.question_index, a.sheet_name, a.row_index,
                        a.question_text, a.detail_mode, a.answer_status, a.validity_status,
                        a.risk_level, a.auditor_verdict,
                        (a.edited_text IS NOT NULL) AS has_edit,
                        jsonb_array_length(a.commitment_flags) AS commitment_count,
                        jsonb_array_length(a.consistency_flags) AS consistency_count,
                        a.updated_at
                    FROM answers a
                    WHERE a.org_id = %s AND a.questionnaire_doc_id = %s
                    ORDER BY
                        CASE a.answer_status WHEN 'APPROVED' THEN 1 WHEN 'REJECTED' THEN 1 ELSE 0 END ASC,
                        CASE a.risk_level WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END ASC,
                        a.question_index ASC
                    LIMIT 50 OFFSET 0
                    """,
                    (ctx.org_id, first_q_id),
                )
                first_items = cur.fetchall()
                first_answers = {
                    "questionnaire_id": first_q_id,
                    "items": first_items,
                    "total": c_row["filtered_total"],
                    "all_total": c_row["all_total"],
                    "reviewed_count": c_row["reviewed_count"],
                    "sheets": c_row.get("sheets") or [],
                    "limit": 50,
                    "offset": 0,
                }

    return {
        "summary": summary,
        "dashboard": dashboard,
        "questionnaires": questionnaires,
        "documents": documents,
        "first_answers": first_answers,
    }


def _load_eval_summary() -> Optional[dict]:
    """Read real evaluation benchmark summary from disk (never fabricated)."""
    eval_path = Path(__file__).resolve().parents[2] / "evaluation" / "eval_results.json"
    if not eval_path.exists():
        return None
    try:
        raw = json.loads(eval_path.read_text(encoding="utf-8"))
        return {
            "mode": raw.get("mode"),
            "embedding_backend": raw.get("embedding_backend"),
            "embedding_model": raw.get("embedding_model"),
            "total_questions": raw.get("total_questions"),
            "baseline_plain_rag": raw.get("baseline_plain_rag"),
            "proofguard_full_pipeline": raw.get("proofguard_full_pipeline"),
        }
    except Exception:
        return None


@app.get("/api/analytics/overview")
def get_analytics_overview(
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    """Strictly additive read-only analytics aggregates for the dashboard visualizations."""
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT status, COUNT(*) AS cnt
                FROM claims
                WHERE org_id = %s
                GROUP BY status
                """,
                (ctx.org_id,),
            )
            claim_statuses = {r["status"]: r["cnt"] for r in (cur.fetchall() or [])}

            cur.execute(
                """
                SELECT answer_status, COUNT(*) AS cnt
                FROM answers
                WHERE org_id = %s
                GROUP BY answer_status
                """,
                (ctx.org_id,),
            )
            answer_statuses = {r["answer_status"]: r["cnt"] for r in (cur.fetchall() or [])}

            cur.execute(
                """
                SELECT sheet_name, risk_level, COUNT(*) AS cnt
                FROM answers
                WHERE org_id = %s
                GROUP BY sheet_name, risk_level
                ORDER BY sheet_name ASC
                """,
                (ctx.org_id,),
            )
            topic_map: dict[str, dict[str, int]] = {}
            for r in cur.fetchall() or []:
                topic = r.get("sheet_name") or "General"
                bucket = topic_map.setdefault(topic, {"CRITICAL": 0, "HIGH": 0, "MEDIUM": 0, "LOW": 0})
                bucket[r["risk_level"]] = r["cnt"]
            topic_risk_matrix = [{"topic": k, "counts": v} for k, v in topic_map.items()]

            cur.execute(
                """
                SELECT
                    DATE(created_at)::text AS day,
                    COUNT(*) FILTER (WHERE decision = 'APPROVED') AS approvals,
                    COUNT(*) FILTER (WHERE decision = 'REJECTED') AS rejections
                FROM approvals
                WHERE org_id = %s AND created_at >= NOW() - INTERVAL '30 days'
                GROUP BY DATE(created_at)
                ORDER BY day ASC
                """,
                (ctx.org_id,),
            )
            approvals_daily = cur.fetchall() or []

            cur.execute(
                """
                SELECT
                    COALESCE(commitment_details->>'commitment_type', 'OTHER') AS commitment_type,
                    COALESCE(commitment_details->>'recommended_reviewer', 'legal') AS recommended_reviewer,
                    COUNT(*) AS cnt
                FROM claims
                WHERE org_id = %s AND is_commitment = TRUE
                GROUP BY commitment_type, recommended_reviewer
                ORDER BY cnt DESC
                """,
                (ctx.org_id,),
            )
            comm_rows = cur.fetchall() or []

            cur.execute(
                """
                SELECT status, priority, COUNT(*) AS cnt
                FROM tasks
                WHERE org_id = %s
                GROUP BY status, priority
                """,
                (ctx.org_id,),
            )
            task_rows = cur.fetchall() or []

            cur.execute(
                """
                SELECT
                    d.id::text AS id, d.title, d.category,
                    dv.effective_date, dv.expiry_date, dv.validity_period, dv.scope_tag
                FROM documents d
                JOIN document_versions dv ON dv.id = d.current_version_id
                WHERE d.org_id = %s AND d.doc_kind = 'knowledge_base'
                ORDER BY dv.expiry_date ASC NULLS LAST
                LIMIT 30
                """,
                (ctx.org_id,),
            )
            doc_freshness = cur.fetchall() or []

    by_type: dict[str, int] = {}
    by_rev: dict[str, int] = {}
    for c in comm_rows:
        t = c.get("commitment_type") or "OTHER"
        rv = c.get("recommended_reviewer") or "legal"
        by_type[t] = by_type.get(t, 0) + int(c["cnt"])
        by_rev[rv] = by_rev.get(rv, 0) + int(c["cnt"])

    task_by_status: dict[str, int] = {}
    task_by_priority: dict[str, int] = {}
    for tr in task_rows:
        st = tr.get("status") or "OPEN"
        pr = tr.get("priority") or "MEDIUM"
        task_by_status[st] = task_by_status.get(st, 0) + int(tr["cnt"])
        task_by_priority[pr] = task_by_priority.get(pr, 0) + int(tr["cnt"])

    return {
        "org_id": ctx.org_id,
        "claim_statuses": claim_statuses,
        "answer_statuses": answer_statuses,
        "topic_risk_matrix": topic_risk_matrix,
        "approvals_daily": approvals_daily,
        "commitments_by_type": [{"commitment_type": k, "count": v} for k, v in sorted(by_type.items(), key=lambda x: -x[1])],
        "commitments_by_reviewer": [{"recommended_reviewer": k, "count": v} for k, v in sorted(by_rev.items(), key=lambda x: -x[1])],
        "task_summary": {"by_status": task_by_status, "by_priority": task_by_priority},
        "document_freshness": doc_freshness,
        "evaluation": _load_eval_summary(),
    }


# ---------------------------------------------------------------------------
# Background Jobs Endpoints
# ---------------------------------------------------------------------------


@app.get("/api/jobs")
def list_jobs(
    active: bool = Query(default=False),
    limit: int = Query(default=20, ge=1, le=100),
    ctx: RequestContext = Depends(get_request_context),
) -> list[dict]:
    with get_conn() as conn:
        with conn.cursor() as cur:
            sql = """
                SELECT id::text AS id, org_id, kind, target_id::text AS target_id,
                       status, total, done, failed, current_label, counts, error,
                       detail_mode, created_by, started_at, finished_at, updated_at
                FROM jobs
                WHERE org_id = %s
            """
            params: list = [ctx.org_id]
            if active:
                sql += " AND status IN ('queued', 'running')"
            sql += " ORDER BY created_at DESC LIMIT %s"
            params.append(limit)
            cur.execute(sql, params)
            return cur.fetchall()


@app.get("/api/jobs/{job_id}")
def get_job(
    job_id: str,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id::text AS id, org_id, kind, target_id::text AS target_id,
                       status, total, done, failed, current_label, counts, error,
                       detail_mode, created_by, started_at, finished_at, updated_at
                FROM jobs
                WHERE id = %s AND org_id = %s
                """,
                (job_id, ctx.org_id),
            )
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Job not found.")
            return row


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(
    job_id: str,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    require_admin(ctx)
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM jobs WHERE id = %s AND org_id = %s", (job_id, ctx.org_id))
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail="Job not found.")
    row = request_job_cancel(job_id)
    return row or {"id": job_id, "status": "cancelled"}


@app.post("/api/jobs/{job_id}/resume", status_code=202)
def resume_job(
    job_id: str,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    require_admin(ctx)
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT target_id::text AS target_id, detail_mode FROM jobs WHERE id = %s AND org_id = %s AND kind = 'run_questionnaire'",
                (job_id, ctx.org_id),
            )
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Questionnaire job not found.")
    job = enqueue_questionnaire_job(
        org_id=ctx.org_id,
        doc_id=row["target_id"],
        detail_mode=row["detail_mode"] or "concise",
        actor_name=ctx.user_name,
        actor_role=ctx.role,
        resume_job_id=job_id,
    )
    return {"job_id": job["id"], "job": job}


@app.post("/api/jobs/{job_id}/retry-failed", status_code=202)
def retry_failed_job(
    job_id: str,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    require_admin(ctx)
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT target_id::text AS target_id, detail_mode FROM jobs WHERE id = %s AND org_id = %s AND kind = 'run_questionnaire'",
                (job_id, ctx.org_id),
            )
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Questionnaire job not found.")
    job = enqueue_questionnaire_job(
        org_id=ctx.org_id,
        doc_id=row["target_id"],
        detail_mode=row["detail_mode"] or "concise",
        actor_name=ctx.user_name,
        actor_role=ctx.role,
        retry_failed_job_id=job_id,
    )
    return {"job_id": job["id"], "job": job}


# ---------------------------------------------------------------------------
# Knowledge Documents (Async upload/re-upload + metadata)
# ---------------------------------------------------------------------------


@app.get("/api/documents")
def list_documents(ctx: RequestContext = Depends(get_request_context)) -> list[dict]:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    d.id::text AS id, d.title, d.category, d.filename, d.status AS doc_status, d.created_at,
                    dv.id::text AS version_id, COALESCE(dv.version_number, 1) AS version_number,
                    COALESCE(dv.status, d.status) AS status,
                    dv.effective_date, dv.expiry_date, dv.validity_period, dv.scope_tag,
                    (SELECT COUNT(*) FROM passages p WHERE p.document_version_id = dv.id) AS passage_count,
                    (SELECT COUNT(*) FROM passages p WHERE p.document_version_id = dv.id AND p.contains_injection_warning = TRUE) AS injection_warnings,
                    (SELECT COUNT(*) FROM documents d2 WHERE d2.org_id = d.org_id AND d2.doc_kind = 'knowledge_base' AND d2.filename = d.filename) AS duplicate_count
                FROM documents d
                LEFT JOIN document_versions dv ON dv.id = d.current_version_id
                WHERE d.org_id = %s AND d.doc_kind = 'knowledge_base'
                ORDER BY d.created_at DESC
                """,
                (ctx.org_id,),
            )
            return cur.fetchall()


@app.post("/api/documents", status_code=202)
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
    if ctx.org_id == "demo":
        max_demo_bytes = settings.DEMO_MAX_UPLOAD_MB * 1024 * 1024
        if len(content) > max_demo_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"Demo workspace uploads are capped at {settings.DEMO_MAX_UPLOAD_MB} MB.",
            )

    doc_id = str(uuid.uuid4())
    version_id = str(uuid.uuid4())
    dest_dir = settings.UPLOAD_DIR / ctx.org_id / "kb" / doc_id
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest_path = dest_dir / f"v1_{safe_name}"
    dest_path.write_bytes(content)

    doc_title = (title or Path(safe_name).stem.replace("_", " ").title()).strip()

    with get_conn() as conn:
        with conn.cursor() as cur:
            if ctx.org_id == "demo":
                cur.execute(
                    "SELECT COUNT(*) AS cnt FROM documents WHERE org_id = 'demo' AND doc_kind = 'knowledge_base'"
                )
                if int(cur.fetchone()["cnt"]) >= settings.DEMO_MAX_KB_DOCS:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Demo workspace KB document limit reached (max {settings.DEMO_MAX_KB_DOCS}). Use Reset demo data to restore defaults.",
                    )
            cur.execute(
                "SELECT COUNT(*) AS cnt FROM documents WHERE org_id = %s AND doc_kind = 'knowledge_base' AND filename = %s",
                (ctx.org_id, safe_name),
            )
            dup_count = cur.fetchone()["cnt"]
            cur.execute(
                """
                INSERT INTO documents (id, org_id, doc_kind, title, category, filename, status, current_version_id)
                VALUES (%s, %s, 'knowledge_base', %s, %s, %s, 'processing', NULL)
                """,
                (doc_id, ctx.org_id, doc_title, category, safe_name),
            )
            cur.execute(
                """
                INSERT INTO document_versions (
                    id, org_id, document_id, version_number, file_path, file_hash,
                    status, change_type
                )
                VALUES (%s, %s, %s, 1, %s, %s, 'processing', 'OBSERVED')
                """,
                (version_id, ctx.org_id, doc_id, str(dest_path), file_hash),
            )
            cur.execute(
                "UPDATE documents SET current_version_id = %s WHERE id = %s AND org_id = %s",
                (version_id, doc_id, ctx.org_id),
            )

    job = enqueue_document_job(
        org_id=ctx.org_id,
        doc_id=doc_id,
        version_id=version_id,
        dest_path=dest_path,
        safe_name=safe_name,
        file_hash=file_hash,
        is_new_version=False,
        old_version_id=None,
        doc_title=doc_title,
        new_ver_num=1,
        actor_name=ctx.user_name,
        actor_role=ctx.role,
    )
    return {
        "document_id": doc_id,
        "version_id": version_id,
        "title": doc_title,
        "status": "processing",
        "duplicate_warning": dup_count > 0,
        "job_id": job["id"],
    }


@app.post("/api/documents/{document_id}/versions", status_code=202)
async def upload_new_document_version(
    document_id: str,
    file: UploadFile = File(...),
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    """Differentiator #3(a): Queue new immutable version, diff passages, and flag stale answers."""
    require_admin(ctx)
    safe_name, content, file_hash = await read_and_validate_upload(
        file, settings.ALLOWED_KB_EXTENSIONS
    )
    if ctx.org_id == "demo":
        max_demo_bytes = settings.DEMO_MAX_UPLOAD_MB * 1024 * 1024
        if len(content) > max_demo_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"Demo workspace uploads are capped at {settings.DEMO_MAX_UPLOAD_MB} MB.",
            )

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id::text AS id, title, current_version_id::text AS current_version_id
                FROM documents
                WHERE id = %s AND org_id = %s AND doc_kind = 'knowledge_base'
                """,
                (document_id, ctx.org_id),
            )
            doc = cur.fetchone()
            if not doc:
                raise HTTPException(status_code=404, detail="Knowledge document not found.")
            old_ver_id = doc["current_version_id"]

            cur.execute(
                "SELECT COALESCE(MAX(version_number), 0) AS max_v FROM document_versions WHERE document_id = %s",
                (document_id,),
            )
            new_ver_num = int(cur.fetchone()["max_v"]) + 1
            new_ver_id = str(uuid.uuid4())
            dest_dir = settings.UPLOAD_DIR / ctx.org_id / "kb" / document_id
            dest_dir.mkdir(parents=True, exist_ok=True)
            dest_path = dest_dir / f"v{new_ver_num}_{safe_name}"
            dest_path.write_bytes(content)

            cur.execute(
                """
                INSERT INTO document_versions (
                    id, org_id, document_id, version_number, file_path, file_hash,
                    status, change_type
                )
                VALUES (%s, %s, %s, %s, %s, %s, 'processing', 'OBSERVED')
                """,
                (new_ver_id, ctx.org_id, document_id, new_ver_num, str(dest_path), file_hash),
            )
            cur.execute(
                "UPDATE documents SET status = 'processing', updated_at = NOW() WHERE id = %s AND org_id = %s",
                (document_id, ctx.org_id),
            )

    job = enqueue_document_job(
        org_id=ctx.org_id,
        doc_id=document_id,
        version_id=new_ver_id,
        dest_path=dest_path,
        safe_name=safe_name,
        file_hash=file_hash,
        is_new_version=True,
        old_version_id=old_ver_id,
        doc_title=doc["title"],
        new_ver_num=new_ver_num,
        actor_name=ctx.user_name,
        actor_role=ctx.role,
    )
    return {
        "document_id": document_id,
        "new_version_id": new_ver_id,
        "version_number": new_ver_num,
        "status": "processing",
        "change_type": "OBSERVED",
        "job_id": job["id"],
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
                SELECT id::text AS id, version_number, status, effective_date, expiry_date,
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
    if body.effective_date and body.expiry_date and body.expiry_date < body.effective_date:
        raise HTTPException(
            status_code=400,
            detail="Expiry date cannot be earlier than effective date.",
        )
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
                RETURNING id::text AS id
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


# ---------------------------------------------------------------------------
# Change Impact Simulator (Admin-only)
# ---------------------------------------------------------------------------


@app.post("/api/impact/simulate")
def simulate_impact(
    body: WhatIfRequest,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    """Differentiator #3(b): What-if change simulator (Admin-only, SIMULATED — never modifies approvals)."""
    require_admin(ctx)
    active_passages = get_cached_org_passages(ctx.org_id, load_active_org_passages)
    with get_conn() as conn:
        with conn.cursor() as cur:
            sql = """
                SELECT id::text AS id, question_index, question_text, draft_text, edited_text, answer_status, risk_level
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

            # Batch-fetch claims in one query instead of N+1 per answer
            ans_ids = [a["id"] for a in answers]
            claims_by_ans: dict[str, list[dict]] = {aid: [] for aid in ans_ids}
            if ans_ids:
                cur.execute(
                    """
                    SELECT
                        c.answer_id::text AS answer_id,
                        c.id::text AS id, c.claim_text,
                        ce.passage_id::text AS passage_id,
                        d.title AS doc_title, p.page_or_section
                    FROM claims c
                    LEFT JOIN claim_evidence ce ON ce.claim_id = c.id
                    LEFT JOIN passages p ON p.id = ce.passage_id
                    LEFT JOIN document_versions dv ON dv.id = ce.document_version_id
                    LEFT JOIN documents d ON d.id = dv.document_id
                    WHERE c.org_id = %s AND c.answer_id::text = ANY(%s)
                    """,
                    (ctx.org_id, ans_ids),
                )
                for cr in cur.fetchall():
                    claims_by_ans.setdefault(cr["answer_id"], []).append(cr)
            for ans in answers:
                ans["claims"] = claims_by_ans.get(ans["id"], [])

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


@app.get("/api/impact/simulations")
def list_saved_simulations(
    ctx: RequestContext = Depends(get_request_context),
) -> list[dict]:
    """List saved What-If simulations for the org (stored append-only in audit_log)."""
    require_admin(ctx)
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT entity_id::text AS id, actor, payload, created_at
                FROM audit_log
                WHERE org_id = %s
                  AND entity_type = 'simulation'
                  AND action = 'SIMULATION_SAVED'
                  AND NOT EXISTS (
                      SELECT 1 FROM audit_log del
                      WHERE del.org_id = audit_log.org_id
                        AND del.entity_type = 'simulation'
                        AND del.entity_id = audit_log.entity_id
                        AND del.action = 'SIMULATION_DELETED'
                  )
                ORDER BY created_at DESC
                LIMIT 25
                """,
                (ctx.org_id,),
            )
            rows = cur.fetchall() or []
    out = []
    for r in rows:
        p = r.get("payload") or {}
        out.append(
            {
                "id": r["id"],
                "title": p.get("title") or p.get("hypothetical_change") or "Saved Simulation",
                "hypothetical_change": p.get("hypothetical_change") or "",
                "questionnaire_doc_id": p.get("questionnaire_doc_id"),
                "result": p.get("result") or {},
                "saved_by": r.get("actor"),
                "created_at": r.get("created_at"),
            }
        )
    return out


@app.post("/api/impact/simulations", status_code=201)
def save_simulation(
    body: SaveSimulationRequest,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    """Save a What-If simulation snapshot so admins can revisit it after leaving Impact."""
    require_admin(ctx)
    sim_id = str(uuid.uuid4())
    title = (body.title or body.hypothetical_change).strip()[:140]
    payload = {
        "id": sim_id,
        "title": title,
        "hypothetical_change": body.hypothetical_change.strip(),
        "questionnaire_doc_id": body.questionnaire_doc_id,
        "result": body.result,
    }
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
                VALUES (%s, 'simulation', %s, 'SIMULATION_SAVED', %s, %s, %s::jsonb)
                RETURNING created_at
                """,
                (ctx.org_id, sim_id, ctx.user_name, ctx.role, json.dumps(payload)),
            )
            row = cur.fetchone()
    return {
        "id": sim_id,
        "title": title,
        "hypothetical_change": payload["hypothetical_change"],
        "questionnaire_doc_id": body.questionnaire_doc_id,
        "result": body.result,
        "saved_by": ctx.user_name,
        "created_at": row["created_at"] if row else None,
    }


@app.delete("/api/impact/simulations/{sim_id}")
def delete_saved_simulation(
    sim_id: str,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    """Archive/delete a saved simulation bookmark while keeping audit_log append-only."""
    require_admin(ctx)
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
                VALUES (%s, 'simulation', %s, 'SIMULATION_DELETED', %s, %s, '{}'::jsonb)
                """,
                (ctx.org_id, sim_id, ctx.user_name, ctx.role),
            )
    return {"deleted": True, "id": sim_id}


# ---------------------------------------------------------------------------
# Questionnaires, Answers & Review Workflows
# ---------------------------------------------------------------------------


@app.get("/api/questionnaires")
def list_questionnaires(ctx: RequestContext = Depends(get_request_context)) -> list[dict]:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    d.id::text AS id, d.title, d.filename, d.created_at,
                    COUNT(a.id) AS total_questions,
                    COUNT(a.id) FILTER (WHERE a.answer_status = 'APPROVED') AS approved_count,
                    COUNT(a.id) FILTER (WHERE a.answer_status = 'NEEDS_REVIEW') AS needs_review_count,
                    COUNT(a.id) FILTER (WHERE a.answer_status = 'INSUFFICIENT_EVIDENCE') AS insufficient_count,
                    COUNT(a.id) FILTER (WHERE a.answer_status = 'DRAFTED') AS drafted_count,
                    COUNT(a.id) FILTER (WHERE a.answer_status = 'REJECTED') AS rejected_count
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
    if ctx.org_id == "demo":
        max_demo_bytes = settings.DEMO_MAX_UPLOAD_MB * 1024 * 1024
        if len(content) > max_demo_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"Demo workspace questionnaire uploads are capped at {settings.DEMO_MAX_UPLOAD_MB} MB.",
            )
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT COUNT(*) AS cnt FROM documents WHERE org_id = 'demo' AND doc_kind = 'questionnaire'"
                )
                if int(cur.fetchone()["cnt"]) >= settings.DEMO_MAX_QUESTIONNAIRES:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Demo workspace questionnaire limit reached (max {settings.DEMO_MAX_QUESTIONNAIRES}). Use Reset demo data to restore defaults.",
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
                INSERT INTO documents (id, org_id, doc_kind, title, category, filename, status, current_version_id)
                VALUES (%s, %s, 'questionnaire', %s, 'questionnaire', %s, 'active', NULL)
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


@app.post("/api/questionnaires/{doc_id}/run", status_code=202)
def run_questionnaire_pipeline(
    doc_id: str,
    detail_mode: str = Query(default="concise", pattern="^(concise|detailed)$"),
    limit: Optional[int] = Query(default=None, ge=1, le=200),
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    require_admin(ctx)
    if ctx.org_id == "demo":
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT
                        COUNT(*) FILTER (WHERE started_at >= NOW() - INTERVAL '24 hours') AS daily_runs,
                        EXTRACT(EPOCH FROM (NOW() - MAX(started_at))) AS since_last_sec
                    FROM jobs
                    WHERE org_id = 'demo' AND kind = 'run_questionnaire'
                    """
                )
                lim_row = cur.fetchone() or {}
                daily_runs = int(lim_row.get("daily_runs") or 0)
                since_last = lim_row.get("since_last_sec")
                if since_last is not None and float(since_last) < settings.DEMO_RUN_COOLDOWN_SECONDS:
                    wait_s = max(1, int(settings.DEMO_RUN_COOLDOWN_SECONDS - float(since_last)))
                    raise HTTPException(
                        status_code=429,
                        detail=f"Demo workspace run cooldown active ({wait_s}s remaining) to protect shared LLM quota.",
                    )
                if daily_runs >= settings.DEMO_DAILY_RUN_CAP:
                    raise HTTPException(
                        status_code=429,
                        detail=f"Daily demo pipeline run limit reached ({settings.DEMO_DAILY_RUN_CAP}/day). Reviewer edits and Reset demo data remain available.",
                    )
    job = enqueue_questionnaire_job(
        org_id=ctx.org_id,
        doc_id=doc_id,
        detail_mode=detail_mode,
        actor_name=ctx.user_name,
        actor_role=ctx.role,
        limit=limit,
    )
    return {"job_id": job["id"], "status": job["status"], "total": job["total"], "job": job}


@app.post("/api/answers/{answer_id}/reprocess")
def reprocess_single_answer(
    answer_id: str,
    detail_mode: str = Query(default="concise", pattern="^(concise|detailed)$"),
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    require_admin(ctx)
    active_passages = get_cached_org_passages(ctx.org_id, load_active_org_passages)
    llm = make_llm_client()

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
            ver_res = run_verification_and_persist(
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
                actor_name=ctx.user_name,
                actor_role=ctx.role,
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
    require_admin(ctx)
    active_passages = get_cached_org_passages(ctx.org_id, load_active_org_passages)
    llm = make_llm_client()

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
            ver_res = run_verification_and_persist(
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
                actor_name=ctx.user_name,
                actor_role=ctx.role,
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


@app.patch("/api/answers/{answer_id}", status_code=202)
def edit_answer(
    answer_id: str,
    body: AnswerEditRequest,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    if body.attest_without_evidence and (
        not body.attestation_reason or len(body.attestation_reason.strip()) < 5
    ):
        raise HTTPException(
            status_code=400,
            detail="A written attestation reason (at least 5 characters) is required when attesting without document evidence.",
        )

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id::text AS id, question_text, detail_mode, sub_scores, model_info FROM answers WHERE id = %s AND org_id = %s",
                (answer_id, ctx.org_id),
            )
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Answer not found.")

            cur.execute(
                "DELETE FROM claims WHERE answer_id = %s AND org_id = %s",
                (answer_id, ctx.org_id),
            )
            pending_att = (
                {
                    "attested": True,
                    "attested_by": ctx.user_name,
                    "reason": (body.attestation_reason or "").strip(),
                }
                if body.attest_without_evidence
                else {}
            )
            cur.execute(
                """
                UPDATE answers
                SET edited_text = %s,
                    detail_mode = %s,
                    answer_status = 'VERIFYING',
                    validity_status = 'CURRENT',
                    risk_level = 'MEDIUM',
                    risk_explanation = 'Verification in progress for updated response.',
                    auditor_verdict = NULL,
                    auditor_findings = '{}'::jsonb,
                    commitment_flags = '[]'::jsonb,
                    attestation_info = %s::jsonb,
                    updated_at = NOW()
                WHERE id = %s AND org_id = %s
                """,
                (
                    body.edited_text,
                    body.detail_mode or row["detail_mode"] or "concise",
                    json.dumps(pending_att),
                    answer_id,
                    ctx.org_id,
                ),
            )
            cur.execute(
                """
                INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
                VALUES (%s, 'answer', %s, 'ANSWER_EDITED', %s, %s, %s::jsonb)
                """,
                (
                    ctx.org_id,
                    answer_id,
                    ctx.user_name,
                    ctx.role,
                    json.dumps(
                        {
                            "status": "VERIFYING",
                            "edited_length": len(body.edited_text),
                            "attest_without_evidence": body.attest_without_evidence,
                            "attestation_reason": (body.attestation_reason or "").strip() or None,
                        }
                    ),
                ),
            )

    top_sim = float((row["sub_scores"] or {}).get("retrieval_relevance", 0.5))
    detail_mode = body.detail_mode or row["detail_mode"] or "concise"
    job = enqueue_verify_answer_job(
        org_id=ctx.org_id,
        answer_id=answer_id,
        question_text=row["question_text"],
        edited_text=body.edited_text,
        top_similarity=top_sim,
        detail_mode=detail_mode,
        model_info=row["model_info"] or {},
        actor_name=ctx.user_name,
        actor_role=ctx.role,
        attest_without_evidence=body.attest_without_evidence,
        attestation_reason=body.attestation_reason,
    )
    return {
        "answer_id": answer_id,
        "answer_status": "VERIFYING",
        "edited_text": body.edited_text,
        "attest_without_evidence": body.attest_without_evidence,
        "job_id": job["id"],
        "job": job,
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
            att = ans.get("attestation_info") or {}
            requires_admin_att = bool(att.get("attested") and att.get("requires_admin_approval"))
            is_blocked = ans["risk_level"] in ("HIGH", "CRITICAL") or ans["answer_status"] == "INSUFFICIENT_EVIDENCE"

            was_override = False
            if body.decision == "APPROVED":
                if ans["answer_status"] == "VERIFYING":
                    raise HTTPException(
                        status_code=409,
                        detail="Answer verification is still in progress. Wait for verification to complete before approving.",
                    )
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
                if requires_admin_att and ctx.role != "admin":
                    raise HTTPException(
                        status_code=403,
                        detail="Compliance-topic human attestations (certifications, FedRAMP, ISO, SOC 2, residency, SLA) require Admin approval.",
                    )
                if is_blocked:
                    # Check if any hard factual claim failure remains (beyond compliance attestation)
                    cur.execute(
                        "SELECT status FROM claims WHERE answer_id = %s AND org_id = %s",
                        (answer_id, ctx.org_id),
                    )
                    c_statuses = [r["status"] for r in cur.fetchall()]
                    has_hard_fail = any(
                        s in ("UNSUPPORTED", "CONTRADICTED", "EXPIRED", "SCOPE_MISMATCH")
                        for s in c_statuses
                    ) or (not c_statuses)
                    if requires_admin_att and not has_hard_fail and ctx.role == "admin":
                        was_override = bool(body.override_blocked)
                    else:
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
        "answer_id": answer_id,
        "answer_status": body.decision,
        "decision": body.decision,
        "was_override": was_override,
        "approver": ctx.user_name,
    }


@app.get("/api/questionnaires/{doc_id}/answers")
def list_questionnaire_answers(
    doc_id: str,
    status_filter: Optional[str] = None,
    risk_level: Optional[str] = None,
    auditor_verdict: Optional[str] = None,
    sheet_name: Optional[str] = None,
    has_commitments: Optional[bool] = None,
    attested_only: Optional[bool] = None,
    has_edit: Optional[bool] = None,
    search: Optional[str] = None,
    sort: str = Query(default="risk", pattern="^(risk|index)$"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    """Paginated, slim answers list for fast reviewer triage (full detail via GET /api/answers/{id})."""
    with get_conn() as conn:
        with conn.cursor() as cur:
            where = "WHERE a.org_id = %s AND a.questionnaire_doc_id = %s"
            params: list = [ctx.org_id, doc_id]

            if status_filter == "approved":
                where += " AND a.answer_status = 'APPROVED'"
            elif status_filter == "rejected":
                where += " AND a.answer_status = 'REJECTED'"
            elif status_filter == "needs_review":
                where += " AND a.answer_status IN ('NEEDS_REVIEW', 'INSUFFICIENT_EVIDENCE')"
            elif status_filter == "insufficient":
                where += " AND a.answer_status = 'INSUFFICIENT_EVIDENCE'"
            elif status_filter == "high_risk":
                where += " AND a.risk_level IN ('HIGH', 'CRITICAL')"
            elif status_filter == "stale":
                where += " AND a.validity_status <> 'CURRENT'"
            elif status_filter in ("verified", "unsupported", "contradicted", "expired"):
                where += """
                    AND EXISTS (
                        SELECT 1 FROM claims c
                        WHERE c.answer_id = a.id AND c.status = %s
                    )
                """
                params.append(status_filter.upper())

            if risk_level and risk_level.strip():
                where += " AND a.risk_level = %s"
                params.append(risk_level.strip().upper())

            if auditor_verdict and auditor_verdict.strip():
                where += " AND a.auditor_verdict = %s"
                params.append(auditor_verdict.strip().upper())

            if sheet_name and sheet_name.strip():
                where += " AND a.sheet_name = %s"
                params.append(sheet_name.strip())

            if has_commitments is True:
                where += " AND jsonb_array_length(a.commitment_flags) > 0"
            elif has_commitments is False:
                where += " AND jsonb_array_length(a.commitment_flags) = 0"

            if attested_only is True:
                where += " AND COALESCE((a.attestation_info->>'attested')::boolean, FALSE) = TRUE"

            if has_edit is True:
                where += " AND a.edited_text IS NOT NULL"
            elif has_edit is False:
                where += " AND a.edited_text IS NULL"

            if search and search.strip():
                where += " AND a.question_text ILIKE %s"
                params.append(f"%{search.strip()}%")

            cur.execute(
                f"""
                SELECT
                    COUNT(*) AS filtered_total,
                    (SELECT COUNT(*) FROM answers a2 WHERE a2.org_id = %s AND a2.questionnaire_doc_id = %s) AS all_total,
                    (SELECT COUNT(*) FROM answers a3 WHERE a3.org_id = %s AND a3.questionnaire_doc_id = %s AND a3.answer_status IN ('APPROVED', 'REJECTED')) AS reviewed_count,
                    ARRAY(SELECT DISTINCT a4.sheet_name FROM answers a4 WHERE a4.org_id = %s AND a4.questionnaire_doc_id = %s AND a4.sheet_name IS NOT NULL ORDER BY a4.sheet_name ASC) AS sheets
                FROM answers a
                {where}
                """,
                [ctx.org_id, doc_id, ctx.org_id, doc_id, ctx.org_id, doc_id] + params,
            )
            counts_row = cur.fetchone()
            sheets = counts_row.get("sheets") or []

            order_sql = (
                """
                ORDER BY
                    CASE a.answer_status WHEN 'APPROVED' THEN 1 WHEN 'REJECTED' THEN 1 ELSE 0 END ASC,
                    CASE a.risk_level WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END ASC,
                    a.question_index ASC
                """
                if sort == "risk"
                else "ORDER BY a.question_index ASC"
            )

            cur.execute(
                f"""
                SELECT
                    a.id::text AS id,
                    a.question_index,
                    a.sheet_name,
                    a.row_index,
                    a.question_text,
                    a.detail_mode,
                    a.answer_status,
                    a.validity_status,
                    a.risk_level,
                    a.auditor_verdict,
                    (a.edited_text IS NOT NULL) AS has_edit,
                    jsonb_array_length(a.commitment_flags) AS commitment_count,
                    jsonb_array_length(a.consistency_flags) AS consistency_count,
                    a.updated_at
                FROM answers a
                {where}
                {order_sql}
                LIMIT %s OFFSET %s
                """,
                params + [limit, offset],
            )
            items = cur.fetchall()

    return {
        "items": items,
        "total": counts_row["filtered_total"],
        "all_total": counts_row["all_total"],
        "reviewed_count": counts_row["reviewed_count"],
        "sheets": sheets,
        "limit": limit,
        "offset": offset,
    }


@app.get("/api/questionnaires/{doc_id}/details-bundle")
def get_questionnaire_details_bundle(
    doc_id: str,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    """Batch-fetch full answer details for a questionnaire in one HTTP round trip so switching questions is instant."""
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT * FROM answers
                WHERE org_id = %s AND questionnaire_doc_id = %s
                ORDER BY question_index ASC
                LIMIT 200
                """,
                (ctx.org_id, doc_id),
            )
            ans_rows = cur.fetchall() or []
            if not ans_rows:
                return {"items": {}}

            ans_ids = [str(r["id"]) for r in ans_rows]
            claims_by_ans: dict[str, list[dict]] = {aid: [] for aid in ans_ids}
            approvals_by_ans: dict[str, list[dict]] = {aid: [] for aid in ans_ids}
            audit_by_ans: dict[str, list[dict]] = {aid: [] for aid in ans_ids}
            tasks_by_ans: dict[str, list[dict]] = {aid: [] for aid in ans_ids}
            doc_ids_by_ans: dict[str, set[str]] = {aid: set() for aid in ans_ids}

            cur.execute(
                """
                SELECT
                    c.answer_id::text AS answer_id,
                    c.id::text AS id, c.claim_index, c.claim_text, c.status, c.applicable_scope,
                    c.rationale, c.is_commitment, c.commitment_details,
                    ce.relation_type, ce.similarity_score, ce.evidence_date,
                    ce.expiry_date, ce.validity_period, ce.evidence_valid_at_check,
                    p.id::text AS passage_id, p.page_or_section, p.text AS passage_text,
                    d.id::text AS doc_id, d.title AS doc_title
                FROM claims c
                LEFT JOIN claim_evidence ce ON ce.claim_id = c.id
                LEFT JOIN passages p ON p.id = ce.passage_id
                LEFT JOIN document_versions dv ON dv.id = ce.document_version_id
                LEFT JOIN documents d ON d.id = dv.document_id
                WHERE c.org_id = %s AND c.answer_id::text = ANY(%s)
                ORDER BY c.claim_index ASC
                """,
                (ctx.org_id, ans_ids),
            )
            all_doc_ids: set[str] = set()
            for cr in cur.fetchall() or []:
                aid = cr["answer_id"]
                claims_by_ans.setdefault(aid, []).append(cr)
                if cr.get("doc_id"):
                    doc_ids_by_ans.setdefault(aid, set()).add(cr["doc_id"])
                    all_doc_ids.add(cr["doc_id"])

            cur.execute(
                """
                SELECT answer_id::text AS answer_id, id::text AS id, decision, approved_text,
                       approver_name, approver_role, was_override, override_reason,
                       risk_at_approval, notes, created_at
                FROM approvals
                WHERE org_id = %s AND answer_id::text = ANY(%s)
                ORDER BY created_at DESC
                """,
                (ctx.org_id, ans_ids),
            )
            for ap in cur.fetchall() or []:
                approvals_by_ans.setdefault(ap["answer_id"], []).append(ap)

            cur.execute(
                """
                SELECT entity_id::text AS answer_id, action, actor, actor_role, payload, created_at
                FROM audit_log
                WHERE org_id = %s AND entity_type = 'answer' AND entity_id::text = ANY(%s)
                ORDER BY created_at DESC
                """,
                (ctx.org_id, ans_ids),
            )
            for ah in cur.fetchall() or []:
                lst = audit_by_ans.setdefault(ah["answer_id"], [])
                if len(lst) < 30:
                    lst.append(ah)

            cur.execute(
                """
                SELECT id::text AS id, answer_id::text AS answer_id, task_type, title, status, priority,
                       assigned_owner, resolved_by_version_id::text AS resolved_by_version_id, created_at
                FROM tasks
                WHERE org_id = %s AND answer_id::text = ANY(%s)
                ORDER BY created_at DESC
                """,
                (ctx.org_id, ans_ids),
            )
            for tk in cur.fetchall() or []:
                lst = tasks_by_ans.setdefault(tk["answer_id"], [])
                if len(lst) < 20:
                    lst.append(tk)

            doc_events: dict[str, list[dict]] = {}
            if all_doc_ids:
                cur.execute(
                    """
                    SELECT entity_id::text AS entity_id, action, actor, actor_role, payload, created_at
                    FROM audit_log
                    WHERE org_id = %s AND entity_type = 'document' AND entity_id::text = ANY(%s)
                    ORDER BY created_at DESC
                    """,
                    (ctx.org_id, list(all_doc_ids)),
                )
                for eh in cur.fetchall() or []:
                    doc_events.setdefault(eh["entity_id"], []).append(eh)

            bundle: dict[str, dict] = {}
            for a in ans_rows:
                aid = str(a["id"])
                a_out = dict(a)
                a_out["id"] = aid
                ev_hist: list[dict] = []
                for did in doc_ids_by_ans.get(aid, ()):
                    ev_hist.extend(doc_events.get(did, []))
                ev_hist.sort(key=lambda x: str(x.get("created_at") or ""), reverse=True)
                bundle[aid] = {
                    "answer": a_out,
                    "claims": claims_by_ans.get(aid, []),
                    "approvals": approvals_by_ans.get(aid, []),
                    "audit_history": audit_by_ans.get(aid, []),
                    "task_history": tasks_by_ans.get(aid, []),
                    "evidence_history": ev_hist[:20],
                }
    return {"items": bundle}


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
                    c.id::text AS id, c.claim_index, c.claim_text, c.status, c.applicable_scope,
                    c.rationale, c.is_commitment, c.commitment_details,
                    ce.relation_type, ce.similarity_score, ce.evidence_date,
                    ce.expiry_date, ce.validity_period, ce.evidence_valid_at_check,
                    p.id::text AS passage_id, p.page_or_section, p.text AS passage_text,
                    d.id::text AS doc_id, d.title AS doc_title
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
                SELECT id::text AS id, decision, approved_text, approver_name, approver_role,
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
                LIMIT 30
                """,
                (ctx.org_id, answer_id),
            )
            history = cur.fetchall()

            cur.execute(
                """
                SELECT id::text AS id, task_type, title, status, priority,
                       assigned_owner, resolved_by_version_id::text AS resolved_by_version_id, created_at
                FROM tasks
                WHERE org_id = %s AND answer_id = %s
                ORDER BY created_at DESC
                LIMIT 20
                """,
                (ctx.org_id, answer_id),
            )
            task_history = cur.fetchall()

            doc_ids = list({c["doc_id"] for c in claims if c.get("doc_id")})
            evidence_history: list[dict] = []
            if doc_ids:
                cur.execute(
                    """
                    SELECT entity_id::text AS entity_id, action, actor, actor_role, payload, created_at
                    FROM audit_log
                    WHERE org_id = %s AND entity_type = 'document' AND entity_id::text = ANY(%s)
                    ORDER BY created_at DESC
                    LIMIT 20
                    """,
                    (ctx.org_id, doc_ids),
                )
                evidence_history = cur.fetchall() or []

    return {
        "answer": ans,
        "claims": claims,
        "approvals": approvals,
        "audit_history": history,
        "task_history": task_history,
        "evidence_history": evidence_history,
    }


# ---------------------------------------------------------------------------
# Slim Paginated Risk Center Endpoints (Claims, Commitments, Audit Log)
# ---------------------------------------------------------------------------


@app.get("/api/claims")
def list_claims(
    status: Optional[str] = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    with get_conn() as conn:
        with conn.cursor() as cur:
            where = "WHERE c.org_id = %s"
            params: list = [ctx.org_id]
            if status:
                where += " AND c.status = %s"
                params.append(status.upper())

            cur.execute(f"SELECT COUNT(*) AS total FROM claims c {where}", params)
            total = cur.fetchone()["total"]

            cur.execute(
                f"""
                SELECT
                    c.id::text AS id, c.answer_id::text AS answer_id, c.claim_text, c.status,
                    c.applicable_scope, c.is_commitment,
                    a.question_index, a.question_text,
                    d.title AS doc_title, p.page_or_section,
                    ce.evidence_date, ce.expiry_date, ce.relation_type
                FROM claims c
                JOIN answers a ON a.id = c.answer_id
                LEFT JOIN claim_evidence ce ON ce.claim_id = c.id
                LEFT JOIN passages p ON p.id = ce.passage_id
                LEFT JOIN document_versions dv ON dv.id = ce.document_version_id
                LEFT JOIN documents d ON d.id = dv.document_id
                {where}
                ORDER BY a.question_index ASC, c.claim_index ASC
                LIMIT %s OFFSET %s
                """,
                params + [limit, offset],
            )
            items = cur.fetchall()
    return {"items": items, "total": total, "limit": limit, "offset": offset}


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
                    c.*, ce.passage_id::text AS passage_id, ce.document_version_id::text AS document_version_id,
                    ce.relation_type, ce.similarity_score, ce.evidence_date, ce.expiry_date,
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
                    SELECT DISTINCT a.id::text AS id, a.question_index, a.question_text, a.answer_status, a.validity_status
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
def list_commitments(
    risk_class: Optional[str] = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id::text AS id, question_index, question_text, answer_status, risk_level, commitment_flags
                FROM answers
                WHERE org_id = %s AND jsonb_array_length(commitment_flags) > 0
                ORDER BY question_index ASC
                """,
                (ctx.org_id,),
            )
            rows = cur.fetchall()

    grouped: list[dict] = []
    rc_filter = risk_class.upper() if risk_class else None
    for r in rows:
        for flag in r["commitment_flags"] or []:
            if rc_filter and flag.get("risk_class") != rc_filter:
                continue
            grouped.append(
                {
                    "answer_id": r["id"],
                    "question_index": r["question_index"],
                    "question_text": r["question_text"],
                    "answer_status": r["answer_status"],
                    "commitment_type": flag.get("commitment_type"),
                    "risk_class": flag.get("risk_class"),
                    "override_allowed": flag.get("override_allowed"),
                    "recommended_reviewer": flag.get("recommended_reviewer"),
                    "extracted_statement": flag.get("extracted_statement"),
                    "explanation": flag.get("explanation"),
                }
            )
    total = len(grouped)
    return {"items": grouped[offset : offset + limit], "total": total, "limit": limit, "offset": offset}


@app.get("/api/tasks")
def list_tasks(
    task_type: Optional[str] = None,
    status: Optional[str] = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    with get_conn() as conn:
        with conn.cursor() as cur:
            where = "WHERE t.org_id = %s"
            params: list = [ctx.org_id]
            if task_type:
                where += " AND t.task_type = %s"
                params.append(task_type.upper())
            if status:
                where += " AND t.status = %s"
                params.append(status.upper())

            cur.execute(f"SELECT COUNT(*) AS total FROM tasks t {where}", params)
            total = cur.fetchone()["total"]

            cur.execute(
                f"""
                SELECT t.id::text AS id, t.answer_id::text AS answer_id, t.task_type, t.title,
                       t.missing_evidence, t.suggested_owner_dept, t.assigned_owner,
                       t.priority, t.due_date, t.status, t.resolved_by_version_id::text AS resolved_by_version_id,
                       t.created_at, a.question_index, a.question_text
                FROM tasks t
                LEFT JOIN answers a ON a.id = t.answer_id
                {where}
                ORDER BY
                    CASE t.status WHEN 'OPEN' THEN 0 WHEN 'IN_PROGRESS' THEN 1 ELSE 2 END ASC,
                    CASE t.priority WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END ASC,
                    t.created_at DESC
                LIMIT %s OFFSET %s
                """,
                params + [limit, offset],
            )
            items = cur.fetchall()
    return {"items": items, "total": total, "limit": limit, "offset": offset}


@app.post("/api/tasks", status_code=201)
def create_task(
    body: TaskCreateRequest,
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    """Allow reviewers and admins to create evidence-gap requests."""
    with get_conn() as conn:
        with conn.cursor() as cur:
            if body.answer_id:
                cur.execute(
                    "SELECT id FROM answers WHERE id = %s AND org_id = %s",
                    (body.answer_id, ctx.org_id),
                )
                if not cur.fetchone():
                    raise HTTPException(status_code=404, detail="Referenced answer not found.")
            cur.execute(
                """
                INSERT INTO tasks (
                    org_id, answer_id, task_type, title, missing_evidence,
                    suggested_owner_dept, priority, status
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, 'OPEN')
                RETURNING id::text AS id, answer_id::text AS answer_id, task_type, title,
                          missing_evidence, suggested_owner_dept, priority, status, created_at
                """,
                (
                    ctx.org_id,
                    body.answer_id,
                    body.task_type,
                    body.title.strip(),
                    body.missing_evidence.strip(),
                    body.suggested_owner_dept.strip(),
                    body.priority,
                ),
            )
            row = cur.fetchone()
            cur.execute(
                """
                INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
                VALUES (%s, 'task', %s, 'TASK_CREATED', %s, %s, %s::jsonb)
                """,
                (ctx.org_id, row["id"], ctx.user_name, ctx.role, body.model_dump_json()),
            )
    return row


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
                RETURNING id::text AS id, status, assigned_owner, priority, due_date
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


@app.post("/api/tasks/{task_id}/resolve-with-evidence")
async def resolve_task_with_evidence(
    task_id: str,
    file: UploadFile = File(...),
    category: str = Form(default="policy"),
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    """Admin uploads supporting evidence for a gap task -> activates doc, resolves task, reprocesses affected question."""
    require_admin(ctx)
    safe_name, content, file_hash = await read_and_validate_upload(
        file, settings.ALLOWED_KB_EXTENSIONS
    )
    if ctx.org_id == "demo":
        max_demo_bytes = settings.DEMO_MAX_UPLOAD_MB * 1024 * 1024
        if len(content) > max_demo_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"Demo workspace uploads are capped at {settings.DEMO_MAX_UPLOAD_MB} MB.",
            )
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id::text AS id, answer_id::text AS answer_id FROM tasks WHERE id = %s AND org_id = %s",
                (task_id, ctx.org_id),
            )
            task = cur.fetchone()
            if not task:
                raise HTTPException(status_code=404, detail="Task not found.")

    doc_id = str(uuid.uuid4())
    version_id = str(uuid.uuid4())
    dest_dir = settings.UPLOAD_DIR / ctx.org_id / "kb" / doc_id
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest_path = dest_dir / f"v1_{safe_name}"
    dest_path.write_bytes(content)

    parsed = parse_knowledge_document(dest_path)
    if not parsed.passages:
        raise HTTPException(
            status_code=400,
            detail="Could not extract any readable text passages from the uploaded file.",
        )
    doc_title = Path(safe_name).stem.replace("_", " ").title().strip()
    vectors = embed_texts([f"{p.page_or_section}\n{p.text}" for p in parsed.passages])

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO documents (id, org_id, doc_kind, title, category, filename, status, current_version_id)
                VALUES (%s, %s, 'knowledge_base', %s, %s, %s, 'active', NULL)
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
                UPDATE tasks
                SET status = 'RESOLVED', resolved_by_version_id = %s, updated_at = NOW()
                WHERE id = %s AND org_id = %s
                """,
                (version_id, task_id, ctx.org_id),
            )
            cur.execute(
                """
                INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
                VALUES (%s, 'task', %s, 'TASK_RESOLVED_WITH_EVIDENCE', %s, %s, %s::jsonb)
                """,
                (
                    ctx.org_id,
                    task_id,
                    ctx.user_name,
                    ctx.role,
                    json.dumps({"document_id": doc_id, "version_id": version_id, "filename": safe_name}),
                ),
            )

    invalidate_org_cache(ctx.org_id)

    reprocessed = None
    if task.get("answer_id"):
        active_passages = get_cached_org_passages(ctx.org_id, load_active_org_passages)
        llm = make_llm_client()
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT id::text AS id, question_text, detail_mode FROM answers WHERE id = %s AND org_id = %s",
                    (task["answer_id"], ctx.org_id),
                )
                ans = cur.fetchone()
                if ans:
                    draft_res = draft_answer_for_question(
                        question_text=ans["question_text"],
                        active_passages=active_passages,
                        llm_client=llm,
                        org_id=ctx.org_id,
                        detail_mode=ans["detail_mode"] or "concise",
                    )
                    reprocessed = run_verification_and_persist(
                        cur=cur,
                        org_id=ctx.org_id,
                        answer_id=ans["id"],
                        question_text=ans["question_text"],
                        text_to_verify=draft_res["draft_text"],
                        base_status=draft_res["answer_status"],
                        top_similarity=draft_res["top_similarity"],
                        retrieved_passages=draft_res["retrieved_passages"],
                        active_passages=active_passages,
                        llm=llm,
                        actor_name=ctx.user_name,
                        actor_role=ctx.role,
                        detail_mode=ans["detail_mode"] or "concise",
                        model_info=draft_res["model_info"],
                        gap_task=draft_res.get("gap_task"),
                    )

    return {
        "task_id": task_id,
        "status": "RESOLVED",
        "document_id": doc_id,
        "version_id": version_id,
        "reprocessed_answer_id": task.get("answer_id"),
        "reprocessed_status": reprocessed["status"] if reprocessed else None,
    }


@app.get("/api/audit-log")
def list_audit_log(
    entity_type: Optional[str] = None,
    action: Optional[str] = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    ctx: RequestContext = Depends(get_request_context),
) -> dict:
    with get_conn() as conn:
        with conn.cursor() as cur:
            where = "WHERE org_id = %s"
            params: list = [ctx.org_id]
            if entity_type:
                where += " AND entity_type = %s"
                params.append(entity_type)
            if action:
                where += " AND action = %s"
                params.append(action)

            cur.execute(f"SELECT COUNT(*) AS total FROM audit_log {where}", params)
            total = cur.fetchone()["total"]

            cur.execute(
                f"""
                SELECT id::text AS id, entity_type, entity_id::text AS entity_id,
                       action, actor, actor_role, payload, created_at
                FROM audit_log
                {where}
                ORDER BY created_at DESC
                LIMIT %s OFFSET %s
                """,
                params + [limit, offset],
            )
            items = cur.fetchall()
    return {"items": items, "total": total, "limit": limit, "offset": offset}


# ---------------------------------------------------------------------------
# Exports (Admin-only)
# ---------------------------------------------------------------------------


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
                    a.attestation_info,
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
        filename=f"filled_{doc['filename']}",
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


@app.get("/api/questionnaires/{doc_id}/export/audit-report")
def export_audit_csv(
    doc_id: str,
    ctx: RequestContext = Depends(get_request_context),
):
    require_admin(ctx)
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    a.question_index, a.question_text, a.answer_status, a.validity_status,
                    a.risk_level, a.auditor_verdict, a.draft_text, a.edited_text,
                    a.attestation_info,
                    c.claim_text, c.status AS claim_status,
                    d.title AS evidence_doc, p.page_or_section,
                    ce.evidence_date, ce.expiry_date,
                    ap.approver_name, ap.approver_role, ap.was_override, ap.override_reason,
                    ap.created_at AS approved_at
                FROM answers a
                LEFT JOIN claims c ON c.answer_id = a.id
                LEFT JOIN claim_evidence ce ON ce.claim_id = c.id
                LEFT JOIN passages p ON p.id = ce.passage_id
                LEFT JOIN document_versions dv ON dv.id = ce.document_version_id
                LEFT JOIN documents d ON d.id = dv.document_id
                LEFT JOIN LATERAL (
                    SELECT approver_name, approver_role, was_override, override_reason, created_at
                    FROM approvals
                    WHERE answer_id = a.id AND org_id = a.org_id
                    ORDER BY created_at DESC
                    LIMIT 1
                ) ap ON TRUE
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
            "Question #", "Question", "Answer Status", "Validity Status", "Risk Level",
            "Auditor Verdict", "Final Answer", "Claim", "Claim Status", "Evidence Document",
            "Page / Section", "Evidence Date", "Expiry Date", "Attestation",
            "Approver", "Approver Role", "Admin Override", "Override Reason", "Approved At",
        ]
    )
    for r in rows:
        final_ans = r["edited_text"] or r["draft_text"] or ""
        att = r.get("attestation_info") or {}
        att_col = ""
        ev_doc = r["evidence_doc"] or ""
        if att.get("attested"):
            att_label = att.get("label") or f"attested by {att.get('attested_by', 'Reviewer')}, no document evidence"
            att_col = f"{att_label} (Reason: {att.get('reason', '')})"
            if r["claim_status"] == "HUMAN_ATTESTED" and not ev_doc:
                ev_doc = att_label
        writer.writerow(
            [
                r["question_index"], r["question_text"], r["answer_status"], r["validity_status"],
                r["risk_level"], r["auditor_verdict"], final_ans, r["claim_text"] or "",
                r["claim_status"] or "", ev_doc, r["page_or_section"] or "",
                r["evidence_date"] or "", r["expiry_date"] or "", att_col,
                r["approver_name"] or "", r["approver_role"] or "",
                r["was_override"] if r["approver_name"] else "",
                r["override_reason"] or "", r["approved_at"] or "",
            ]
        )

    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="proofguard_audit_report_{doc_id[:8]}.csv"'},
    )

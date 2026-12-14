"""Background jobs runner using Python stdlib threading + ThreadPoolExecutor.

Supports:
- Questionnaire verification jobs (one active run per org, short per-question transactions,
  3 concurrent workers with shared rate limiter, per-question failure isolation, cancel,
  resume, and retry-failed).
- Knowledge document upload/re-upload processing jobs (parse, chunk, embed, diff, and
  invalidate org passage cache).
- Startup cleanup of orphaned running/queued jobs.
"""

from concurrent.futures import ThreadPoolExecutor, as_completed
import json
from pathlib import Path
import threading
import time
from typing import Callable, Optional
import uuid

from fastapi import HTTPException
import psycopg

from app.change_impact import diff_document_passages
from app.config import settings
from app.consistency import check_cross_answer_consistency
from app.db import get_conn
from app.drafter import draft_answer_for_question
from app.embeddings import (
    cosine_top_k,
    embed_query,
    embed_texts,
    get_cached_org_passages,
    invalidate_org_cache,
)
from app.parsers import parse_knowledge_document
from app.pipeline import (
    load_active_org_passages,
    make_llm_client,
    run_verification_and_persist,
)

_CANCEL_LOCK = threading.Lock()
_CANCEL_FLAGS: dict[str, threading.Event] = {}


class RateLimiter:
    """Simple stdlib thread-safe interval limiter for free-tier LLM APIs."""

    def __init__(self, min_interval: float):
        self.min_interval = max(0.0, min_interval)
        self._lock = threading.Lock()
        self._next_at = 0.0

    def acquire(self) -> None:
        if self.min_interval <= 0:
            return
        with self._lock:
            now = time.monotonic()
            wait = self._next_at - now
            if wait > 0:
                self._next_at += self.min_interval
            else:
                self._next_at = now + self.min_interval
                wait = 0.0
        if wait > 0:
            time.sleep(wait)


def _get_cancel_event(job_id: str) -> threading.Event:
    with _CANCEL_LOCK:
        ev = _CANCEL_FLAGS.get(job_id)
        if ev is None:
            ev = threading.Event()
            _CANCEL_FLAGS[job_id] = ev
        return ev


def request_job_cancel(job_id: str) -> Optional[dict]:
    ev = _get_cancel_event(job_id)
    ev.set()
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE jobs
                SET status = CASE WHEN status IN ('queued', 'running') THEN 'cancelled' ELSE status END,
                    finished_at = CASE WHEN status IN ('queued', 'running') THEN NOW() ELSE finished_at END,
                    updated_at = NOW()
                WHERE id = %s
                RETURNING id::text AS id, org_id, kind, target_id::text AS target_id,
                          status, total, done, failed, current_label, counts, error,
                          started_at, finished_at
                """,
                (job_id,),
            )
            return cur.fetchone()


def mark_orphaned_jobs_failed() -> None:
    """Mark any queued/running jobs from a previous server process as failed on startup."""
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE jobs
                SET status = 'failed',
                    error = 'Server restarted while job was in progress.',
                    finished_at = NOW(),
                    updated_at = NOW()
                WHERE status IN ('queued', 'running')
                """
            )
            cur.execute(
                """
                UPDATE document_versions
                SET status = 'failed', updated_at = NOW()
                WHERE status = 'processing'
                """
            )
            cur.execute(
                """
                UPDATE documents
                SET status = 'failed', updated_at = NOW()
                WHERE status = 'processing'
                """
            )
            cur.execute(
                """
                UPDATE answers
                SET answer_status = 'NEEDS_REVIEW', updated_at = NOW()
                WHERE answer_status = 'VERIFYING'
                """
            )


def _is_cancelled(job_id: str) -> bool:
    if _get_cancel_event(job_id).is_set():
        return True
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT status FROM jobs WHERE id = %s", (job_id,))
            row = cur.fetchone()
            return bool(row and row["status"] == "cancelled")


def enqueue_questionnaire_job(
    *,
    org_id: str,
    doc_id: str,
    detail_mode: str,
    actor_name: str,
    actor_role: str,
    limit: Optional[int] = None,
    resume_job_id: Optional[str] = None,
    retry_failed_job_id: Optional[str] = None,
    question_runner_hook: Optional[Callable[[dict], None]] = None,
) -> dict:
    """Queue a background questionnaire verification job and return immediately (202)."""
    try:
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id::text AS id
                    FROM jobs
                    WHERE org_id = %s AND kind = 'run_questionnaire' AND status IN ('queued', 'running')
                    LIMIT 1
                    """,
                    (org_id,),
                )
                active = cur.fetchone()
                if active:
                    raise HTTPException(
                        status_code=409,
                        detail=f"Another verification job ({active['id']}) is already running for this workspace.",
                    )

                cur.execute(
                    """
                    SELECT id::text AS id, question_index, question_text
                    FROM answers
                    WHERE org_id = %s AND questionnaire_doc_id = %s
                    ORDER BY question_index ASC
                    """,
                    (org_id, doc_id),
                )
                all_rows = cur.fetchall()
                if not all_rows:
                    raise HTTPException(status_code=404, detail="Questionnaire has no questions.")
                if limit:
                    all_rows = all_rows[:limit]

                already_done_ids: set[str] = set()
                base_counts = {"drafted": 0, "insufficient_evidence": 0, "high_or_critical_risk": 0}
                target_rows = all_rows
                job_id = str(uuid.uuid4())

                if resume_job_id:
                    cur.execute(
                        "SELECT * FROM jobs WHERE id = %s AND org_id = %s AND kind = 'run_questionnaire'",
                        (resume_job_id, org_id),
                    )
                    prev = cur.fetchone()
                    if not prev:
                        raise HTTPException(status_code=404, detail="Job not found.")
                    already_done_ids = set(prev.get("processed_ids") or [])
                    target_rows = [r for r in all_rows if r["id"] not in already_done_ids]
                    job_id = resume_job_id
                    cur.execute(
                        """
                        UPDATE jobs
                        SET status = 'queued', error = NULL, finished_at = NULL,
                            total = %s, done = %s, failed = 0, failed_ids = '[]'::jsonb,
                            current_label = 'Resuming...', updated_at = NOW()
                        WHERE id = %s AND org_id = %s
                        RETURNING id::text AS id, org_id, kind, target_id::text AS target_id,
                                  status, total, done, failed, current_label, counts, error,
                                  detail_mode, started_at, finished_at
                        """,
                        (len(all_rows), len(already_done_ids), job_id, org_id),
                    )
                    job_row = cur.fetchone()
                elif retry_failed_job_id:
                    cur.execute(
                        "SELECT * FROM jobs WHERE id = %s AND org_id = %s AND kind = 'run_questionnaire'",
                        (retry_failed_job_id, org_id),
                    )
                    prev = cur.fetchone()
                    if not prev:
                        raise HTTPException(status_code=404, detail="Job not found.")
                    failed_set = set(prev.get("failed_ids") or [])
                    if not failed_set:
                        raise HTTPException(status_code=400, detail="No failed questions to retry.")
                    already_done_ids = set(prev.get("processed_ids") or [])
                    target_rows = [r for r in all_rows if r["id"] in failed_set]
                    job_id = retry_failed_job_id
                    cur.execute(
                        """
                        UPDATE jobs
                        SET status = 'queued', error = NULL, finished_at = NULL,
                            total = %s, done = %s, failed = 0, failed_ids = '[]'::jsonb,
                            current_label = 'Retrying failed questions...', updated_at = NOW()
                        WHERE id = %s AND org_id = %s
                        RETURNING id::text AS id, org_id, kind, target_id::text AS target_id,
                                  status, total, done, failed, current_label, counts, error,
                                  detail_mode, started_at, finished_at
                        """,
                        (len(already_done_ids) + len(target_rows), len(already_done_ids), job_id, org_id),
                    )
                    job_row = cur.fetchone()
                else:
                    cur.execute(
                        """
                        INSERT INTO jobs (
                            id, org_id, kind, target_id, status, total, done, failed,
                            current_label, counts, detail_mode, created_by
                        )
                        VALUES (%s, %s, 'run_questionnaire', %s, 'queued', %s, 0, 0, 'Queued...', %s::jsonb, %s, %s)
                        RETURNING id::text AS id, org_id, kind, target_id::text AS target_id,
                                  status, total, done, failed, current_label, counts, error,
                                  detail_mode, started_at, finished_at
                        """,
                        (
                            job_id,
                            org_id,
                            doc_id,
                            len(target_rows),
                            json.dumps(base_counts),
                            detail_mode,
                            actor_name,
                        ),
                    )
                    job_row = cur.fetchone()
    except psycopg.errors.UniqueViolation:
        raise HTTPException(
            status_code=409,
            detail="Another verification job is already running for this workspace.",
        )

    _get_cancel_event(job_id).clear()

    def _run_worker() -> None:
        progress_lock = threading.Lock()
        processed_ids = list(already_done_ids)
        failed_ids: list[str] = []
        counts = dict(base_counts)
        done_count = len(already_done_ids)
        failed_count = 0

        try:
            active_passages = get_cached_org_passages(org_id, load_active_org_passages)
            if not active_passages:
                raise RuntimeError("No active knowledge-base passages found. Upload KB documents first.")

            with get_conn() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "UPDATE jobs SET status = 'running', current_label = 'Starting workers...', updated_at = NOW() WHERE id = %s",
                        (job_id,),
                    )

            llm = make_llm_client()
            rate_interval = 0.0 if llm.provider == "mock" else 0.25
            limiter = RateLimiter(rate_interval)

            def _process_one(row: dict) -> tuple[str, dict]:
                if _is_cancelled(job_id):
                    return "cancelled", {}
                limiter.acquire()
                if question_runner_hook is not None:
                    question_runner_hook(row)
                draft_res = draft_answer_for_question(
                    question_text=row["question_text"],
                    active_passages=active_passages,
                    llm_client=llm,
                    org_id=org_id,
                    detail_mode=detail_mode,
                )
                # Short per-question transaction: commit immediately so locks never pile up
                with get_conn() as q_conn:
                    with q_conn.cursor() as q_cur:
                        ver_res = run_verification_and_persist(
                            cur=q_cur,
                            org_id=org_id,
                            answer_id=row["id"],
                            question_text=row["question_text"],
                            text_to_verify=draft_res["draft_text"],
                            base_status=draft_res["answer_status"],
                            top_similarity=draft_res["top_similarity"],
                            retrieved_passages=draft_res["retrieved_passages"],
                            active_passages=active_passages,
                            llm=llm,
                            actor_name=actor_name,
                            actor_role=actor_role,
                            detail_mode=detail_mode,
                            model_info=draft_res["model_info"],
                            gap_task=draft_res.get("gap_task"),
                        )
                return "ok", {
                    "answer_status": draft_res["answer_status"],
                    "risk_level": ver_res["risk"]["risk_level"],
                }

            max_workers = 3 if len(target_rows) > 1 else 1
            with ThreadPoolExecutor(max_workers=max_workers) as pool:
                future_map = {pool.submit(_process_one, row): row for row in target_rows}
                for fut in as_completed(future_map):
                    row = future_map[fut]
                    label = f"Q{row['question_index']}: {row['question_text'][:60]}"
                    try:
                        status_flag, info = fut.result()
                        if status_flag == "cancelled":
                            continue
                        with progress_lock:
                            done_count += 1
                            processed_ids.append(row["id"])
                            if info.get("answer_status") == "INSUFFICIENT_EVIDENCE":
                                counts["insufficient_evidence"] += 1
                            else:
                                counts["drafted"] += 1
                            if info.get("risk_level") in ("HIGH", "CRITICAL"):
                                counts["high_or_critical_risk"] += 1
                    except Exception as exc:
                        with progress_lock:
                            failed_count += 1
                            failed_ids.append(row["id"])
                            err_msg = str(exc)[:300]
                        with get_conn() as err_conn:
                            with err_conn.cursor() as err_cur:
                                err_cur.execute(
                                    "UPDATE jobs SET error = %s, updated_at = NOW() WHERE id = %s",
                                    (f"Q{row['question_index']}: {err_msg}", job_id),
                                )

                    if not _is_cancelled(job_id):
                        with get_conn() as p_conn:
                            with p_conn.cursor() as p_cur:
                                p_cur.execute(
                                    """
                                    UPDATE jobs
                                    SET done = %s, failed = %s, current_label = %s,
                                        counts = %s::jsonb, processed_ids = %s::jsonb,
                                        failed_ids = %s::jsonb, updated_at = NOW()
                                    WHERE id = %s AND status <> 'cancelled'
                                    """,
                                    (
                                        done_count,
                                        failed_count,
                                        label,
                                        json.dumps(counts),
                                        json.dumps(processed_ids),
                                        json.dumps(failed_ids),
                                        job_id,
                                    ),
                                )

            if _is_cancelled(job_id):
                return

            # Final cross-answer consistency pass across the questionnaire
            with get_conn() as c_conn:
                with c_conn.cursor() as c_cur:
                    c_cur.execute(
                        """
                        SELECT id::text AS id, question_index, draft_text, edited_text
                        FROM answers
                        WHERE org_id = %s AND questionnaire_doc_id = %s
                        ORDER BY question_index ASC
                        """,
                        (org_id, doc_id),
                    )
                    all_ans = c_cur.fetchall()
                    conflicts = check_cross_answer_consistency(all_ans)
                    for aid, cflags in conflicts.items():
                        c_cur.execute(
                            "UPDATE answers SET consistency_flags = %s::jsonb WHERE id = %s AND org_id = %s",
                            (json.dumps(cflags), aid, org_id),
                        )
                    counts["consistency_conflicts"] = len(conflicts)
                    c_cur.execute(
                        """
                        UPDATE jobs
                        SET status = 'done',
                            current_label = 'Completed',
                            counts = %s::jsonb,
                            finished_at = NOW(),
                            updated_at = NOW()
                        WHERE id = %s AND status <> 'cancelled'
                        """,
                        (json.dumps(counts), job_id),
                    )
        except Exception as exc:
            with get_conn() as f_conn:
                with f_conn.cursor() as f_cur:
                    f_cur.execute(
                        """
                        UPDATE jobs
                        SET status = 'failed', error = %s, finished_at = NOW(), updated_at = NOW()
                        WHERE id = %s
                        """,
                        (str(exc)[:400], job_id),
                    )
        finally:
            with _CANCEL_LOCK:
                _CANCEL_FLAGS.pop(job_id, None)

    t = threading.Thread(target=_run_worker, name=f"job-{job_id[:8]}", daemon=True)
    t.start()
    return job_row


def enqueue_document_job(
    *,
    org_id: str,
    doc_id: str,
    version_id: str,
    dest_path: Path,
    safe_name: str,
    file_hash: str,
    is_new_version: bool,
    old_version_id: Optional[str],
    doc_title: str,
    new_ver_num: int,
    actor_name: str,
    actor_role: str,
) -> dict:
    """Queue background parsing, embedding, and diffing for a KB document upload/re-upload."""
    job_id = str(uuid.uuid4())
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO jobs (
                    id, org_id, kind, target_id, status, total, done, failed,
                    current_label, counts, created_by
                )
                VALUES (%s, %s, 'process_document', %s, 'queued', 1, 0, 0, %s, '{}'::jsonb, %s)
                RETURNING id::text AS id, org_id, kind, target_id::text AS target_id,
                          status, total, done, failed, current_label, counts, error,
                          started_at, finished_at
                """,
                (job_id, org_id, doc_id, f"Processing {safe_name}...", actor_name),
            )
            job_row = cur.fetchone()

    def _run_doc_worker() -> None:
        try:
            with get_conn() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "UPDATE jobs SET status = 'running', current_label = %s, updated_at = NOW() WHERE id = %s",
                        (f"Parsing & embedding {safe_name}...", job_id),
                    )

            parsed = parse_knowledge_document(dest_path)
            vectors = embed_texts([f"{p.page_or_section}\n{p.text}" for p in parsed.passages])

            affected_answers: list[dict] = []
            diff: dict = {}

            with get_conn() as conn:
                with conn.cursor() as cur:
                    if is_new_version and old_version_id:
                        cur.execute(
                            """
                            SELECT id::text AS id, passage_index, page_or_section, text, text_hash, embedding
                            FROM passages
                            WHERE document_version_id = %s AND org_id = %s
                            ORDER BY passage_index ASC
                            """,
                            (old_version_id, org_id),
                        )
                        old_passages = cur.fetchall()
                        new_passages_for_diff = [
                            {
                                "passage_index": p.passage_index,
                                "page_or_section": p.page_or_section,
                                "text": p.text,
                                "text_hash": p.text_hash,
                                "embedding": vec,
                            }
                            for p, vec in zip(parsed.passages, vectors)
                        ]
                        diff = diff_document_passages(old_passages, new_passages_for_diff)
                        cur.execute(
                            "UPDATE document_versions SET status = 'superseded', updated_at = NOW() WHERE id = %s AND org_id = %s",
                            (old_version_id, org_id),
                        )
                        cur.execute(
                            "UPDATE passages SET is_active = FALSE, updated_at = NOW() WHERE document_version_id = %s AND org_id = %s",
                            (old_version_id, org_id),
                        )

                    cur.execute(
                        """
                        UPDATE document_versions
                        SET status = 'active',
                            effective_date = %s,
                            expiry_date = %s,
                            validity_period = %s,
                            scope_tag = %s,
                            diff_summary = %s::jsonb,
                            updated_at = NOW()
                        WHERE id = %s AND org_id = %s
                        """,
                        (
                            parsed.effective_date,
                            parsed.expiry_date,
                            parsed.validity_period,
                            parsed.scope_tag,
                            json.dumps(diff),
                            version_id,
                            org_id,
                        ),
                    )
                    cur.execute(
                        """
                        UPDATE documents
                        SET current_version_id = %s, status = 'active', updated_at = NOW()
                        WHERE id = %s AND org_id = %s
                        """,
                        (version_id, doc_id, org_id),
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
                                org_id,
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

                    if is_new_version and diff.get("affected_old_passage_ids"):
                        cur.execute(
                            """
                            SELECT DISTINCT a.id::text AS id, a.question_index, a.question_text, a.answer_status
                            FROM claim_evidence ce
                            JOIN claims c ON c.id = ce.claim_id
                            JOIN answers a ON a.id = c.answer_id
                            WHERE ce.org_id = %s AND ce.passage_id::text = ANY(%s)
                            """,
                            (org_id, diff["affected_old_passage_ids"]),
                        )
                        affected_answers = cur.fetchall()
                        for ans in affected_answers:
                            cur.execute(
                                "UPDATE answers SET validity_status = 'STALE_SOURCE_CHANGED', updated_at = NOW() WHERE id = %s AND org_id = %s",
                                (ans["id"], org_id),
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
                                    org_id,
                                    ans["id"],
                                    f"Revalidate Q{ans['question_index']}: source '{doc_title}' updated to v{new_ver_num}",
                                    f"Supporting passage(s) in '{doc_title}' changed in v{new_ver_num}. Revalidate answer before reuse or export.",
                                ),
                            )
                            cur.execute(
                                """
                                INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
                                VALUES (%s, 'answer', %s, 'SOURCE_CHANGED_INVALIDATED', %s, %s, %s::jsonb)
                                """,
                                (
                                    org_id,
                                    ans["id"],
                                    actor_name,
                                    actor_role,
                                    json.dumps(
                                        {
                                            "document_id": doc_id,
                                            "new_version_id": version_id,
                                            "version_number": new_ver_num,
                                            "previous_answer_status": ans["answer_status"],
                                        }
                                    ),
                                ),
                            )

                    cur.execute(
                        """
                        INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor, actor_role, payload)
                        VALUES (%s, 'document', %s, %s, %s, %s, %s::jsonb)
                        """,
                        (
                            org_id,
                            doc_id,
                            "DOCUMENT_VERSION_UPLOADED" if is_new_version else "DOCUMENT_UPLOADED",
                            actor_name,
                            actor_role,
                            json.dumps(
                                {
                                    "version_number": new_ver_num,
                                    "filename": safe_name,
                                    "passages": len(parsed.passages),
                                    "injection_warnings": sum(
                                        1 for p in parsed.passages if p.contains_injection_warning
                                    ),
                                    "affected_answers_count": len(affected_answers),
                                }
                            ),
                        ),
                    )
                    cur.execute(
                        """
                        UPDATE jobs
                        SET status = 'done', done = 1, current_label = 'Active',
                            counts = %s::jsonb, finished_at = NOW(), updated_at = NOW()
                        WHERE id = %s
                        """,
                        (
                            json.dumps(
                                {
                                    "passages": len(parsed.passages),
                                    "injection_warnings": sum(
                                        1 for p in parsed.passages if p.contains_injection_warning
                                    ),
                                    "affected_answers_count": len(affected_answers),
                                    "diff": {
                                        k: diff.get(k)
                                        for k in ("unchanged_count", "modified_count", "removed_count", "added_count")
                                        if k in diff
                                    },
                                }
                            ),
                            job_id,
                        ),
                    )
            invalidate_org_cache(org_id)
        except Exception as exc:
            with get_conn() as f_conn:
                with f_conn.cursor() as f_cur:
                    f_cur.execute(
                        "UPDATE document_versions SET status = 'failed', updated_at = NOW() WHERE id = %s",
                        (version_id,),
                    )
                    f_cur.execute(
                        "UPDATE documents SET status = 'failed', updated_at = NOW() WHERE id = %s AND current_version_id IS NULL",
                        (doc_id,),
                    )
                    f_cur.execute(
                        "UPDATE jobs SET status = 'failed', failed = 1, error = %s, finished_at = NOW(), updated_at = NOW() WHERE id = %s",
                        (str(exc)[:400], job_id),
                    )

    t = threading.Thread(target=_run_doc_worker, name=f"doc-{job_id[:8]}", daemon=True)
    t.start()
    return job_row


def enqueue_verify_answer_job(
    *,
    org_id: str,
    answer_id: str,
    question_text: str,
    edited_text: str,
    top_similarity: float,
    detail_mode: str,
    model_info: dict,
    actor_name: str,
    actor_role: str,
    attest_without_evidence: bool = False,
    attestation_reason: Optional[str] = None,
    verify_hook: Optional[Callable[[], None]] = None,
) -> dict:
    """Persist an answer edit immediately in caller transaction; run verification async."""
    job_id = str(uuid.uuid4())
    label = f"Verifying: {question_text[:60]}"
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO jobs (
                    id, org_id, kind, target_id, status, total, done, failed,
                    current_label, detail_mode, created_by
                )
                VALUES (%s, %s, 'verify_answer', %s, 'queued', 1, 0, 0, %s, %s, %s)
                RETURNING id::text AS id, org_id, kind, target_id::text AS target_id,
                          status, total, done, failed, current_label, counts, error,
                          detail_mode, started_at, finished_at
                """,
                (job_id, org_id, answer_id, label, detail_mode, actor_name),
            )
            job_row = cur.fetchone()

    def _verify_worker() -> None:
        try:
            with get_conn() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "UPDATE jobs SET status = 'running', updated_at = NOW() WHERE id = %s",
                        (job_id,),
                    )

            if verify_hook is not None:
                verify_hook()

            active_passages = get_cached_org_passages(org_id, load_active_org_passages)
            retrieved = cosine_top_k(
                embed_query(question_text), active_passages, top_k=4, min_score=0.0
            )
            llm = make_llm_client()

            with get_conn() as conn:
                with conn.cursor() as cur:
                    # Skip persisting if a newer edit/verification job superseded this one
                    cur.execute(
                        """
                        SELECT id::text AS id FROM jobs
                        WHERE org_id = %s AND kind = 'verify_answer' AND target_id = %s
                        ORDER BY started_at DESC
                        LIMIT 1
                        """,
                        (org_id, answer_id),
                    )
                    latest_job = cur.fetchone()
                    if latest_job and latest_job["id"] != job_id:
                        cur.execute(
                            """
                            UPDATE jobs
                            SET status = 'done', done = 1, current_label = 'Superseded',
                                counts = %s::jsonb, finished_at = NOW(), updated_at = NOW()
                            WHERE id = %s
                            """,
                            (json.dumps({"superseded": True}), job_id),
                        )
                        return

                    ver_res = run_verification_and_persist(
                        cur=cur,
                        org_id=org_id,
                        answer_id=answer_id,
                        question_text=question_text,
                        text_to_verify=edited_text,
                        base_status="DRAFTED",
                        top_similarity=top_similarity,
                        retrieved_passages=retrieved,
                        active_passages=active_passages,
                        llm=llm,
                        actor_name=actor_name,
                        actor_role=actor_role,
                        detail_mode=detail_mode,
                        model_info=model_info,
                        is_human_edit=True,
                        attest_without_evidence=attest_without_evidence,
                        attestation_reason=attestation_reason,
                    )
                    cur.execute(
                        """
                        UPDATE jobs
                        SET status = 'done', done = 1, current_label = %s,
                            counts = %s::jsonb, finished_at = NOW(), updated_at = NOW()
                        WHERE id = %s
                        """,
                        (
                            ver_res["status"],
                            json.dumps(
                                {
                                    "answer_status": ver_res["status"],
                                    "risk_level": ver_res["risk"]["risk_level"],
                                    "attestation_info": ver_res.get("attestation_info") or {},
                                }
                            ),
                            job_id,
                        ),
                    )
        except Exception as exc:
            err_msg = str(exc)[:400]
            with get_conn() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE answers
                        SET answer_status = 'NEEDS_REVIEW', updated_at = NOW()
                        WHERE id = %s AND org_id = %s AND answer_status = 'VERIFYING'
                        """,
                        (answer_id, org_id),
                    )
                    cur.execute(
                        """
                        UPDATE jobs
                        SET status = 'failed', failed = 1, error = %s,
                            finished_at = NOW(), updated_at = NOW()
                        WHERE id = %s
                        """,
                        (err_msg, job_id),
                    )

    t = threading.Thread(target=_verify_worker, name=f"ver-{job_id[:8]}", daemon=True)
    t.start()
    return job_row

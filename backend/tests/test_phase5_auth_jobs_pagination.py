"""Phase 5 Tests: Real scrypt+HMAC Auth, RBAC, Org Isolation, Background Jobs, and Slim Pagination."""

from datetime import datetime, timezone
import os
import threading
import time
import unittest
from unittest.mock import patch
import uuid

os.environ["EMBEDDING_BACKEND"] = "hash_test"
os.environ["LLM_PROVIDER"] = "mock"
os.environ["AUDITOR_BACKEND"] = "mock"
os.environ["AUTH_SECRET"] = "pytest-deterministic-auth-secret-key-2026"
os.environ["PROOFGUARD_TEST_MODE"] = "1"

from fastapi import HTTPException
import psycopg

from app.auth import (
    clear_login_failures,
    create_access_token,
    get_client_ip,
    hash_password,
    invalidate_user_cache,
    is_login_rate_limited,
    record_login_failure,
    reset_rate_limiter,
    run_dummy_scrypt,
    verify_access_token,
    verify_password,
)
from app.config import settings
from app.embeddings import _ORG_INDEX_CACHE, invalidate_org_cache
from app.jobs import (
    RateLimiter,
    enqueue_document_job,
    enqueue_questionnaire_job,
    enqueue_verify_answer_job,
    mark_orphaned_jobs_failed,
    request_job_cancel,
)
from app.main import (
    create_task,
    create_user,
    delete_user,
    edit_answer,
    export_audit_csv,
    export_questionnaire_excel,
    get_answer_detail,
    get_me,
    get_summary,
    list_claims,
    list_commitments,
    list_questionnaire_answers,
    list_users,
    login,
    reset_demo_workspace,
    review_answer,
    run_questionnaire_pipeline,
    simulate_impact,
    update_task,
    update_user,
)
from app.models import (
    AnswerEditRequest,
    AnswerReviewRequest,
    CreateUserRequest,
    LoginRequest,
    TaskCreateRequest,
    TaskUpdateRequest,
    UpdateUserRequest,
    WhatIfRequest,
)
from app.security import RequestContext, get_request_context, require_admin


class _DummyClient:
    host = "127.0.0.1"


class _DummyRequest:
    client = _DummyClient()
    headers = {}


class _FakeDB:
    """Minimal thread-safe in-memory Postgres cursor emulator for offline route & job tests."""

    def __init__(self):
        self.users: dict[str, dict] = {}
        self.documents: dict[str, dict] = {}
        self.document_versions: dict[str, dict] = {}
        self.passages: list[dict] = []
        self.answers: dict[str, dict] = {}
        self.claims: dict[str, dict] = {}
        self.tasks: dict[str, dict] = {}
        self.jobs: dict[str, dict] = {}
        self.audit_log: list[dict] = []
        self.llm_cache: dict[tuple[str, str], str] = {}
        self.job_lock = threading.Lock()

    def cursor(self):
        return _FakeCursor(self)

    def commit(self):
        pass

    def rollback(self):
        pass

    def close(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


class _FakeCursor:
    def __init__(self, db: _FakeDB):
        self.db = db
        self._results = []
        self._idx = 0

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False

    def execute(self, sql: str, params=()):
        s = " ".join(sql.split())
        self._results = []
        self._idx = 0

        if "FROM users WHERE LOWER(email)" in s:
            email = params[0].lower()
            for u in self.db.users.values():
                if u["email"].lower() == email:
                    self._results = [dict(u)]
                    break
        elif "SELECT is_active, role, org_id FROM users WHERE id" in s:
            u = self.db.users.get(params[0])
            self._results = [{"is_active": u["is_active"], "role": u["role"], "org_id": u["org_id"]}] if u else []
        elif s.startswith("SELECT id::text AS id, org_id, email, name, role, is_active FROM users WHERE id = %s AND org_id = %s"):
            uid, org = params
            u = self.db.users.get(uid)
            self._results = [dict(u)] if (u and u["org_id"] == org) else []
        elif s.startswith("DELETE FROM users WHERE id = %s AND org_id = %s"):
            uid, org = params
            u = self.db.users.get(uid)
            if u and u["org_id"] == org:
                del self.db.users[uid]
        elif s.startswith("SELECT id::text AS id, org_id, email, name, role, is_active"):
            org = params[0]
            self._results = [dict(u) for u in self.db.users.values() if u["org_id"] == org]
        elif "INSERT INTO users" in s:
            uid = str(uuid.uuid4())
            org_id, email, name, role, pw_hash = params
            row = {
                "id": uid, "org_id": org_id, "email": email, "name": name,
                "role": role, "password_hash": pw_hash, "is_active": True,
                "created_at": datetime.now(timezone.utc),
            }
            self.db.users[uid] = row
            self._results = [dict(row)]
        elif s.startswith("SELECT id::text AS id, org_id, email, role, is_active FROM users WHERE id") or s.startswith("SELECT id::text AS id, org_id, role, is_active FROM users WHERE id"):
            uid, org = params
            u = self.db.users.get(uid)
            self._results = [dict(u)] if (u and u["org_id"] == org) else []
        elif s.startswith("SELECT COUNT(*) AS cnt FROM users WHERE org_id = 'demo'"):
            cnt = sum(1 for u in self.db.users.values() if u["org_id"] == "demo")
            self._results = [{"cnt": cnt}]
        elif "COUNT(*) FILTER (WHERE started_at >=" in s and "WHERE org_id = 'demo'" in s:
            demo_runs = [j for j in self.db.jobs.values() if j["org_id"] == "demo" and j["kind"] == "run_questionnaire"]
            now = datetime.now(timezone.utc)
            since_last = min(((now - j["started_at"]).total_seconds() for j in demo_runs), default=None)
            self._results = [{"daily_runs": len(demo_runs), "since_last_sec": since_last}]
        elif s.startswith("SELECT COUNT(*) AS cnt FROM users WHERE org_id = %s AND role = 'admin'"):
            org, exclude_uid = params
            cnt = sum(
                1 for u in self.db.users.values()
                if u["org_id"] == org and u["role"] == "admin" and u["is_active"] and u["id"] != exclude_uid
            )
            self._results = [{"cnt": cnt}]
        elif s.startswith("UPDATE users SET is_active"):
            is_act, role, name, uid, org = params
            u = self.db.users.get(uid)
            if u and u["org_id"] == org:
                u["is_active"] = is_act
                u["role"] = role
                if name is not None:
                    u["name"] = name
                self._results = [dict(u)]
        elif "FROM jobs WHERE org_id = %s AND kind = 'run_questionnaire' AND status IN ('queued', 'running')" in s:
            org = params[0]
            self._results = [
                {"id": j["id"]} for j in self.db.jobs.values()
                if j["org_id"] == org and j["kind"] == "run_questionnaire" and j["status"] in ("queued", "running")
            ][:1]
        elif "SELECT id::text AS id, question_index, question_text FROM answers" in s:
            org, doc_id = params
            rows = [
                {"id": a["id"], "question_index": a["question_index"], "question_text": a["question_text"]}
                for a in self.db.answers.values()
                if a["org_id"] == org and a["questionnaire_doc_id"] == doc_id
            ]
            rows.sort(key=lambda r: r["question_index"])
            self._results = rows
        elif s.startswith("INSERT INTO jobs"):
            import json as _json
            if "'run_questionnaire'" in s:
                jid, org, target_id, total, counts_json, detail_mode, actor = params
                kind = "run_questionnaire"
                label = "Queued..."
                with self.db.job_lock:
                    conflict = any(
                        j["org_id"] == org and j["kind"] == "run_questionnaire" and j["status"] in ("queued", "running")
                        for j in self.db.jobs.values()
                    )
                    if conflict:
                        raise psycopg.errors.UniqueViolation("duplicate key value violates unique constraint uq_jobs_active_run_per_org")
            elif "'verify_answer'" in s:
                jid, org, target_id, label, detail_mode, actor = params
                total = 1
                counts_json = "{}"
                kind = "verify_answer"
            else:
                jid, org, target_id, label, actor = params
                total = 1
                counts_json = "{}"
                detail_mode = "concise"
                kind = "process_document"
            row = {
                "id": jid, "org_id": org, "kind": kind, "target_id": target_id,
                "status": "queued", "total": total, "done": 0, "failed": 0,
                "current_label": label, "counts": _json.loads(counts_json),
                "error": None, "processed_ids": [], "failed_ids": [],
                "detail_mode": detail_mode, "started_at": datetime.now(timezone.utc),
                "finished_at": None,
            }
            self.db.jobs[jid] = row
            self._results = [dict(row)]
        elif "SELECT * FROM jobs WHERE id = %s AND org_id = %s" in s:
            jid, org = params
            j = self.db.jobs.get(jid)
            self._results = [dict(j)] if (j and j["org_id"] == org) else []
        elif s.startswith("UPDATE jobs SET status = 'queued'"):
            import json as _json
            total, done, jid, org = params
            j = self.db.jobs.get(jid)
            if j and j["org_id"] == org:
                j.update({"status": "queued", "error": None, "finished_at": None, "total": total, "done": done, "failed": 0, "failed_ids": []})
                self._results = [dict(j)]
        elif s.startswith("UPDATE jobs SET status = 'running'"):
            jid = params[-1]
            if jid in self.db.jobs:
                self.db.jobs[jid]["status"] = "running"
                self.db.jobs[jid]["current_label"] = params[0] if len(params) > 1 else "Starting workers..."
        elif s.startswith("UPDATE jobs SET status = CASE WHEN status"):
            jid = params[0]
            j = self.db.jobs.get(jid)
            if j:
                if j["status"] in ("queued", "running"):
                    j["status"] = "cancelled"
                    j["finished_at"] = datetime.now(timezone.utc)
                self._results = [dict(j)]
        elif s.startswith("UPDATE jobs SET status = 'failed', error = 'Server restarted"):
            for j in self.db.jobs.values():
                if j["status"] in ("queued", "running"):
                    j["status"] = "failed"
                    j["error"] = "Server restarted while job was in progress."
        elif s.startswith("UPDATE jobs SET done = %s"):
            import json as _json
            done, failed, label, counts_j, proc_j, fail_j, jid = params
            j = self.db.jobs.get(jid)
            if j and j["status"] != "cancelled":
                j.update({
                    "done": done, "failed": failed, "current_label": label,
                    "counts": _json.loads(counts_j),
                    "processed_ids": _json.loads(proc_j),
                    "failed_ids": _json.loads(fail_j),
                })
        elif "SELECT id::text AS id FROM jobs WHERE org_id = %s AND kind = 'verify_answer' AND target_id = %s" in s:
            org, tid = params
            matching = [
                j for j in self.db.jobs.values()
                if j["org_id"] == org and j["kind"] == "verify_answer" and j["target_id"] == tid
            ]
            matching.sort(key=lambda j: j["started_at"], reverse=True)
            self._results = [{"id": matching[0]["id"]}] if matching else []
        elif s.startswith("UPDATE jobs SET status = 'done'"):
            import json as _json
            if "current_label = 'Superseded'" in s:
                counts_j, jid = params
                j = self.db.jobs.get(jid)
                if j:
                    j["status"] = "done"
                    j["done"] = 1
                    j["current_label"] = "Superseded"
                    j["counts"] = _json.loads(counts_j)
                    j["finished_at"] = datetime.now(timezone.utc)
            elif "done = 1, current_label = %s" in s:
                label, counts_j, jid = params
                j = self.db.jobs.get(jid)
                if j:
                    j["status"] = "done"
                    j["done"] = 1
                    j["current_label"] = label
                    j["counts"] = _json.loads(counts_j)
                    j["finished_at"] = datetime.now(timezone.utc)
            elif "done = 1, current_label = 'Active'" in s:
                counts_j, jid = params
                j = self.db.jobs.get(jid)
                if j:
                    j["status"] = "done"
                    j["done"] = 1
                    j["counts"] = _json.loads(counts_j)
                    j["finished_at"] = datetime.now(timezone.utc)
            else:
                counts_j, jid = params
                j = self.db.jobs.get(jid)
                if j and j["status"] != "cancelled":
                    j["status"] = "done"
                    j["counts"] = _json.loads(counts_j)
                    j["current_label"] = "Completed"
                    j["finished_at"] = datetime.now(timezone.utc)
        elif s.startswith("UPDATE jobs SET status = 'failed', failed = 1"):
            err, jid = params
            j = self.db.jobs.get(jid)
            if j:
                j["status"] = "failed"
                j["failed"] = 1
                j["error"] = err
                j["finished_at"] = datetime.now(timezone.utc)
        elif s.startswith("UPDATE jobs SET status = 'failed', error = %s"):
            err, jid = params
            j = self.db.jobs.get(jid)
            if j:
                j["status"] = "failed"
                j["error"] = err
        elif s.startswith("UPDATE jobs SET error = %s"):
            err, jid = params
            if jid in self.db.jobs:
                self.db.jobs[jid]["error"] = err
        elif "SELECT status FROM jobs WHERE id = %s" in s:
            j = self.db.jobs.get(params[0])
            self._results = [{"status": j["status"]}] if j else []
        elif s.startswith("SELECT * FROM answers WHERE id = %s AND org_id = %s"):
            aid, org = params
            a = self.db.answers.get(aid)
            self._results = [dict(a)] if (a and a["org_id"] == org) else []
        elif "SELECT DISTINCT sheet_name FROM answers" in s:
            self._results = [{"sheet_name": "S1"}]
        elif "SELECT COUNT(*) AS filtered_total" in s:
            org, doc_id = params[0], params[1]
            all_a = [a for a in self.db.answers.values() if a["org_id"] == org and a["questionnaire_doc_id"] == doc_id]
            self._results = [{"filtered_total": len(all_a), "all_total": len(all_a), "reviewed_count": 0}]
        elif "a_stats.total_questions" in s:
            self._results = [{
                "total_questions": len(self.db.answers), "questions_answered": len(self.db.answers),
                "approved_questions": 0, "needs_review": 0, "insufficient_evidence": 0,
                "answers_affected_by_changes": 0, "risk_low": len(self.db.answers),
                "risk_medium": 0, "risk_high": 0, "risk_critical": 0,
                "unsupported_claims": 0, "expired_evidence": 0, "high_risk_commitments": 0,
                "pending_tasks": 0, "unassigned_tasks": 0, "kb_documents": len(self.db.documents),
                "running_jobs": 0, "failed_jobs": 0,
            }]
        elif "FROM answers a WHERE a.org_id = %s" in s:
            org, doc_id = params[0], params[1]
            limit = params[-2] if isinstance(params[-2], int) else 50
            offset = params[-1] if isinstance(params[-1], int) else 0
            items = [
                {
                    "id": a["id"], "question_index": a["question_index"], "sheet_name": "S1",
                    "row_index": a["question_index"] + 1, "question_text": a["question_text"],
                    "detail_mode": "concise", "answer_status": a["answer_status"],
                    "validity_status": "CURRENT", "risk_level": a["risk_level"],
                    "auditor_verdict": "PASSED", "has_edit": False,
                    "commitment_count": 0, "consistency_count": 0,
                    "updated_at": datetime.now(timezone.utc),
                }
                for a in self.db.answers.values()
                if a["org_id"] == org and a["questionnaire_doc_id"] == doc_id
            ]
            items.sort(key=lambda x: x["question_index"])
            self._results = items[offset : offset + limit]
        elif s.startswith("SELECT id::text AS id, question_index, draft_text, edited_text FROM answers"):
            org, doc_id = params
            self._results = [
                {"id": a["id"], "question_index": a["question_index"], "draft_text": a.get("draft_text"), "edited_text": None}
                for a in self.db.answers.values()
                if a["org_id"] == org and a["questionnaire_doc_id"] == doc_id
            ]
        elif s.startswith("DELETE FROM claims"):
            aid, org = params
            self.db.claims = {
                cid: c for cid, c in self.db.claims.items()
                if not (c["answer_id"] == aid and c["org_id"] == org)
            }
        elif s.startswith("INSERT INTO claims"):
            cid, org, aid, idx, ctext, st, scope, rat, is_c, cdet = params
            self.db.claims[cid] = {
                "id": cid, "org_id": org, "answer_id": aid, "claim_index": idx,
                "claim_text": ctext, "status": st, "applicable_scope": scope, "rationale": rat,
            }
        elif s.startswith("SELECT status FROM claims WHERE answer_id = %s AND org_id = %s"):
            aid, org = params
            self._results = [
                {"status": c["status"]} for c in self.db.claims.values()
                if c["answer_id"] == aid and c["org_id"] == org
            ]
        elif s.startswith("SELECT c.id::text AS claim_id"):
            aid, org = params
            self._results = [
                {"claim_id": c["id"], "claim_text": c["claim_text"], "claim_status": c["status"]}
                for c in self.db.claims.values()
                if c["answer_id"] == aid and c["org_id"] == org
            ]
        elif s.startswith("INSERT INTO approvals"):
            ap_id = str(uuid.uuid4())
            self._results = [{"id": ap_id, "created_at": datetime.now(timezone.utc)}]
        elif s.startswith("INSERT INTO claim_evidence"):
            pass
        elif s.startswith("SELECT id::text AS id, question_text, detail_mode, sub_scores, model_info FROM answers"):
            aid, org = params
            a = self.db.answers.get(aid)
            if a and a["org_id"] == org:
                self._results = [{
                    "id": aid,
                    "question_text": a["question_text"],
                    "detail_mode": a.get("detail_mode", "concise"),
                    "sub_scores": a.get("sub_scores", {}),
                    "model_info": a.get("model_info", {}),
                }]
        elif s.startswith("UPDATE answers SET edited_text = %s, detail_mode = %s, answer_status = 'VERIFYING'"):
            import json as _json
            edited, dmode, att_json, aid, org = params
            a = self.db.answers.get(aid)
            if a and a["org_id"] == org:
                a["edited_text"] = edited
                a["detail_mode"] = dmode
                a["answer_status"] = "VERIFYING"
                a["risk_level"] = "MEDIUM"
                a["auditor_verdict"] = None
                a["commitment_flags"] = []
                a["attestation_info"] = _json.loads(att_json)
        elif s.startswith("UPDATE answers SET edited_text = %s, answer_status = %s"):
            import json as _json
            edited, status, risk_level, _sub, _rexp, av, _af, cf_json, att_json, aid, org = params
            a = self.db.answers.get(aid)
            if a and a["org_id"] == org:
                a["edited_text"] = edited
                a["answer_status"] = status
                a["risk_level"] = risk_level
                a["auditor_verdict"] = av
                a["commitment_flags"] = _json.loads(cf_json)
                a["attestation_info"] = _json.loads(att_json)
        elif s.startswith("UPDATE answers SET answer_status = %s, updated_at = NOW() WHERE id = %s AND org_id = %s"):
            st, aid, org = params
            a = self.db.answers.get(aid)
            if a and a["org_id"] == org:
                a["answer_status"] = st
        elif s.startswith("UPDATE answers SET answer_status = 'NEEDS_REVIEW'") and "WHERE id = %s" in s:
            aid, org = params
            a = self.db.answers.get(aid)
            if a and a["org_id"] == org and a.get("answer_status") == "VERIFYING":
                a["answer_status"] = "NEEDS_REVIEW"
        elif s.startswith("UPDATE answers SET answer_status = 'NEEDS_REVIEW'"):
            for a in self.db.answers.values():
                if a.get("answer_status") == "VERIFYING":
                    a["answer_status"] = "NEEDS_REVIEW"
        elif s.startswith("SELECT 1 FROM passages WHERE id = %s"):
            self._results = [{"?column?": 1}]
        elif s.startswith("UPDATE answers SET detail_mode"):
            aid, org = params[-2], params[-1]
            if aid in self.db.answers and self.db.answers[aid]["org_id"] == org:
                self.db.answers[aid]["draft_text"] = params[1]
                self.db.answers[aid]["answer_status"] = params[2]
                self.db.answers[aid]["risk_level"] = params[3]
        elif s.startswith("INSERT INTO audit_log"):
            import json as _json
            now = datetime.now(timezone.utc)
            entry = {"sql": s, "params": params, "created_at": now}
            if "'SIMULATION_SAVED'" in s:
                org_id, sim_id, actor, actor_role, payload_json = params
                entry.update({
                    "org_id": org_id, "entity_type": "simulation", "entity_id": sim_id,
                    "action": "SIMULATION_SAVED", "actor": actor, "actor_role": actor_role,
                    "payload": _json.loads(payload_json),
                })
                self._results = [{"created_at": now}]
            elif "'SIMULATION_DELETED'" in s:
                org_id, sim_id, actor, actor_role = params
                entry.update({
                    "org_id": org_id, "entity_type": "simulation", "entity_id": sim_id,
                    "action": "SIMULATION_DELETED", "actor": actor, "actor_role": actor_role,
                    "payload": {},
                })
            self.db.audit_log.append(entry)
        elif "FROM audit_log" in s and "entity_type = 'simulation'" in s and "action = 'SIMULATION_SAVED'" in s:
            org = params[0]
            deleted_ids = {
                e.get("entity_id") for e in self.db.audit_log
                if e.get("org_id") == org and e.get("entity_type") == "simulation" and e.get("action") == "SIMULATION_DELETED"
            }
            saved = [
                {
                    "id": e["entity_id"],
                    "actor": e["actor"],
                    "payload": e["payload"],
                    "created_at": e["created_at"],
                }
                for e in reversed(self.db.audit_log)
                if e.get("org_id") == org and e.get("entity_type") == "simulation"
                and e.get("action") == "SIMULATION_SAVED" and e.get("entity_id") not in deleted_ids
            ]
            self._results = saved[:25]
        elif "FROM documents d LEFT JOIN document_versions dv" in s:
            self._results = []
        elif "FROM documents d LEFT JOIN answers a" in s:
            org = params[0]
            self._results = [
                {
                    "id": did, "title": d.get("title", "Q"), "filename": d.get("filename", "q.xlsx"),
                    "created_at": datetime.now(timezone.utc), "total_questions": 1,
                    "approved_count": 0, "needs_review_count": 0, "insufficient_count": 0,
                    "drafted_count": 1, "rejected_count": 0,
                }
                for did, d in self.db.documents.items() if d.get("org_id") == org
            ]
        elif "SELECT * FROM answers WHERE org_id = %s AND questionnaire_doc_id = %s" in s:
            org, doc_id = params
            self._results = [
                dict(a) for a in self.db.answers.values()
                if a.get("org_id") == org and a.get("questionnaire_doc_id") == doc_id
            ]
        elif "FROM claims c LEFT JOIN claim_evidence" in s and "c.answer_id::text = ANY" in s:
            self._results = []
        elif "SELECT status, COUNT(*) AS cnt FROM claims" in s:
            org = params[0]
            counts = {}
            for c in self.db.claims.values():
                if c.get("org_id") == org:
                    counts[c["status"]] = counts.get(c["status"], 0) + 1
            self._results = [{"status": k, "cnt": v} for k, v in counts.items()]
        elif "SELECT answer_status, COUNT(*) AS cnt FROM answers" in s:
            org = params[0]
            counts = {}
            for a in self.db.answers.values():
                if a.get("org_id") == org:
                    counts[a["answer_status"]] = counts.get(a["answer_status"], 0) + 1
            self._results = [{"answer_status": k, "cnt": v} for k, v in counts.items()]
        elif "SELECT sheet_name, risk_level, COUNT(*) AS cnt FROM answers" in s:
            self._results = []
        elif "FROM approvals WHERE org_id = %s AND created_at >=" in s:
            self._results = []
        elif "COALESCE(commitment_details->>'commitment_type'" in s:
            self._results = []
        elif "SELECT status, priority, COUNT(*) AS cnt FROM tasks" in s:
            self._results = []
        elif "JOIN document_versions dv ON dv.id = d.current_version_id" in s and "ORDER BY dv.expiry_date" in s:
            self._results = []
        elif "FROM approvals WHERE org_id = %s AND answer_id::text = ANY" in s:
            self._results = []
        elif "FROM tasks WHERE org_id = %s AND answer_id::text = ANY" in s:
            self._results = []
        elif "FROM audit_log" in s and "entity_type = 'answer'" in s:
            self._results = []
        elif "FROM audit_log" in s and "entity_type = 'document'" in s:
            self._results = []
        elif s.startswith("INSERT INTO tasks"):
            tid = str(uuid.uuid4())
            self.db.tasks[tid] = {"id": tid, "org_id": params[0], "status": "OPEN", "title": params[2] if len(params) > 2 else "Task"}
            self._results = [{"id": tid, "answer_id": params[1], "task_type": "EVIDENCE_GAP", "title": "Need SOC 2", "missing_evidence": "Upload SOC 2", "suggested_owner_dept": "Security", "priority": "HIGH", "status": "OPEN", "created_at": datetime.now(timezone.utc)}]
        elif "SELECT response_text FROM llm_cache" in s:
            pass
        elif "SELECT cache_key, response_text FROM llm_cache" in s:
            self._results = []
        elif s.startswith("INSERT INTO llm_cache"):
            pass
        elif "FROM tasks t" in s or "UPDATE tasks" in s:
            pass
        elif "SELECT id::text AS id FROM answers WHERE id = %s AND org_id = %s" in s:
            aid, org = params
            a = self.db.answers.get(aid)
            self._results = [{"id": aid}] if (a and a["org_id"] == org) else []
        elif s.startswith("SELECT (SELECT COUNT(*) FROM answers"):
            org = params[0]
            self._results = [{
                "needs_review": 0, "stale_answers": 0, "unsupported_claims": 0,
                "expired_evidence": 0, "commitments": 0,
                "open_tasks": sum(1 for t in self.db.tasks.values() if t["org_id"] == org),
                "unassigned_tasks": 0, "failed_jobs": 0,
            }]
        elif "FROM jobs WHERE org_id = %s AND status IN ('queued', 'running')" in s:
            self._results = []
        elif "UPDATE document_versions" in s or "UPDATE documents" in s:
            pass
        elif "INSERT INTO passages" in s:
            self.db.passages.append({"org_id": params[0], "text": params[4]})
        elif "FROM passages p JOIN document_versions" in s:
            org = params[0]
            self._results = [
                {
                    "id": "p-aes", "document_version_id": "v1", "document_id": "d1",
                    "doc_title": "Encryption Standard", "doc_category": "policy",
                    "page_or_section": "Section 2",
                    "text": "Production databases are encrypted at rest with AES-256 and keys are rotated every 90 days.",
                    "text_hash": "h1", "embedding": None, "scope_tag": "Production databases only",
                    "evidence_date": None, "expiry_date": None, "validity_period": None,
                    "contains_injection_warning": False,
                }
            ] if org == "org-a" else []

    def fetchone(self):
        return self._results[0] if self._results else None

    def fetchall(self):
        return list(self._results)


class TestPhase5AuthJobsPagination(unittest.TestCase):
    def setUp(self):
        reset_rate_limiter()
        invalidate_user_cache()
        invalidate_org_cache("org-a")
        invalidate_org_cache("org-b")
        self.db = _FakeDB()
        admin_id = str(uuid.uuid4())
        rev_id = str(uuid.uuid4())
        org_b_id = str(uuid.uuid4())
        self.db.users[admin_id] = {
            "id": admin_id, "org_id": "org-a", "email": "admin@orga.io",
            "name": "Alice Admin", "role": "admin",
            "password_hash": hash_password("AdminPass123!"), "is_active": True,
        }
        self.db.users[rev_id] = {
            "id": rev_id, "org_id": "org-a", "email": "rev@orga.io",
            "name": "Bob Reviewer", "role": "reviewer",
            "password_hash": hash_password("RevPass123!"), "is_active": True,
        }
        self.db.users[org_b_id] = {
            "id": org_b_id, "org_id": "org-b", "email": "admin@orgb.io",
            "name": "Carol OrgB", "role": "admin",
            "password_hash": hash_password("OrgBPass123!"), "is_active": True,
        }
        self.admin_id = admin_id
        self.rev_id = rev_id
        self.org_b_id = org_b_id

    def test_01_scrypt_password_hashing_and_hmac_tokens(self):
        h1 = hash_password("SuperSecret99!")
        h2 = hash_password("SuperSecret99!")
        self.assertNotEqual(h1, h2)  # per-user random salt
        self.assertTrue(h1.startswith("scrypt$"))
        self.assertTrue(verify_password("SuperSecret99!", h1))
        self.assertFalse(verify_password("WrongPass", h1))

        tok, ttl = create_access_token(
            user_id="u1", org_id="org-a", role="reviewer", user_name="Bob", email="rev@orga.io"
        )
        self.assertGreater(ttl, 0)
        decoded = verify_access_token(tok)
        self.assertIsNotNone(decoded)
        self.assertEqual(decoded["org_id"], "org-a")
        self.assertEqual(decoded["role"], "reviewer")

        # Tampered token rejected
        body, sig = tok.split(".")
        tampered = f"{body[:-1]}X.{sig}"
        self.assertIsNone(verify_access_token(tampered))

        # Expired token rejected
        exp_tok, _ = create_access_token(
            user_id="u1", org_id="org-a", role="admin", user_name="Alice", email="admin@orga.io", ttl_seconds=-10
        )
        self.assertIsNone(verify_access_token(exp_tok))

    def test_02_wrong_role_login_rejected_and_rate_limited(self):
        with patch("app.main.get_conn", return_value=self.db):
            # Correct password, wrong role -> generic 401
            with self.assertRaises(HTTPException) as ctx_err:
                login(LoginRequest(email="rev@orga.io", password="RevPass123!", role="admin"), _DummyRequest())
            self.assertEqual(ctx_err.exception.status_code, 401)
            self.assertEqual(ctx_err.exception.detail, "Invalid credentials.")

            # Unknown email -> exact same generic 401 (no user enumeration)
            with self.assertRaises(HTTPException) as ctx_err2:
                login(LoginRequest(email="nobody@orga.io", password="x", role="admin"), _DummyRequest())
            self.assertEqual(ctx_err2.exception.status_code, 401)
            self.assertEqual(ctx_err2.exception.detail, "Invalid credentials.")

            # 5 failures trigger 429 rate limit
            for _ in range(5):
                with self.assertRaises(HTTPException):
                    login(LoginRequest(email="admin@orga.io", password="bad", role="admin"), _DummyRequest())
            with self.assertRaises(HTTPException) as rate_err:
                login(LoginRequest(email="admin@orga.io", password="AdminPass123!", role="admin"), _DummyRequest())
            self.assertEqual(rate_err.exception.status_code, 429)

    def test_03_reviewer_gets_403_on_admin_endpoints_and_can_create_task(self):
        rev_tok, _ = create_access_token(
            user_id=self.rev_id, org_id="org-a", role="reviewer", user_name="Bob", email="rev@orga.io"
        )
        with patch("app.security.get_conn", return_value=self.db), patch("app.main.get_conn", return_value=self.db):
            rev_ctx = get_request_context(authorization=f"Bearer {rev_tok}")
            self.assertEqual(rev_ctx.role, "reviewer")
            self.assertEqual(rev_ctx.org_id, "org-a")

            # Admin-only endpoints return 403 for reviewer
            for call in [
                lambda: run_questionnaire_pipeline("q1", ctx=rev_ctx),
                lambda: update_task("t1", TaskUpdateRequest(status="RESOLVED"), ctx=rev_ctx),
                lambda: export_questionnaire_excel("q1", ctx=rev_ctx),
                lambda: export_audit_csv("q1", ctx=rev_ctx),
                lambda: simulate_impact(WhatIfRequest(hypothetical_change="Move to Singapore"), ctx=rev_ctx),
                lambda: list_users(ctx=rev_ctx),
                lambda: create_user(CreateUserRequest(email="new@orga.io", name="New", password="Password123!"), ctx=rev_ctx),
            ]:
                with self.assertRaises(HTTPException) as err:
                    call()
                self.assertEqual(err.exception.status_code, 403)

            # Reviewer CAN create an evidence request task
            t = create_task(
                TaskCreateRequest(title="Missing SOC 2", missing_evidence="Upload SOC 2 Type II report"),
                ctx=rev_ctx,
            )
            self.assertEqual(t["status"], "OPEN")

    def test_04_org_isolation_and_deactivated_user_rejected(self):
        org_a_tok, _ = create_access_token(
            user_id=self.admin_id, org_id="org-a", role="admin", user_name="Alice", email="admin@orga.io"
        )
        org_b_tok, _ = create_access_token(
            user_id=self.org_b_id, org_id="org-b", role="admin", user_name="Carol", email="admin@orgb.io"
        )
        ans_id = str(uuid.uuid4())
        self.db.answers[ans_id] = {
            "id": ans_id, "org_id": "org-b", "questionnaire_doc_id": "qb",
            "question_index": 1, "question_text": "Org B secret question",
            "answer_status": "DRAFTED", "risk_level": "LOW",
        }
        with patch("app.security.get_conn", return_value=self.db), patch("app.main.get_conn", return_value=self.db):
            ctx_a = get_request_context(authorization=f"Bearer {org_a_tok}")
            ctx_b = get_request_context(authorization=f"Bearer {org_b_tok}")

            # Org A cannot read Org B's answer
            with self.assertRaises(HTTPException) as err:
                get_answer_detail(ans_id, ctx=ctx_a)
            self.assertEqual(err.exception.status_code, 404)

            # Admin deactivates reviewer -> reviewer token rejected with 401
            rev_tok, _ = create_access_token(
                user_id=self.rev_id, org_id="org-a", role="reviewer", user_name="Bob", email="rev@orga.io"
            )
            update_user(self.rev_id, UpdateUserRequest(is_active=False), ctx=ctx_a)
            with self.assertRaises(HTTPException) as err_deact:
                get_request_context(authorization=f"Bearer {rev_tok}")
            self.assertEqual(err_deact.exception.status_code, 401)

    def test_05_background_job_progress_failure_isolation_cancel_and_resume(self):
        # Seed 3 questions for org-a
        q_doc = str(uuid.uuid4())
        q_ids = []
        for idx, qtxt in enumerate([
            "How often are encryption keys rotated?",
            "Fail this question on first pass",
            "Are production databases encrypted with AES-256?",
        ], start=1):
            aid = str(uuid.uuid4())
            q_ids.append(aid)
            self.db.answers[aid] = {
                "id": aid, "org_id": "org-a", "questionnaire_doc_id": q_doc,
                "question_index": idx, "question_text": qtxt,
                "answer_status": "PENDING", "risk_level": "MEDIUM",
            }

        def fail_q2_hook(row):
            if "Fail this question" in row["question_text"]:
                raise RuntimeError("Simulated LLM outage on Q2")

        with patch("app.jobs.get_conn", return_value=self.db), \
             patch("app.pipeline.get_conn", return_value=self.db), \
             patch("app.jobs.load_active_org_passages", side_effect=lambda o: self.db.cursor().execute("FROM passages p JOIN document_versions", (o,)) or self.db.passages or [{
                 "id": "p-aes", "document_version_id": "v1", "document_id": "d1",
                 "doc_title": "Encryption Standard", "doc_category": "policy",
                 "page_or_section": "Section 2",
                 "text": "Production databases are encrypted at rest with AES-256 and keys are rotated every 90 days.",
                 "text_hash": "h1", "embedding": [0.1] * 384, "scope_tag": "Production databases only",
                 "evidence_date": None, "expiry_date": None, "validity_period": None,
                 "contains_injection_warning": False,
             }]):
            # Embed the dummy passage properly
            from app.embeddings import embed_texts
            vec = embed_texts(["Section 2\nProduction databases are encrypted at rest with AES-256 and keys are rotated every 90 days."])[0]
            with patch("app.jobs.load_active_org_passages", return_value=[{
                "id": "p-aes", "document_version_id": "v1", "document_id": "d1",
                "doc_title": "Encryption Standard", "doc_category": "policy",
                "page_or_section": "Section 2",
                "text": "Production databases are encrypted at rest with AES-256 and keys are rotated every 90 days.",
                "text_hash": "h1", "embedding": vec, "scope_tag": "Production databases only",
                "evidence_date": None, "expiry_date": None, "validity_period": None,
                "contains_injection_warning": False,
            }]):
                job = enqueue_questionnaire_job(
                    org_id="org-a", doc_id=q_doc, detail_mode="concise",
                    actor_name="Alice", actor_role="admin", question_runner_hook=fail_q2_hook,
                )
                for _ in range(120):
                    if self.db.jobs[job["id"]]["status"] in ("done", "failed"):
                        break
                    time.sleep(0.05)

                j_done = self.db.jobs[job["id"]]
                self.assertEqual(j_done["status"], "done", j_done)
                self.assertEqual(j_done["done"], 2)  # Q1 & Q3 succeeded despite Q2 failing!
                self.assertEqual(j_done["failed"], 1)
                self.assertEqual(j_done["failed_ids"], [q_ids[1]])

                # Retry-failed completes the remaining Q2
                enqueue_questionnaire_job(
                    org_id="org-a", doc_id=q_doc, detail_mode="concise",
                    actor_name="Alice", actor_role="admin", retry_failed_job_id=job["id"],
                )
                for _ in range(120):
                    if self.db.jobs[job["id"]]["status"] in ("done", "failed"):
                        break
                    time.sleep(0.05)
                self.assertEqual(self.db.jobs[job["id"]]["status"], "done", self.db.jobs[job["id"]])
                self.assertEqual(self.db.jobs[job["id"]]["done"], 3)
                self.assertEqual(self.db.jobs[job["id"]]["failed"], 0)

                # Cancel & orphan recovery
                self.db.jobs[job["id"]]["status"] = "running"
                cancelled = request_job_cancel(job["id"])
                self.assertEqual(cancelled["status"], "cancelled")
                self.db.jobs[job["id"]]["status"] = "running"
                mark_orphaned_jobs_failed()
                self.assertEqual(self.db.jobs[job["id"]]["status"], "failed")

    def test_06_slim_pagination_and_summary(self):
        q_doc = str(uuid.uuid4())
        for i in range(1, 8):
            aid = f"ans-{i}"
            self.db.answers[aid] = {
                "id": aid, "org_id": "org-a", "questionnaire_doc_id": q_doc,
                "question_index": i, "question_text": f"Question {i}",
                "answer_status": "DRAFTED", "risk_level": "LOW",
                "draft_text": "Long detailed draft text " * 20,
            }
        ctx = RequestContext(user_id=self.admin_id, org_id="org-a", role="admin", user_name="Alice", email="admin@orga.io")
        with patch("app.main.get_conn", return_value=self.db):
            page1 = list_questionnaire_answers(q_doc, limit=3, offset=0, sort="index", ctx=ctx)
            self.assertEqual(page1["total"], 7)
            self.assertEqual(len(page1["items"]), 3)
            # Slim list rows must NOT ship full draft_text or auditor_findings blobs
            self.assertNotIn("draft_text", page1["items"][0])
            self.assertNotIn("auditor_findings", page1["items"][0])

            summ = get_summary(ctx=ctx)
            self.assertIn("counts", summ)
            self.assertIn("active_jobs", summ)

    def test_07_document_job_invalidates_passage_cache(self):
        from pathlib import Path
        import tempfile
        _ORG_INDEX_CACHE["org-a"] = ([{"id": "stale-passage"}], time.monotonic())
        with tempfile.TemporaryDirectory() as tmp:
            doc_path = Path(tmp) / "policy.txt"
            doc_path.write_text("MFA is mandatory for all production SSH access.", encoding="utf-8")
            with patch("app.jobs.get_conn", return_value=self.db):
                job = enqueue_document_job(
                    org_id="org-a",
                    doc_id=str(uuid.uuid4()),
                    version_id=str(uuid.uuid4()),
                    dest_path=doc_path,
                    safe_name="policy.txt",
                    file_hash="abc123",
                    is_new_version=False,
                    old_version_id=None,
                    doc_title="Access Policy",
                    new_ver_num=1,
                    actor_name="Alice",
                    actor_role="admin",
                )
                for _ in range(50):
                    if self.db.jobs[job["id"]]["status"] == "done":
                        break
                    time.sleep(0.05)
                self.assertEqual(self.db.jobs[job["id"]]["status"], "done")
                self.assertNotIn("org-a", _ORG_INDEX_CACHE)

    def test_08_auth_hardening_xff_secret_dummy_scrypt_and_last_admin(self):
        class _ProxiedRequest:
            client = _DummyClient()
            headers = {"X-Forwarded-For": "198.51.100.10, 10.0.0.1"}

        class _OtherClientRequest:
            client = _DummyClient()
            headers = {"X-Forwarded-For": "203.0.113.5, 10.0.0.1"}

        self.assertEqual(get_client_ip(_ProxiedRequest()), "198.51.100.10")
        self.assertEqual(get_client_ip(_DummyRequest()), "127.0.0.1")

        # Missing or <32 char AUTH_SECRET rejected in non-test mode
        with patch.object(settings, "is_test_mode", return_value=False):
            with self.assertRaises(RuntimeError):
                settings.validate_auth_secret("")
            with self.assertRaises(RuntimeError):
                settings.validate_auth_secret("too-short-secret")
            self.assertEqual(len(settings.validate_auth_secret("x" * 32)), 32)

        with patch("app.main.get_conn", return_value=self.db):
            # Proxy IP isolation: 5 failures from 198.51.100.10 lock only that client IP, not 203.0.113.5
            for _ in range(5):
                with self.assertRaises(HTTPException) as ctx:
                    login(LoginRequest(email="admin@orga.io", password="wrong", role="admin"), _ProxiedRequest())
                self.assertEqual(ctx.exception.status_code, 401)
            with self.assertRaises(HTTPException) as lock_ctx:
                login(LoginRequest(email="admin@orga.io", password="wrong", role="admin"), _ProxiedRequest())
            self.assertEqual(lock_ctx.exception.status_code, 429)

            ok = login(LoginRequest(email="admin@orga.io", password="AdminPass123!", role="admin"), _OtherClientRequest())
            self.assertIn("access_token", ok)

            # Dummy scrypt runs for nonexistent email before returning 401
            with patch("app.main.run_dummy_scrypt", wraps=run_dummy_scrypt) as dummy_spy:
                with self.assertRaises(HTTPException) as nf_ctx:
                    login(LoginRequest(email="nobody@orga.io", password="any", role="admin"), _OtherClientRequest())
                self.assertEqual(nf_ctx.exception.status_code, 401)
                self.assertEqual(dummy_spy.call_count, 1)

            # Last active admin cannot be demoted or deactivated
            admin_ctx = RequestContext(
                user_id=self.admin_id, org_id="org-a", role="admin", user_name="Alice", email="admin@orga.io"
            )
            # Create a second admin only to test demoting when down to 1, first confirm demoting sole admin fails:
            with self.assertRaises(HTTPException) as dem_ctx:
                update_user(self.admin_id, UpdateUserRequest(role="reviewer"), ctx=admin_ctx)
            self.assertEqual(dem_ctx.exception.status_code, 400)

            second = create_user(
                CreateUserRequest(email="admin2@orga.io", name="Bob", password="second-admin-pw", role="admin"),
                ctx=admin_ctx,
            )
            deact = update_user(second["id"], UpdateUserRequest(is_active=False), ctx=admin_ctx)
            self.assertFalse(deact["is_active"])
            # Now Alice is again the sole active admin -> cannot be demoted
            with self.assertRaises(HTTPException) as dem2_ctx:
                update_user(self.admin_id, UpdateUserRequest(role="reviewer"), ctx=admin_ctx)
            self.assertEqual(dem2_ctx.exception.status_code, 400)

    def test_09_partial_unique_index_prevents_concurrent_active_runs(self):
        q_doc = str(uuid.uuid4())
        aid = str(uuid.uuid4())
        self.db.answers[aid] = {
            "id": aid, "org_id": "org-a", "questionnaire_doc_id": q_doc,
            "question_index": 1, "question_text": "Is data encrypted?",
            "answer_status": "PENDING", "risk_level": "LOW",
        }
        barrier = threading.Barrier(2)
        outcomes = []
        lock = threading.Lock()

        def _worker():
            barrier.wait()
            try:
                # Patch SELECT active check out so both threads race straight into INSERT INTO jobs
                orig_execute = _FakeCursor.execute

                def _raced_execute(cur_self, sql, params=()):
                    if "FROM jobs WHERE org_id = %s AND kind = 'run_questionnaire'" in " ".join(sql.split()):
                        cur_self._results = []
                        cur_self._idx = 0
                        return
                    return orig_execute(cur_self, sql, params)

                with patch.object(_FakeCursor, "execute", _raced_execute):
                    job = enqueue_questionnaire_job(
                        org_id="org-a", doc_id=q_doc, detail_mode="concise",
                        actor_name="Alice", actor_role="admin",
                    )
                with lock:
                    outcomes.append(("ok", job["id"]))
            except HTTPException as exc:
                with lock:
                    outcomes.append(("err", exc.status_code))

        with patch("app.jobs.get_conn", return_value=self.db), patch("app.jobs.load_active_org_passages", return_value=[]):
            t1 = threading.Thread(target=_worker)
            t2 = threading.Thread(target=_worker)
            t1.start()
            t2.start()
            t1.join(timeout=5)
            t2.join(timeout=5)

        statuses = sorted(x[0] for x in outcomes)
        self.assertEqual(statuses, ["err", "ok"], outcomes)
        err_codes = [x[1] for x in outcomes if x[0] == "err"]
        self.assertEqual(err_codes, [409])

    def test_10_async_patch_edit_verifying_blocks_approve_and_surfaces_failure(self):
        q_doc = str(uuid.uuid4())
        aid = str(uuid.uuid4())
        self.db.answers[aid] = {
            "id": aid, "org_id": "org-a", "questionnaire_doc_id": q_doc,
            "question_index": 1, "question_text": "Is AES-256 used?",
            "answer_status": "DRAFTED", "risk_level": "LOW",
            "detail_mode": "concise", "sub_scores": {"retrieval_relevance": 0.9},
            "model_info": {}, "commitment_flags": [],
        }
        rev_ctx = RequestContext(
            user_id=self.rev_id, org_id="org-a", role="reviewer", user_name="Rev", email="rev@orga.io"
        )
        gate = threading.Event()
        orig_enqueue = enqueue_verify_answer_job

        def _gated_enqueue(**kwargs):
            return orig_enqueue(verify_hook=lambda: gate.wait(timeout=5), **kwargs)

        from app.embeddings import embed_texts
        vec = embed_texts(["Production databases are encrypted at rest with AES-256."])[0]
        with patch("app.main.get_conn", return_value=self.db), \
             patch("app.jobs.get_conn", return_value=self.db), \
             patch("app.pipeline.get_conn", return_value=self.db), \
             patch("app.main.enqueue_verify_answer_job", side_effect=_gated_enqueue), \
             patch("app.jobs.load_active_org_passages", return_value=[{
                 "id": "p-aes", "document_version_id": "v1", "document_id": "d1",
                 "doc_title": "Encryption Standard", "doc_category": "policy",
                 "page_or_section": "Section 2",
                 "text": "Production databases are encrypted at rest with AES-256.",
                 "text_hash": "h1", "embedding": vec, "scope_tag": "Production databases",
                 "evidence_date": None, "expiry_date": None, "validity_period": None,
                 "contains_injection_warning": False,
             }]):
            res = edit_answer(
                aid, AnswerEditRequest(edited_text="Production databases are encrypted at rest with AES-256."), ctx=rev_ctx
            )
            self.assertEqual(res["answer_status"], "VERIFYING")
            self.assertIn("job_id", res)

            # Approving while VERIFYING must fail with 409 Conflict
            with self.assertRaises(HTTPException) as ap_ctx:
                review_answer(aid, AnswerReviewRequest(decision="APPROVED"), ctx=rev_ctx)
            self.assertEqual(ap_ctx.exception.status_code, 409)

            gate.set()
            for _ in range(80):
                if self.db.jobs[res["job_id"]]["status"] in ("done", "failed"):
                    break
                time.sleep(0.05)
            self.assertEqual(self.db.jobs[res["job_id"]]["status"], "done", self.db.jobs[res["job_id"]])
            self.assertNotEqual(self.db.answers[aid]["answer_status"], "VERIFYING")

        # Simulated failure sets job failed and reverts VERIFYING -> NEEDS_REVIEW
        with patch("app.jobs.get_conn", return_value=self.db):
            self.db.answers[aid]["answer_status"] = "VERIFYING"
            def _boom():
                raise RuntimeError("LLM verification timeout")
            bad_job = enqueue_verify_answer_job(
                org_id="org-a", answer_id=aid, question_text="Is AES-256 used?",
                edited_text="Edited", top_similarity=0.8, detail_mode="concise",
                model_info={}, actor_name="Rev", actor_role="reviewer", verify_hook=_boom,
            )
            for _ in range(80):
                if self.db.jobs[bad_job["id"]]["status"] in ("done", "failed"):
                    break
                time.sleep(0.05)
            self.assertEqual(self.db.jobs[bad_job["id"]]["status"], "failed")
            self.assertIn("LLM verification timeout", self.db.jobs[bad_job["id"]]["error"])
            self.assertEqual(self.db.answers[aid]["answer_status"], "NEEDS_REVIEW")

    def test_11_demo_org_reset_isolated_and_audited(self):
        non_demo_admin = RequestContext(
            user_id=self.admin_id, org_id="org-a", role="admin", user_name="Alice", email="admin@orga.io"
        )
        with self.assertRaises(HTTPException) as exc:
            reset_demo_workspace(ctx=non_demo_admin)
        self.assertEqual(exc.exception.status_code, 403)

        demo_admin = RequestContext(
            user_id=str(uuid.uuid4()), org_id="demo", role="admin", user_name="Demo Admin", email="demo-admin@proofguard.demo"
        )
        with patch("app.main.reset_demo_org", return_value={"status": "reset", "org_id": "demo", "questions_loaded": 60}) as spy:
            out = reset_demo_workspace(ctx=demo_admin)
            self.assertEqual(out["status"], "reset")
            spy.assert_called_once()

    def test_12_short_human_edit_no_checked_like_draft_and_stays_blocked(self):
        from app.claim_verifier import decompose_into_atomic_claims
        # Short denial "no" must NOT decompose to 0 claims
        self.assertEqual(decompose_into_atomic_claims("no"), ["no"])

        q_doc = str(uuid.uuid4())
        aid = str(uuid.uuid4())
        self.db.answers[aid] = {
            "id": aid, "org_id": "org-a", "questionnaire_doc_id": q_doc,
            "question_index": 2, "question_text": "Do you rotate database keys quarterly?",
            "answer_status": "NEEDS_REVIEW", "risk_level": "MEDIUM",
            "detail_mode": "concise", "sub_scores": {"retrieval_relevance": 0.6},
            "model_info": {}, "commitment_flags": [], "attestation_info": {},
        }
        rev_ctx = RequestContext(
            user_id=self.rev_id, org_id="org-a", role="reviewer", user_name="Bob Reviewer", email="rev@orga.io"
        )
        with patch("app.main.get_conn", return_value=self.db), \
             patch("app.jobs.get_conn", return_value=self.db), \
             patch("app.pipeline.get_conn", return_value=self.db), \
             patch("app.jobs.load_active_org_passages", return_value=[]):
            res = edit_answer(aid, AnswerEditRequest(edited_text="no"), ctx=rev_ctx)
            for _ in range(80):
                if self.db.jobs[res["job_id"]]["status"] in ("done", "failed"):
                    break
                time.sleep(0.05)

            self.assertEqual(self.db.jobs[res["job_id"]]["status"], "done")
            ans = self.db.answers[aid]
            # Must NOT be LOW or PASSED; must be UNSUPPORTED / HIGH / FAILED and block reviewer approve
            self.assertEqual(ans["risk_level"], "HIGH")
            self.assertEqual(ans["auditor_verdict"], "FAILED")
            ans_claims = [c for c in self.db.claims.values() if c["answer_id"] == aid]
            self.assertEqual(len(ans_claims), 1)
            self.assertEqual(ans_claims[0]["status"], "UNSUPPORTED")

            with self.assertRaises(HTTPException) as ap_ctx:
                review_answer(aid, AnswerReviewRequest(decision="APPROVED"), ctx=rev_ctx)
            self.assertEqual(ap_ctx.exception.status_code, 403)

    def test_13_human_attestation_workflow_compliance_gate_audit_and_exports(self):
        from pathlib import Path
        import tempfile
        import openpyxl
        from app.excel_handler import export_filled_excel

        rev_ctx = RequestContext(
            user_id=self.rev_id, org_id="org-a", role="reviewer", user_name="Bob Reviewer", email="rev@orga.io"
        )
        admin_ctx = RequestContext(
            user_id=self.admin_id, org_id="org-a", role="admin", user_name="Alice Admin", email="admin@orga.io"
        )

        # 1. Missing written reason rejected (400)
        aid = str(uuid.uuid4())
        q_doc = str(uuid.uuid4())
        self.db.answers[aid] = {
            "id": aid, "org_id": "org-a", "questionnaire_doc_id": q_doc,
            "question_index": 3, "question_text": "Do engineers complete phishing training annually?",
            "answer_status": "INSUFFICIENT_EVIDENCE", "risk_level": "HIGH",
            "detail_mode": "concise", "sub_scores": {"retrieval_relevance": 0.2},
            "model_info": {}, "commitment_flags": [], "attestation_info": {},
        }
        with patch("app.main.get_conn", return_value=self.db):
            with self.assertRaises(HTTPException) as bad_att:
                edit_answer(
                    aid,
                    AnswerEditRequest(edited_text="Yes, engineers complete phishing training annually.", attest_without_evidence=True, attestation_reason="  "),
                    ctx=rev_ctx,
                )
            self.assertEqual(bad_att.exception.status_code, 400)

        # 2. Valid non-compliance attestation -> HUMAN_ATTESTED (never VERIFIED), risk >= MEDIUM, Reviewer can approve
        with patch("app.main.get_conn", return_value=self.db), \
             patch("app.jobs.get_conn", return_value=self.db), \
             patch("app.pipeline.get_conn", return_value=self.db), \
             patch("app.jobs.load_active_org_passages", return_value=[]):
            res = edit_answer(
                aid,
                AnswerEditRequest(
                    edited_text="All engineers complete security awareness training every year.",
                    attest_without_evidence=True,
                    attestation_reason="Confirmed with HR People Ops LMS dashboard.",
                ),
                ctx=rev_ctx,
            )
            for _ in range(80):
                if self.db.jobs[res["job_id"]]["status"] in ("done", "failed"):
                    break
                time.sleep(0.05)

            ans = self.db.answers[aid]
            self.assertEqual(ans["risk_level"], "MEDIUM")
            self.assertEqual(ans["auditor_verdict"], "PASSED_WITH_CAVEATS")
            self.assertTrue(ans["attestation_info"]["attested"])
            self.assertFalse(ans["attestation_info"]["requires_admin_approval"])
            self.assertEqual(ans["attestation_info"]["label"], "attested by Bob Reviewer, no document evidence")
            ans_claims = [c for c in self.db.claims.values() if c["answer_id"] == aid]
            self.assertTrue(all(c["status"] == "HUMAN_ATTESTED" for c in ans_claims))
            self.assertTrue(any("HUMAN_ATTESTED" in str(ev["params"]) for ev in self.db.audit_log))

            approved = review_answer(aid, AnswerReviewRequest(decision="APPROVED"), ctx=rev_ctx)
            self.assertEqual(approved["answer_status"], "APPROVED")

            # Excel export includes exact attestation label
            with tempfile.TemporaryDirectory() as tmp:
                in_p = Path(tmp) / "in.xlsx"
                out_p = Path(tmp) / "out.xlsx"
                wb = openpyxl.Workbook()
                ws = wb.active
                ws.title = "S1"
                ws.append(["Question", "Answer", "Status", "Citations"])
                ws.append(["Phishing training?", "", "", ""])
                wb.save(in_p)

                export_filled_excel(
                    in_p, out_p,
                    [{
                        "sheet_name": "S1", "row_index": 2,
                        "answer_col": "B", "status_col": "C", "citation_col": "D",
                        "draft_text": None, "edited_text": ans["edited_text"],
                        "answer_status": "APPROVED", "validity_status": "CURRENT",
                        "risk_level": "MEDIUM", "attestation_info": ans["attestation_info"],
                        "citations_summary": "",
                    }],
                )
                wb2 = openpyxl.load_workbook(out_p)
                ws2 = wb2["S1"]
                self.assertIn("attested by Bob Reviewer, no document evidence", ws2["D2"].value)
                self.assertIn("attested by Bob Reviewer, no document evidence", ws2["C2"].value)

        # 3. Compliance-topic attestation (residency / ISO / FedRAMP / SOC 2 / SLA) -> Reviewer 403, Admin OK
        comp_id = str(uuid.uuid4())
        self.db.answers[comp_id] = {
            "id": comp_id, "org_id": "org-a", "questionnaire_doc_id": q_doc,
            "question_index": 9, "question_text": "What data residency controls apply to EU tenant logs?",
            "answer_status": "INSUFFICIENT_EVIDENCE", "risk_level": "HIGH",
            "detail_mode": "concise", "sub_scores": {"retrieval_relevance": 0.1},
            "model_info": {}, "commitment_flags": [], "attestation_info": {},
        }
        with patch("app.main.get_conn", return_value=self.db), \
             patch("app.jobs.get_conn", return_value=self.db), \
             patch("app.pipeline.get_conn", return_value=self.db), \
             patch("app.jobs.load_active_org_passages", return_value=[]):
            res2 = edit_answer(
                comp_id,
                AnswerEditRequest(
                    edited_text="Tenant logs follow regional separation policies.",
                    attest_without_evidence=True,
                    attestation_reason="Verbal confirmation from Infrastructure Lead pending architecture addendum.",
                ),
                ctx=rev_ctx,
            )
            for _ in range(80):
                if self.db.jobs[res2["job_id"]]["status"] in ("done", "failed"):
                    break
                time.sleep(0.05)

            comp_ans = self.db.answers[comp_id]
            self.assertEqual(comp_ans["risk_level"], "HIGH")
            self.assertTrue(comp_ans["attestation_info"]["requires_admin_approval"])

            with self.assertRaises(HTTPException) as rev_block:
                review_answer(comp_id, AnswerReviewRequest(decision="APPROVED"), ctx=rev_ctx)
            self.assertEqual(rev_block.exception.status_code, 403)

            adm_ok = review_answer(comp_id, AnswerReviewRequest(decision="APPROVED"), ctx=admin_ctx)
            self.assertEqual(adm_ok["answer_status"], "APPROVED")

    def test_14_verifying_clears_stale_state_short_edit_and_supersede(self):
        rev_ctx = RequestContext(
            org_id="org-a", user_id="u-rev", user_name="Bob Reviewer", email="bob@org-a.com", role="reviewer"
        )
        aid = str(uuid.uuid4())
        q_doc = str(uuid.uuid4())
        self.db.answers[aid] = {
            "id": aid, "org_id": "org-a", "questionnaire_doc_id": q_doc,
            "question_index": 9, "question_text": "Are you FedRAMP Authorized?",
            "answer_status": "DRAFTED", "risk_level": "LOW", "auditor_verdict": "PASSED",
            "detail_mode": "concise", "sub_scores": {"retrieval_relevance": 0.5},
            "model_info": {}, "commitment_flags": [{"risk_class": "HIGH"}],
            "attestation_info": {}, "draft_text": "Legacy low-risk draft",
        }
        old_claim_id = str(uuid.uuid4())
        self.db.claims[old_claim_id] = {
            "id": old_claim_id, "org_id": "org-a", "answer_id": aid,
            "claim_index": 0, "claim_text": "Legacy claim", "status": "VERIFIED",
            "applicable_scope": None, "rationale": "Old",
        }

        from app.claim_verifier import _is_trivial_unsubstantive_claim
        self.assertTrue(_is_trivial_unsubstantive_claim("no"))
        self.assertTrue(_is_trivial_unsubstantive_claim("okay"))
        self.assertFalse(_is_trivial_unsubstantive_claim("CloudDesk uses AES-256 encryption."))

        mid_gate = threading.Event()
        real_enqueue = enqueue_verify_answer_job

        def _gated_enqueue(*args, **kwargs):
            kwargs["verify_hook"] = lambda: mid_gate.wait(timeout=2.0)
            return real_enqueue(*args, **kwargs)

        with patch("app.main.get_conn", return_value=self.db), \
             patch("app.jobs.get_conn", return_value=self.db), \
             patch("app.pipeline.get_conn", return_value=self.db), \
             patch("app.jobs.load_active_org_passages", return_value=[]):
            with patch("app.main.enqueue_verify_answer_job", side_effect=_gated_enqueue):
                res = edit_answer(aid, AnswerEditRequest(edited_text="no"), ctx=rev_ctx)
            self.assertEqual(res["answer_status"], "VERIFYING")
            # Immediate transaction must clear stale LOW/PASSED/claims/commitment_flags
            self.assertEqual(self.db.answers[aid]["risk_level"], "MEDIUM")
            self.assertIsNone(self.db.answers[aid]["auditor_verdict"])
            self.assertEqual(self.db.answers[aid]["commitment_flags"], [])
            self.assertEqual([c for c in self.db.claims.values() if c["answer_id"] == aid], [])
            mid_gate.set()

            for _ in range(80):
                if self.db.jobs[res["job_id"]]["status"] in ("done", "failed"):
                    break
                time.sleep(0.05)

            self.assertEqual(self.db.jobs[res["job_id"]]["status"], "done")
            self.assertEqual(self.db.answers[aid]["risk_level"], "HIGH")
            self.assertEqual(self.db.answers[aid]["auditor_verdict"], "FAILED")
            self.assertEqual(self.db.answers[aid]["edited_text"], "no")

            # Consecutive edit superseding an older slow verify job must NOT let stale edit win
            gate = threading.Event()
            job1 = enqueue_verify_answer_job(
                org_id="org-a", answer_id=aid, question_text="Are you FedRAMP Authorized?",
                edited_text="stale earlier edit", top_similarity=0.5, detail_mode="concise",
                model_info={}, actor_name="Bob Reviewer", actor_role="reviewer",
                verify_hook=lambda: gate.wait(timeout=2.0),
            )
            time.sleep(0.02)
            # Simulate second edit arriving immediately
            self.db.answers[aid]["edited_text"] = "newer final edit"
            job2 = enqueue_verify_answer_job(
                org_id="org-a", answer_id=aid, question_text="Are you FedRAMP Authorized?",
                edited_text="newer final edit", top_similarity=0.5, detail_mode="concise",
                model_info={}, actor_name="Bob Reviewer", actor_role="reviewer",
            )
            for _ in range(80):
                if self.db.jobs[job2["id"]]["status"] in ("done", "failed"):
                    break
                time.sleep(0.05)
            gate.set()
            for _ in range(80):
                if self.db.jobs[job1["id"]]["status"] in ("done", "failed"):
                    break
                time.sleep(0.05)

            self.assertTrue(self.db.jobs[job1["id"]]["counts"].get("superseded"))
            self.assertEqual(self.db.answers[aid]["edited_text"], "newer final edit")

        # 429 / transient error from live LLM in verify_claim falls back cleanly to lexical check
        from app.claim_verifier import _judge_textual_support
        failing_llm = type("FailingLLM", (), {
            "provider": "gemini",
            "complete": staticmethod(lambda *a, **k: (_ for _ in ()).throw(RuntimeError("HTTP 429"))),
        })()
        sup, rationale = _judge_textual_support(
            "Production customer databases are encrypted with AES-256.",
            {"text": "All production customer databases are encrypted at rest with AES-256.", "similarity_score": 0.65, "page_or_section": "Encryption"},
            failing_llm,
            "org-a",
        )
        self.assertEqual(sup, "SUPPORTS")
        self.assertIn("grounded", rationale.lower())

    def test_15_delete_user_guards_and_drafter_429_fallback(self):
        adm_id = self.admin_id
        rev_id = self.rev_id
        adm_ctx = RequestContext(
            org_id="org-a", user_id=adm_id, user_name="Alice Admin", email="admin@orga.io", role="admin"
        )
        other_adm_ctx = RequestContext(
            org_id="org-a", user_id="adm-2", user_name="Admin Two", email="adm2@orga.io", role="admin"
        )

        with patch("app.main.get_conn", return_value=self.db):
            # Self-deletion blocked
            with self.assertRaises(HTTPException) as self_err:
                delete_user(adm_id, ctx=adm_ctx)
            self.assertEqual(self_err.exception.status_code, 400)

            # Last active admin deletion blocked (even if called by another context)
            with self.assertRaises(HTTPException) as last_err:
                delete_user(adm_id, ctx=other_adm_ctx)
            self.assertEqual(last_err.exception.status_code, 400)

            # Reviewer deletion succeeds & writes audit log
            res = delete_user(rev_id, ctx=adm_ctx)
            self.assertEqual(res, {"deleted": True, "id": rev_id})
            self.assertNotIn(rev_id, self.db.users)
            self.assertTrue(any("USER_DELETED" in ev.get("sql", "") for ev in self.db.audit_log))

            # Missing user -> 404
            with self.assertRaises(HTTPException) as missing_err:
                delete_user(rev_id, ctx=adm_ctx)
            self.assertEqual(missing_err.exception.status_code, 404)

        # Drafter 429 fallback must not crash resolve_task_with_evidence / pipeline
        from app.drafter import draft_answer_for_question
        from app.embeddings import embed_texts
        passage_txt = "All production customer databases are encrypted at rest with AES-256."
        vec = embed_texts([f"Encryption\n{passage_txt}"])[0]
        passages = [{
            "id": str(uuid.uuid4()), "document_version_id": str(uuid.uuid4()),
            "doc_title": "01 Encryption Standard", "page_or_section": "Section 1",
            "text": passage_txt, "embedding": vec, "scope_tag": "Production database",
            "evidence_date": "2026-01-01", "expiry_date": "2027-01-01",
            "validity_period": "Annual", "contains_injection_warning": False,
        }]
        failing_llm = type("FailingLLM", (), {
            "provider": "gemini",
            "model": "gemini-3.5-flash-lite",
            "complete": staticmethod(lambda *a, **k: (_ for _ in ()).throw(RuntimeError("HTTP 429"))),
        })()
        out = draft_answer_for_question(
            "Is production database data encrypted with AES-256?",
            passages,
            failing_llm,
            org_id="org-a",
        )
        self.assertEqual(out["answer_status"], "DRAFTED")
        self.assertTrue(out["model_info"].get("fallback"))
        self.assertIn("AES-256", out["draft_text"])

    def test_16_one_click_demo_rate_limit_exemption_and_demo_org_guards(self):
        demo_admin_id = str(uuid.uuid4())
        demo_rev_id = str(uuid.uuid4())
        self.db.users[demo_admin_id] = {
            "id": demo_admin_id, "org_id": "demo", "email": settings.DEMO_ADMIN_EMAIL,
            "name": "Demo Admin (Judge)", "role": "admin",
            "password_hash": hash_password(settings.DEMO_ADMIN_PASSWORD), "is_active": True,
        }
        self.db.users[demo_rev_id] = {
            "id": demo_rev_id, "org_id": "demo", "email": settings.DEMO_REVIEWER_EMAIL,
            "name": "Demo Reviewer (Judge)", "role": "reviewer",
            "password_hash": hash_password(settings.DEMO_REVIEWER_PASSWORD), "is_active": True,
        }

        class _ProxyReq:
            client = _DummyClient()
            headers = {"X-Forwarded-For": "203.0.113.55, 10.16.0.1"}

        req = _ProxyReq()
        with patch("app.main.get_conn", return_value=self.db):
            # Repeated bad passwords against demo email never lock out the shared demo button
            for _ in range(7):
                with self.assertRaises(HTTPException) as bad:
                    login(LoginRequest(email=settings.DEMO_REVIEWER_EMAIL, password="wrong", role="reviewer"), req)
                self.assertEqual(bad.exception.status_code, 401)
            ok_demo = login(
                LoginRequest(email=settings.DEMO_REVIEWER_EMAIL, password=settings.DEMO_REVIEWER_PASSWORD, role="reviewer"),
                req,
            )
            self.assertEqual(ok_demo["user"]["org_id"], "demo")
            self.assertEqual(ok_demo["user"]["role"], "reviewer")

            # Non-demo account is still strictly rate limited at 5 failures on the same XFF IP
            for _ in range(5):
                with self.assertRaises(HTTPException):
                    login(LoginRequest(email="rev@orga.io", password="wrong", role="reviewer"), req)
            with self.assertRaises(HTTPException) as locked:
                login(LoginRequest(email="rev@orga.io", password="RevPass123!", role="reviewer"), req)
            self.assertEqual(locked.exception.status_code, 429)

            # Demo Admin cannot read/modify org-a answers (strict org isolation)
            demo_adm_ctx = RequestContext(
                org_id="demo", user_id=demo_admin_id, user_name="Demo Admin (Judge)",
                email=settings.DEMO_ADMIN_EMAIL, role="admin",
            )
            org_a_ans = str(uuid.uuid4())
            self.db.answers[org_a_ans] = {
                "id": org_a_ans, "org_id": "org-a", "questionnaire_doc_id": str(uuid.uuid4()),
                "question_index": 1, "question_text": "Private org-a Q",
                "answer_status": "DRAFTED", "risk_level": "LOW",
            }
            with self.assertRaises(HTTPException) as iso_err:
                get_answer_detail(org_a_ans, ctx=demo_adm_ctx)
            self.assertEqual(iso_err.exception.status_code, 404)

            # Seeded demo accounts cannot be deleted, deactivated, or demoted
            with self.assertRaises(HTTPException) as del_seed:
                delete_user(demo_rev_id, ctx=demo_adm_ctx)
            self.assertEqual(del_seed.exception.status_code, 400)
            with self.assertRaises(HTTPException) as deact_seed:
                update_user(demo_rev_id, UpdateUserRequest(is_active=False), ctx=demo_adm_ctx)
            self.assertEqual(deact_seed.exception.status_code, 400)

            # Demo user creation cap enforced
            for idx in range(settings.DEMO_MAX_USERS - 2):
                create_user(
                    CreateUserRequest(email=f"extra{idx}@proofguard.demo", name=f"Extra {idx}", password="Password123!", role="reviewer"),
                    ctx=demo_adm_ctx,
                )
            with self.assertRaises(HTTPException) as cap_err:
                create_user(
                    CreateUserRequest(email="overflow@proofguard.demo", name="Overflow", password="Password123!", role="reviewer"),
                    ctx=demo_adm_ctx,
                )
            self.assertEqual(cap_err.exception.status_code, 400)

            # Demo pipeline run cooldown enforced (429)
            self.db.jobs[str(uuid.uuid4())] = {
                "id": str(uuid.uuid4()), "org_id": "demo", "kind": "run_questionnaire",
                "target_id": str(uuid.uuid4()), "status": "done", "started_at": datetime.now(timezone.utc),
            }
            with self.assertRaises(HTTPException) as cd_err:
                run_questionnaire_pipeline(str(uuid.uuid4()), ctx=demo_adm_ctx)
            self.assertEqual(cd_err.exception.status_code, 429)

    def test_17_deduped_commitments_rich_simulation_and_sheets(self):
        from app.commitment_firewall import inspect_commitments
        from app.change_impact import simulate_what_if_change

        # Two sentences triggering identical SLA_UPTIME finding should return 1 deduplicated flag
        flags = inspect_commitments(
            "Severity 1 SLA response target applies. Support Response SLA targets apply per tier.",
            [],
        )
        sla_flags = [f for f in flags if f["commitment_type"] == "SLA_UPTIME"]
        self.assertEqual(len(sla_flags), 1)

        # Simulation returns explicit projected_status (never missing/PENDING) + why + difference
        sim = simulate_what_if_change(
            "Hosting moves from Mumbai to Frankfurt",
            [{
                "id": "p1", "doc_title": "06 Subprocessor Register", "page_or_section": "Row 1",
                "text": "Primary database hosted in Mumbai, India (ap-south-1).", "embedding": [],
            }],
            [{
                "id": "a1", "question_index": 57, "question_text": "Where is customer data hosted?",
                "draft_text": "Customer data is hosted in Mumbai, India.", "answer_status": "APPROVED",
                "risk_level": "LOW", "claims": [{"id": "c1", "claim_text": "Hosted in Mumbai", "passage_id": "p1", "doc_title": "06 Subprocessor Register", "page_or_section": "Row 1"}],
            }],
        )
        self.assertEqual(sim["affected_answers_count"], 1)
        self.assertEqual(sim["approved_at_risk_count"], 1)
        aff = sim["affected_answers"][0]
        self.assertEqual(aff["projected_status"], "REVALIDATION_REQUIRED")
        self.assertEqual(aff["projected_risk"], "CRITICAL")
        self.assertIn("Difference vs original", f"Difference vs original: {aff['difference_from_original']}")
        self.assertIn("06 Subprocessor Register", aff["reason"])

    def test_18_simulation_save_list_delete_and_answer_history(self):
        from app.main import (
            delete_saved_simulation,
            get_answer_detail,
            list_saved_simulations,
            save_simulation,
        )
        from app.models import SaveSimulationRequest
        from app.security import RequestContext

        admin_ctx = RequestContext(
            org_id="org-a", user_id="u-adm", user_name="Alice Admin", email="admin@orga.io", role="admin",
        )
        rev_ctx = RequestContext(
            org_id="org-a", user_id="u-rev", user_name="Bob Reviewer", email="rev@orga.io", role="reviewer",
        )
        org_b_ctx = RequestContext(
            org_id="org-b", user_id="u-b", user_name="Carol OrgB", email="admin@orgb.io", role="admin",
        )

        with patch("app.main.get_conn", side_effect=lambda: self.db):
            # Reviewer cannot save/list simulations (403)
            with self.assertRaises(HTTPException) as rev_err:
                list_saved_simulations(ctx=rev_ctx)
            self.assertEqual(rev_err.exception.status_code, 403)

            saved = save_simulation(
                SaveSimulationRequest(
                    hypothetical_change="Move hosting from Mumbai to Frankfurt",
                    result={"affected_answers_count": 3, "approved_at_risk_count": 1},
                ),
                ctx=admin_ctx,
            )
            self.assertEqual(saved["hypothetical_change"], "Move hosting from Mumbai to Frankfurt")
            self.assertEqual(len(list_saved_simulations(ctx=admin_ctx)), 1)
            # Org isolation
            self.assertEqual(len(list_saved_simulations(ctx=org_b_ctx)), 0)

            delete_saved_simulation(saved["id"], ctx=admin_ctx)
            self.assertEqual(len(list_saved_simulations(ctx=admin_ctx)), 0)

            # Answer detail includes evidence_history key
            ans_id = str(uuid.uuid4())
            self.db.answers[ans_id] = {
                "id": ans_id, "org_id": "org-a", "questionnaire_doc_id": str(uuid.uuid4()),
                "question_index": 1, "question_text": "Is AES-256 enabled?",
                "answer_status": "DRAFTED", "risk_level": "LOW",
            }
            detail = get_answer_detail(ans_id, ctx=rev_ctx)
            self.assertIn("evidence_history", detail)
            self.assertIn("audit_history", detail)

    def test_19_bootstrap_and_details_bundle(self):
        from app.main import get_bootstrap, get_questionnaire_details_bundle
        from app.security import RequestContext

        admin_ctx = RequestContext(
            org_id="org-a", user_id="u-adm", user_name="Alice Admin", email="admin@orga.io", role="admin",
        )
        rev_ctx = RequestContext(
            org_id="org-a", user_id="u-rev", user_name="Bob Reviewer", email="rev@orga.io", role="reviewer",
        )
        qdoc_id = str(uuid.uuid4())
        ans_id = str(uuid.uuid4())
        self.db.documents[qdoc_id] = {"id": qdoc_id, "org_id": "org-a", "title": "QDoc", "filename": "q.xlsx"}
        self.db.answers[ans_id] = {
            "id": ans_id, "org_id": "org-a", "questionnaire_doc_id": qdoc_id,
            "question_index": 1, "question_text": "Is TLS 1.3 enforced?",
            "answer_status": "DRAFTED", "risk_level": "LOW",
        }

        with patch("app.main.get_conn", side_effect=lambda: self.db):
            boot_adm = get_bootstrap(ctx=admin_ctx)
            self.assertIn("summary", boot_adm)
            self.assertIn("dashboard", boot_adm)
            self.assertIn("questionnaires", boot_adm)
            self.assertIsNotNone(boot_adm["documents"])
            boot_rev = get_bootstrap(ctx=rev_ctx)
            self.assertIsNone(boot_rev["documents"])

            bundle = get_questionnaire_details_bundle(qdoc_id, ctx=rev_ctx)
            self.assertIn(ans_id, bundle["items"])
            self.assertEqual(bundle["items"][ans_id]["answer"]["question_text"], "Is TLS 1.3 enforced?")

    def test_20_analytics_overview_org_scoped_and_eval_truthful(self):
        from app.main import get_analytics_overview
        from app.security import RequestContext

        org_a_ctx = RequestContext(
            org_id="org-a", user_id="u-adm", user_name="Alice", email="alice@orga.io", role="admin",
        )
        org_b_ctx = RequestContext(
            org_id="org-b", user_id="u-b", user_name="Carol", email="carol@orgb.io", role="admin",
        )
        ans_id = str(uuid.uuid4())
        self.db.answers[ans_id] = {
            "id": ans_id, "org_id": "org-a", "questionnaire_doc_id": str(uuid.uuid4()),
            "question_index": 1, "question_text": "SOC 2 status?",
            "answer_status": "APPROVED", "risk_level": "LOW",
        }
        cid = str(uuid.uuid4())
        self.db.claims[cid] = {
            "id": cid, "org_id": "org-a", "answer_id": ans_id,
            "claim_index": 0, "claim_text": "SOC 2 Type II verified", "status": "VERIFIED",
        }

        with patch("app.main.get_conn", side_effect=lambda: self.db):
            a_ov = get_analytics_overview(ctx=org_a_ctx)
            b_ov = get_analytics_overview(ctx=org_b_ctx)
            self.assertEqual(a_ov["answer_statuses"].get("APPROVED"), 1)
            self.assertEqual(a_ov["claim_statuses"].get("VERIFIED"), 1)
            self.assertEqual(b_ov["answer_statuses"], {})
            self.assertEqual(b_ov["claim_statuses"], {})
            if a_ov.get("evaluation"):
                self.assertEqual(a_ov["evaluation"]["total_questions"], 60)


if __name__ == "__main__":
    unittest.main()

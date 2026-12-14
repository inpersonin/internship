-- ProofGuard AI — PostgreSQL Schema (10 tables, plain SQL, no ORM)
-- Every table includes org_id for workspace isolation, foreign keys, timestamps, and indexes.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Logical documents (both knowledge_base docs and uploaded questionnaires)
CREATE TABLE IF NOT EXISTS documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    doc_kind TEXT NOT NULL CHECK (doc_kind IN ('knowledge_base', 'questionnaire')),
    title TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'general',
    filename TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('processing', 'active', 'failed')),
    current_version_id UUID NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_documents_org_kind ON documents (org_id, doc_kind);
CREATE INDEX IF NOT EXISTS idx_documents_org_category ON documents (org_id, category);

-- 2. Immutable document versions (re-uploads add a row; never overwrite historical evidence)
CREATE TABLE IF NOT EXISTS document_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    version_number INT NOT NULL,
    file_path TEXT NOT NULL,
    file_hash TEXT NOT NULL,
    file_bytes BYTEA NULL,
    status TEXT NOT NULL DEFAULT 'processing'
        CHECK (status IN ('processing', 'active', 'superseded', 'failed')),
    effective_date DATE NULL,
    expiry_date DATE NULL,
    validity_period TEXT NULL,
    scope_tag TEXT NULL,
    change_type TEXT NOT NULL DEFAULT 'OBSERVED'
        CHECK (change_type IN ('OBSERVED', 'APPROVED', 'SIMULATED')),
    diff_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (document_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_doc_versions_org_doc ON document_versions (org_id, document_id, version_number DESC);

-- 3. Page/section-anchored passages with local embeddings stored as REAL[]
CREATE TABLE IF NOT EXISTS passages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    document_version_id UUID NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
    passage_index INT NOT NULL,
    page_or_section TEXT NOT NULL,
    text TEXT NOT NULL,
    text_hash TEXT NOT NULL,
    embedding REAL[] NULL,
    scope_tag TEXT NULL,
    evidence_date DATE NULL,
    expiry_date DATE NULL,
    validity_period TEXT NULL,
    contains_injection_warning BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_passages_org_version ON passages (org_id, document_version_id);
CREATE INDEX IF NOT EXISTS idx_passages_org_active ON passages (org_id, is_active);

-- 4. Questionnaire rows & live answer state (original drafts preserved in audit_log on every run)
CREATE TABLE IF NOT EXISTS answers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    questionnaire_doc_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    question_index INT NOT NULL,
    sheet_name TEXT NOT NULL,
    row_index INT NOT NULL,
    question_col TEXT NOT NULL,
    answer_col TEXT NOT NULL,
    status_col TEXT NULL,
    citation_col TEXT NULL,
    question_text TEXT NOT NULL,
    detail_mode TEXT NOT NULL DEFAULT 'concise' CHECK (detail_mode IN ('concise', 'detailed')),
    draft_text TEXT NULL,
    edited_text TEXT NULL,
    answer_status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (answer_status IN (
            'PENDING', 'DRAFTED', 'VERIFYING', 'INSUFFICIENT_EVIDENCE',
            'NEEDS_REVIEW', 'APPROVED', 'REJECTED'
        )),
    validity_status TEXT NOT NULL DEFAULT 'CURRENT'
        CHECK (validity_status IN (
            'CURRENT', 'STALE_SOURCE_CHANGED', 'STALE_SOURCE_EXPIRED', 'REVALIDATION_REQUIRED'
        )),
    risk_level TEXT NOT NULL DEFAULT 'MEDIUM'
        CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
    sub_scores JSONB NOT NULL DEFAULT '{}'::jsonb,
    risk_explanation TEXT NULL,
    auditor_verdict TEXT NULL
        CHECK (auditor_verdict IN ('PASSED', 'PASSED_WITH_CAVEATS', 'FAILED', 'INSUFFICIENT_EVIDENCE')),
    auditor_findings JSONB NOT NULL DEFAULT '{}'::jsonb,
    commitment_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
    consistency_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
    attestation_info JSONB NOT NULL DEFAULT '{}'::jsonb,
    reused_from_answer_id UUID NULL REFERENCES answers(id) ON DELETE SET NULL,
    model_info JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_answers_org_qdoc ON answers (org_id, questionnaire_doc_id, question_index);
CREATE INDEX IF NOT EXISTS idx_answers_org_status_risk ON answers (org_id, answer_status, risk_level);
CREATE INDEX IF NOT EXISTS idx_answers_org_qdoc_status_risk ON answers (org_id, questionnaire_doc_id, answer_status, risk_level, question_index);

-- 5. Atomic claims decomposed from an answer
CREATE TABLE IF NOT EXISTS claims (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    answer_id UUID NOT NULL REFERENCES answers(id) ON DELETE CASCADE,
    claim_index INT NOT NULL,
    claim_text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'UNSUPPORTED'
        CHECK (status IN (
            'VERIFIED', 'PARTIALLY_SUPPORTED', 'UNSUPPORTED',
            'CONTRADICTED', 'EXPIRED', 'SCOPE_MISMATCH', 'HUMAN_ATTESTED'
        )),
    applicable_scope TEXT NULL,
    rationale TEXT NULL,
    is_commitment BOOLEAN NOT NULL DEFAULT FALSE,
    commitment_details JSONB NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_claims_org_answer ON claims (org_id, answer_id);
CREATE INDEX IF NOT EXISTS idx_claims_org_status ON claims (org_id, status);

-- 6. Explicit lineage edge table: one citation supports only its own claim
CREATE TABLE IF NOT EXISTS claim_evidence (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    claim_id UUID NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
    passage_id UUID NOT NULL REFERENCES passages(id) ON DELETE RESTRICT,
    document_version_id UUID NOT NULL REFERENCES document_versions(id) ON DELETE RESTRICT,
    relation_type TEXT NOT NULL DEFAULT 'SUPPORTS'
        CHECK (relation_type IN ('SUPPORTS', 'PARTIAL', 'CONTRADICTS', 'SCOPE_LIMIT', 'SLA_BASELINE')),
    similarity_score REAL NOT NULL DEFAULT 0.0,
    evidence_date DATE NULL,
    expiry_date DATE NULL,
    validity_period TEXT NULL,
    evidence_valid_at_check BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_claim_evidence_org_claim ON claim_evidence (org_id, claim_id);
CREATE INDEX IF NOT EXISTS idx_claim_evidence_org_passage ON claim_evidence (org_id, passage_id);
CREATE INDEX IF NOT EXISTS idx_claim_evidence_org_docver ON claim_evidence (org_id, document_version_id);

-- 7. Immutable human approval/rejection records (never overwritten by later source changes)
CREATE TABLE IF NOT EXISTS approvals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    answer_id UUID NOT NULL REFERENCES answers(id) ON DELETE CASCADE,
    decision TEXT NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED')),
    approved_text TEXT NOT NULL,
    approver_name TEXT NOT NULL,
    approver_role TEXT NOT NULL CHECK (approver_role IN ('admin', 'reviewer')),
    was_override BOOLEAN NOT NULL DEFAULT FALSE,
    override_reason TEXT NULL,
    evidence_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
    risk_at_approval TEXT NOT NULL,
    notes TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_approvals_org_answer ON approvals (org_id, answer_id, created_at DESC);

-- 8. Knowledge-gap evidence requests, commitment reviews, and stale revalidation tasks
CREATE TABLE IF NOT EXISTS tasks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    answer_id UUID NULL REFERENCES answers(id) ON DELETE CASCADE,
    task_type TEXT NOT NULL CHECK (task_type IN ('EVIDENCE_GAP', 'COMMITMENT_REVIEW', 'STALE_REVALIDATION')),
    title TEXT NOT NULL,
    missing_evidence TEXT NOT NULL,
    suggested_owner_dept TEXT NOT NULL,
    assigned_owner TEXT NULL,
    priority TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
    due_date DATE NULL,
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'RESOLVED')),
    resolved_by_version_id UUID NULL REFERENCES document_versions(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tasks_org_status_type ON tasks (org_id, status, task_type);
CREATE INDEX IF NOT EXISTS idx_tasks_org_status_priority ON tasks (org_id, status, priority, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tasks_org_answer ON tasks (org_id, answer_id);

-- 9. Append-only per-question and system audit trail (stores every original draft, model, prompt version, edit, approval, export)
CREATE TABLE IF NOT EXISTS audit_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('answer', 'document', 'claim', 'export', 'simulation', 'task', 'user', 'questionnaire')),
    entity_id UUID NOT NULL,
    action TEXT NOT NULL,
    actor TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_log_org_entity ON audit_log (org_id, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_org_action ON audit_log (org_id, action);

-- 10. PostgreSQL LLM response cache (avoids SQLite and protects free-tier API rate limits)
CREATE TABLE IF NOT EXISTS llm_cache (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    cache_key TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    response_text TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (org_id, cache_key)
);

CREATE INDEX IF NOT EXISTS idx_llm_cache_org_key ON llm_cache (org_id, cache_key);

-- 11. Users for real per-account scrypt + HMAC authentication
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'reviewer')),
    password_hash TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_org_role ON users (org_id, role, is_active);

-- 12. Background jobs (questionnaire verification runs & document processing)
CREATE TABLE IF NOT EXISTS jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('run_questionnaire', 'process_document', 'verify_answer')),
    target_id UUID NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
    total INT NOT NULL DEFAULT 0,
    done INT NOT NULL DEFAULT 0,
    failed INT NOT NULL DEFAULT 0,
    current_label TEXT NULL,
    counts JSONB NOT NULL DEFAULT '{}'::jsonb,
    error TEXT NULL,
    processed_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    failed_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    detail_mode TEXT NOT NULL DEFAULT 'concise',
    created_by TEXT NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_jobs_org_status ON jobs (org_id, status, kind, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_jobs_active_run_per_org
    ON jobs (org_id)
    WHERE kind = 'run_questionnaire' AND status IN ('queued', 'running');

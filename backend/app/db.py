"""Plain SQL PostgreSQL access via psycopg (no ORM) with warm Neon connection reuse."""

from contextlib import contextmanager
from pathlib import Path
from queue import Empty, Full, LifoQueue
import time
from typing import Iterator

from app.config import settings

try:
    import psycopg
    from psycopg.rows import dict_row
except ImportError:  # Allows pure-Python unit tests to run even without psycopg installed
    psycopg = None
    dict_row = None


SCHEMA_PATH = Path(__file__).parent / "schema.sql"
_POOL: LifoQueue = LifoQueue(maxsize=8)
_IDLE_CHECK_SECONDS = 30.0


def _open_conn(dsn: str) -> "psycopg.Connection":
    # Disable server-side auto-prepared statements for Neon PgBouncer (-pooler)
    # transaction pooling and allow time for scale-to-zero cold starts.
    clean_dsn = (dsn or "").strip().strip('"').strip("'")
    return psycopg.connect(
        clean_dsn,
        row_factory=dict_row,
        prepare_threshold=None,
        connect_timeout=15,
    )


def _acquire_pooled_conn() -> "psycopg.Connection":
    while True:
        try:
            conn, last_used = _POOL.get_nowait()
        except Empty:
            return _open_conn(settings.DATABASE_URL)

        if conn.closed:
            continue
        if time.monotonic() - last_used > _IDLE_CHECK_SECONDS:
            try:
                conn.execute("SELECT 1")
                conn.commit()
            except Exception:
                try:
                    conn.close()
                except Exception:
                    pass
                continue
        return conn


@contextmanager
def get_conn(direct: bool = False) -> Iterator["psycopg.Connection"]:
    if psycopg is None:
        raise RuntimeError(
            "psycopg is not installed. Run `pip install psycopg[binary]`."
        )
    if direct:
        dsn = settings.DATABASE_URL_UNPOOLED or settings.DATABASE_URL
        conn = _open_conn(dsn)
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        return

    conn = _acquire_pooled_conn()
    try:
        yield conn
        conn.commit()
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        try:
            conn.close()
        except Exception:
            pass
        raise
    else:
        if not conn.closed:
            try:
                _POOL.put_nowait((conn, time.monotonic()))
                return
            except Full:
                pass
        try:
            conn.close()
        except Exception:
            pass


def init_schema() -> None:
    """Apply schema.sql idempotently on startup using the direct (unpooled) connection."""
    with get_conn(direct=True) as conn:
        with conn.cursor() as cur:
            # Skip DDL locks during rolling container restarts if all 12 tables and additive columns exist.
            cur.execute(
                """
                SELECT COUNT(*) AS cnt
                FROM information_schema.tables
                WHERE table_schema = 'public'
                  AND table_name IN (
                      'documents', 'document_versions', 'passages', 'answers',
                      'claims', 'claim_evidence', 'approvals', 'tasks',
                      'audit_log', 'llm_cache', 'users', 'jobs'
                  )
                """
            )
            row = cur.fetchone()
            if row and row["cnt"] == 12:
                cur.execute(
                    """
                    SELECT
                        (SELECT COUNT(*) FROM information_schema.columns
                         WHERE table_schema = 'public'
                           AND ((table_name = 'document_versions' AND column_name = 'file_bytes')
                                OR (table_name = 'documents' AND column_name = 'status')
                                OR (table_name = 'answers' AND column_name = 'attestation_info'))) AS col_cnt,
                        (SELECT COUNT(*) FROM pg_indexes
                         WHERE schemaname = 'public' AND indexname = 'uq_jobs_active_run_per_org') AS idx_cnt,
                        (SELECT COUNT(*) FROM pg_constraint
                         WHERE conname = 'answers_answer_status_check'
                           AND pg_get_constraintdef(oid) LIKE '%%VERIFYING%%') AS ans_chk_cnt,
                        (SELECT COUNT(*) FROM pg_constraint
                         WHERE conname = 'claims_status_check'
                           AND pg_get_constraintdef(oid) LIKE '%%HUMAN_ATTESTED%%') AS claim_chk_cnt,
                        (SELECT COUNT(*) FROM pg_constraint
                         WHERE conname = 'jobs_kind_check'
                           AND pg_get_constraintdef(oid) LIKE '%%verify_answer%%') AS job_chk_cnt,
                        (SELECT COUNT(*) FROM pg_constraint
                         WHERE conname = 'audit_log_entity_type_check'
                           AND pg_get_constraintdef(oid) LIKE '%%user%%') AS audit_chk_cnt
                    """
                )
                chk = cur.fetchone()
                if (
                    chk
                    and chk["col_cnt"] == 3
                    and chk["idx_cnt"] == 1
                    and chk["ans_chk_cnt"] == 1
                    and chk["claim_chk_cnt"] == 1
                    and chk["job_chk_cnt"] == 1
                    and chk["audit_chk_cnt"] == 1
                ):
                    return
                _apply_incremental_migrations(cur)
                return
            sql = SCHEMA_PATH.read_text(encoding="utf-8")
            cur.execute(sql)
            _apply_incremental_migrations(cur)


def _apply_incremental_migrations(cur) -> None:
    """Apply idempotent column/constraint/index upgrades on existing DBs."""
    cur.execute(
        "ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS file_bytes BYTEA NULL"
    )
    cur.execute(
        "ALTER TABLE documents ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'"
    )
    cur.execute(
        "ALTER TABLE answers ADD COLUMN IF NOT EXISTS attestation_info JSONB NOT NULL DEFAULT '{}'::jsonb"
    )
    cur.execute("ALTER TABLE answers DROP CONSTRAINT IF EXISTS answers_answer_status_check")
    cur.execute(
        """
        ALTER TABLE answers ADD CONSTRAINT answers_answer_status_check
        CHECK (answer_status IN (
            'PENDING', 'DRAFTED', 'VERIFYING', 'INSUFFICIENT_EVIDENCE',
            'NEEDS_REVIEW', 'APPROVED', 'REJECTED'
        ))
        """
    )
    cur.execute("ALTER TABLE claims DROP CONSTRAINT IF EXISTS claims_status_check")
    cur.execute(
        """
        ALTER TABLE claims ADD CONSTRAINT claims_status_check
        CHECK (status IN (
            'VERIFIED', 'PARTIALLY_SUPPORTED', 'UNSUPPORTED',
            'CONTRADICTED', 'EXPIRED', 'SCOPE_MISMATCH', 'HUMAN_ATTESTED'
        ))
        """
    )
    cur.execute("ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_kind_check")
    cur.execute(
        """
        ALTER TABLE jobs ADD CONSTRAINT jobs_kind_check
        CHECK (kind IN ('run_questionnaire', 'process_document', 'verify_answer'))
        """
    )
    cur.execute("ALTER TABLE audit_log DROP CONSTRAINT IF EXISTS audit_log_entity_type_check")
    cur.execute(
        """
        ALTER TABLE audit_log ADD CONSTRAINT audit_log_entity_type_check
        CHECK (entity_type IN ('answer', 'document', 'claim', 'export', 'simulation', 'task', 'user', 'questionnaire'))
        """
    )
    # Fail out any stale duplicate active runs before installing unique partial index
    cur.execute(
        """
        WITH ranked AS (
            SELECT id, ROW_NUMBER() OVER (PARTITION BY org_id ORDER BY started_at DESC) AS rn
            FROM jobs
            WHERE kind = 'run_questionnaire' AND status IN ('queued', 'running')
        )
        UPDATE jobs SET status = 'failed', finished_at = NOW(), error = 'Superseded by uniqueness migration'
        WHERE id IN (SELECT id FROM ranked WHERE rn > 1)
        """
    )
    cur.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_jobs_active_run_per_org
        ON jobs (org_id)
        WHERE kind = 'run_questionnaire' AND status IN ('queued', 'running')
        """
    )


def check_db_health() -> tuple[bool, str]:
    if psycopg is None:
        return False, "psycopg driver not installed"
    try:
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1 AS ok")
                row = cur.fetchone()
                return bool(row and row["ok"] == 1), "connected"
    except Exception as exc:
        return False, f"connection error ({type(exc).__name__})"

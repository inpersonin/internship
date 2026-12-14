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
                    SELECT COUNT(*) AS col_cnt
                    FROM information_schema.columns
                    WHERE table_schema = 'public'
                      AND (
                        (table_name = 'document_versions' AND column_name = 'file_bytes')
                        OR (table_name = 'documents' AND column_name = 'status')
                      )
                    """
                )
                col_row = cur.fetchone()
                if col_row and col_row["col_cnt"] == 2:
                    return
                cur.execute(
                    "ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS file_bytes BYTEA NULL"
                )
                cur.execute(
                    "ALTER TABLE documents ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'"
                )
                return
            sql = SCHEMA_PATH.read_text(encoding="utf-8")
            cur.execute(sql)
            cur.execute(
                "ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS file_bytes BYTEA NULL"
            )
            cur.execute(
                "ALTER TABLE documents ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'"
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

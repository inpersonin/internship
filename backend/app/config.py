"""Application configuration loaded strictly from environment variables."""

import os
from pathlib import Path
import sys


def _load_env_files() -> None:
    """Load .env and .env.local without overriding real environment variables."""
    repo_root = Path(__file__).resolve().parents[2]
    candidates = [
        repo_root / ".env",
        repo_root / ".env.local",
        Path.cwd() / ".env",
        Path.cwd() / ".env.local",
    ]
    merged: dict[str, str] = {}
    seen: set[Path] = set()
    for path in candidates:
        resolved = path.resolve()
        if resolved in seen or not resolved.is_file():
            continue
        seen.add(resolved)
        for raw_line in resolved.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            if line.startswith("export "):
                line = line[7:].strip()
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip()
            if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
                val = val[1:-1]
            if key:
                merged[key] = val
    for key, val in merged.items():
        os.environ.setdefault(key, val)


_load_env_files()


def _parse_origins(raw: str) -> list[str]:
    return [o.strip() for o in raw.split(",") if o.strip()]


class Settings:
    DATABASE_URL: str = os.getenv(
        "DATABASE_URL",
        "postgresql://postgres:postgres@localhost:5432/proofguard",
    )
    DATABASE_URL_UNPOOLED: str = os.getenv(
        "DATABASE_URL_UNPOOLED",
        DATABASE_URL,
    )
    NEON_BRANCH: str = os.getenv("NEON_BRANCH", "")
    NEON_BRANCH_ID: str = os.getenv("NEON_BRANCH_ID", "")
    ALLOWED_ORIGINS: list[str] = _parse_origins(
        os.getenv(
            "ALLOWED_ORIGINS",
            "http://localhost:5173,http://127.0.0.1:5173,https://inpersonin.github.io",
        )
    )
    ALLOWED_ORIGIN_REGEX: str = os.getenv(
        "ALLOWED_ORIGIN_REGEX",
        r"^https://.*\.vercel\.app$",
    )
    UPLOAD_DIR: Path = Path(os.getenv("UPLOAD_DIR", "./storage/uploads")).resolve()
    MAX_UPLOAD_MB: int = int(os.getenv("MAX_UPLOAD_MB", "15"))

    # Demo workspace guardrails to protect free-tier quota & Space storage
    DEMO_MAX_UPLOAD_MB: int = int(os.getenv("DEMO_MAX_UPLOAD_MB", "2"))
    DEMO_MAX_KB_DOCS: int = int(os.getenv("DEMO_MAX_KB_DOCS", "20"))
    DEMO_MAX_QUESTIONNAIRES: int = int(os.getenv("DEMO_MAX_QUESTIONNAIRES", "5"))
    DEMO_MAX_USERS: int = int(os.getenv("DEMO_MAX_USERS", "6"))
    DEMO_RUN_COOLDOWN_SECONDS: int = int(os.getenv("DEMO_RUN_COOLDOWN_SECONDS", "60"))
    DEMO_DAILY_RUN_CAP: int = int(os.getenv("DEMO_DAILY_RUN_CAP", "15"))

    EMBEDDING_MODEL: str = os.getenv("EMBEDDING_MODEL", "BAAI/bge-small-en-v1.5")

    LLM_PROVIDER: str = os.getenv("LLM_PROVIDER", "mock")
    GENERATOR_API_KEY: str = os.getenv("GENERATOR_API_KEY", "")
    GENERATOR_MODEL: str = os.getenv("GENERATOR_MODEL", "llama-3.3-70b-versatile")
    GENERATOR_BASE_URL: str = os.getenv(
        "GENERATOR_BASE_URL", "https://api.groq.com/openai/v1"
    )

    AUDITOR_BACKEND: str = os.getenv("AUDITOR_BACKEND", "mock")
    AUDITOR_API_KEY: str = os.getenv("AUDITOR_API_KEY", "")
    AUDITOR_MODEL: str = os.getenv("AUDITOR_MODEL", "gemini-3.5-flash")
    LOCAL_QWEN_MODEL: str = os.getenv("LOCAL_QWEN_MODEL", "Qwen/Qwen2.5-1.5B-Instruct")

    PROMPT_VERSION: str = os.getenv("PROMPT_VERSION", "v1")

    AUTH_SECRET: str = os.getenv("AUTH_SECRET", "")
    TOKEN_TTL_SECONDS: int = int(os.getenv("TOKEN_TTL_SECONDS", str(12 * 3600)))
    SEED_ADMIN_EMAIL: str = os.getenv("SEED_ADMIN_EMAIL", "admin@clouddesk.io")
    SEED_ADMIN_PASSWORD: str = os.getenv("SEED_ADMIN_PASSWORD", "")
    SEED_REVIEWER_EMAIL: str = os.getenv("SEED_REVIEWER_EMAIL", "reviewer@clouddesk.io")
    SEED_REVIEWER_PASSWORD: str = os.getenv("SEED_REVIEWER_PASSWORD", "")
    DEMO_ADMIN_EMAIL: str = os.getenv("DEMO_ADMIN_EMAIL", "demo-admin@proofguard.demo")
    DEMO_ADMIN_PASSWORD: str = os.getenv("DEMO_ADMIN_PASSWORD", "DemoAdmin!2026")
    DEMO_REVIEWER_EMAIL: str = os.getenv("DEMO_REVIEWER_EMAIL", "demo-reviewer@proofguard.demo")
    DEMO_REVIEWER_PASSWORD: str = os.getenv("DEMO_REVIEWER_PASSWORD", "DemoReviewer!2026")

    ALLOWED_KB_EXTENSIONS: set[str] = {".pdf", ".docx", ".txt", ".csv"}
    ALLOWED_QUESTIONNAIRE_EXTENSIONS: set[str] = {".xlsx", ".csv"}

    @staticmethod
    def is_test_mode() -> bool:
        return (
            "pytest" in sys.modules
            or os.getenv("PROOFGUARD_TEST_MODE", "").strip().lower() in ("1", "true", "yes")
        )

    def validate_auth_secret(self, override_secret: str | None = None) -> str:
        """Enforce >=32 char AUTH_SECRET in non-test mode instead of random per-process fallback."""
        secret = self.AUTH_SECRET if override_secret is None else override_secret
        if self.is_test_mode():
            return secret or "pytest-deterministic-auth-secret-key-2026"
        if not secret or len(secret.strip()) < 32:
            raise RuntimeError(
                "AUTH_SECRET is missing or shorter than 32 characters. "
                "Set a strong random AUTH_SECRET (e.g. 64 hex chars) before starting the server."
            )
        return secret

    def model_disclosure(self) -> dict:
        """Transparently disclose active models and external data handling."""
        return {
            "embedding_model": f"{self.EMBEDDING_MODEL} (local Hugging Face)",
            "generator_provider": self.LLM_PROVIDER,
            "generator_model": (
                "deterministic-mock" if self.LLM_PROVIDER == "mock" else self.GENERATOR_MODEL
            ),
            "auditor_backend": self.AUDITOR_BACKEND,
            "auditor_model": (
                "deterministic-mock"
                if self.AUDITOR_BACKEND == "mock"
                else (
                    self.LOCAL_QWEN_MODEL
                    if self.AUDITOR_BACKEND == "local_qwen"
                    else self.AUDITOR_MODEL
                )
            ),
            "prompt_version": self.PROMPT_VERSION,
            "data_handling_note": (
                "When using external free-tier LLM APIs (e.g. Groq / Gemini API), "
                "retrieved document passages and questionnaire text are transmitted to "
                "those providers. Use synthetic data only; do not upload confidential "
                "or regulated customer data."
            ),
        }


settings = Settings()
settings.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

"""Pytest session fixture: force deterministic offline mock backends regardless of .env.local."""

import os

os.environ["EMBEDDING_BACKEND"] = "hash_test"
os.environ["LLM_PROVIDER"] = "mock"
os.environ["AUDITOR_BACKEND"] = "mock"
os.environ["AUTH_SECRET"] = "pytest-deterministic-auth-secret-key-2026"
os.environ["PROOFGUARD_TEST_MODE"] = "1"

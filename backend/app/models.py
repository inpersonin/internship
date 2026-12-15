"""Pydantic schemas for ProofGuard AI API."""

from datetime import date
from typing import Any, Optional
from pydantic import BaseModel, Field


class HealthResponse(BaseModel):
    status: str
    database: str
    embedding_status: str = "ready"
    models: dict[str, Any]
    auth_notice: str = "Session authentication via scrypt + HMAC-SHA256 Bearer tokens."


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=200)
    password: str = Field(..., min_length=1, max_length=200)
    role: str = Field(..., pattern="^(admin|reviewer)$")


class CreateUserRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=200)
    name: str = Field(..., min_length=1, max_length=120)
    password: str = Field(..., min_length=8, max_length=200)
    role: str = Field(default="reviewer", pattern="^(admin|reviewer)$")


class UpdateUserRequest(BaseModel):
    is_active: Optional[bool] = None
    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    role: Optional[str] = Field(default=None, pattern="^(admin|reviewer)$")


class DocumentMetadataUpdate(BaseModel):
    effective_date: Optional[date] = None
    expiry_date: Optional[date] = None
    validity_period: Optional[str] = None
    scope_tag: Optional[str] = None
    category: Optional[str] = None


class PassageMetadataUpdate(BaseModel):
    evidence_date: Optional[date] = None
    expiry_date: Optional[date] = None
    validity_period: Optional[str] = None
    scope_tag: Optional[str] = None


class AnswerEditRequest(BaseModel):
    edited_text: str = Field(..., min_length=1)
    detail_mode: Optional[str] = Field(default=None, pattern="^(concise|detailed)$")
    attest_without_evidence: bool = False
    attestation_reason: Optional[str] = Field(default=None, max_length=1000)


class AnswerReviewRequest(BaseModel):
    decision: str = Field(..., pattern="^(APPROVED|REJECTED)$")
    notes: Optional[str] = None
    override_blocked: bool = False
    override_reason: Optional[str] = None


class TaskCreateRequest(BaseModel):
    answer_id: Optional[str] = None
    task_type: str = Field(default="EVIDENCE_GAP", pattern="^(EVIDENCE_GAP|COMMITMENT_REVIEW|STALE_REVALIDATION)$")
    title: str = Field(..., min_length=3, max_length=200)
    missing_evidence: str = Field(..., min_length=5, max_length=2000)
    suggested_owner_dept: str = Field(default="Security & Compliance", min_length=2, max_length=120)
    priority: str = Field(default="HIGH", pattern="^(LOW|MEDIUM|HIGH|CRITICAL)$")


class TaskUpdateRequest(BaseModel):
    assigned_owner: Optional[str] = None
    priority: Optional[str] = Field(default=None, pattern="^(LOW|MEDIUM|HIGH|CRITICAL)$")
    due_date: Optional[date] = None
    status: Optional[str] = Field(default=None, pattern="^(OPEN|IN_PROGRESS|RESOLVED)$")


class WhatIfRequest(BaseModel):
    hypothetical_change: str = Field(..., min_length=5, max_length=500)
    questionnaire_doc_id: Optional[str] = None


class SaveSimulationRequest(BaseModel):
    hypothetical_change: str = Field(..., min_length=3, max_length=500)
    title: Optional[str] = Field(default=None, max_length=140)
    questionnaire_doc_id: Optional[str] = None
    result: dict

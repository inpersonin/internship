"""Pydantic schemas for ProofGuard AI API."""

from datetime import date, datetime
from typing import Any, Optional
from pydantic import BaseModel, Field


class HealthResponse(BaseModel):
    status: str
    database: str
    models: dict[str, Any]
    auth_notice: str = "Demo role switch via X-Role / X-User headers — not real authentication."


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


class AnswerReviewRequest(BaseModel):
    decision: str = Field(..., pattern="^(APPROVED|REJECTED)$")
    notes: Optional[str] = None
    override_blocked: bool = False
    override_reason: Optional[str] = None


class TaskUpdateRequest(BaseModel):
    assigned_owner: Optional[str] = None
    priority: Optional[str] = Field(default=None, pattern="^(LOW|MEDIUM|HIGH|CRITICAL)$")
    due_date: Optional[date] = None
    status: Optional[str] = Field(default=None, pattern="^(OPEN|IN_PROGRESS|RESOLVED)$")


class WhatIfRequest(BaseModel):
    hypothetical_change: str = Field(..., min_length=5, max_length=500)
    questionnaire_doc_id: Optional[str] = None

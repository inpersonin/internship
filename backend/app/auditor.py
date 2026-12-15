"""Independent Second-Pass Auditor.

Uses a separate adversarial prompt and a DIFFERENT model from the generator:
- Default live backend: Gemini API (`AUDITOR_BACKEND=gemini`, `AUDITOR_MODEL=gemini-3.5-flash`).
- Optional local judge: Hugging Face `Qwen/Qwen2.5-1.5B-Instruct` (`AUDITOR_BACKEND=local_qwen`).
- Offline tests: deterministic adversarial mock (`AUDITOR_BACKEND=mock`).
"""

import json
import re
from typing import Optional

from app.config import settings
from app.llm_client import LLMClient, load_prompt
from app.security import wrap_untrusted_evidence

_LOCAL_QWEN_PIPE = None


def _run_local_qwen(system_prompt: str, user_prompt: str) -> str:
    global _LOCAL_QWEN_PIPE
    if _LOCAL_QWEN_PIPE is None:
        from transformers import pipeline

        _LOCAL_QWEN_PIPE = pipeline(
            "text-generation",
            model=settings.LOCAL_QWEN_MODEL,
            device_map="auto",
        )
    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]
    out = _LOCAL_QWEN_PIPE(messages, max_new_tokens=300, do_sample=False)
    generated = out[0]["generated_text"]
    if isinstance(generated, list):
        return generated[-1].get("content", "")
    return str(generated)


def _deterministic_adversarial_audit(
    question_text: str,
    draft_text: Optional[str],
    claims: list[dict],
    commitment_flags: list[dict],
    retrieved_passages: list[dict],
) -> dict:
    """Adversarial rule-driven audit that actively tries to disprove the draft."""
    evidence_examined = [
        f"{p.get('doc_title', 'Doc')} ({p.get('page_or_section', 'Section')})"
        for p in retrieved_passages[:4]
        if not p.get("contains_injection_warning")
    ]

    if not draft_text or not draft_text.strip():
        return {
            "verdict": "INSUFFICIENT_EVIDENCE",
            "challenge": "No draft answer exists because retrieved evidence does not answer the question.",
            "evidence_examined": evidence_examined,
            "missing_info": f"Authoritative policy/report answering: '{question_text}'.",
            "severity": "HIGH",
            "suggested_correction": "Keep flagged as INSUFFICIENT_EVIDENCE and assign an evidence-gap task.",
        }

    if not claims:
        return {
            "verdict": "FAILED",
            "challenge": "Answer contains zero verifiable factual claims.",
            "evidence_examined": evidence_examined,
            "missing_info": f"Complete factual response grounded in KB evidence for: '{question_text}'.",
            "severity": "HIGH",
            "suggested_correction": "Replace with specific, evidence-grounded claims or use explicit human attestation.",
        }

    d_low = draft_text.lower()
    challenges: list[str] = []
    missing: list[str] = []
    corrections: list[str] = []
    severity = "LOW"
    verdict = "PASSED"

    # 1. Check claim-level hard failures
    for c in claims:
        st = c["status"]
        if st == "CONTRADICTED":
            challenges.append(f"Contradicted claim: '{c['claim_text']}' — {c['rationale']}")
            corrections.append("Remove or rewrite the contradicted assertion to match the exact source passage.")
            severity = "CRITICAL"
            verdict = "FAILED"
        elif st == "EXPIRED":
            challenges.append(f"Expired evidence used for '{c['claim_text']}' — {c['rationale']}")
            missing.append("Current, non-expired recertification or updated document.")
            if severity != "CRITICAL":
                severity = "HIGH"
            verdict = "FAILED"
        elif st == "SCOPE_MISMATCH":
            challenges.append(f"Overgeneralization detected in '{c['claim_text']}' — {c['rationale']}")
            corrections.append(f"Explicitly narrow the answer to the documented scope: {c.get('applicable_scope')}.")
            if severity not in ("CRITICAL",):
                severity = "HIGH"
            verdict = "FAILED"
        elif st == "UNSUPPORTED":
            challenges.append(f"Unsupported assertion: '{c['claim_text']}' lacks backing evidence in retrieved passages.")
            missing.append(f"Direct passage proving: '{c['claim_text']}'.")
            if severity not in ("CRITICAL",):
                severity = "HIGH"
            verdict = "FAILED"

    # 2. Check planned vs implemented controls (e.g. WAL archiving / automated DNS failover)
    if ("wal archiving" in d_low or "automated dns failover" in d_low) and not any(
        w in d_low for w in ("planned", "roadmap", "not yet", "not currently")
    ):
        challenges.append("Conflates a planned/roadmap capability with an implemented production control.")
        corrections.append("State explicitly that this control is planned on the roadmap and NOT yet implemented.")
        severity = "HIGH" if severity != "CRITICAL" else severity
        verdict = "FAILED"

    # 3. Check internal DR targets vs measured results / contractual commitment
    if ("4 hour" in d_low or "1 hour" in d_low) and ("rto" in d_low or "rpo" in d_low):
        if "6 hours 20" not in d_low and "measured" not in d_low:
            challenges.append(
                "Cites planned RTO/RPO targets (4h/1h) while omitting actual measured DR test results (6h 20m / 2h 15m)."
            )
            corrections.append("Include both planned targets (4h/1h) and measured April 2026 results (6h 20m / 2h 15m), noting they are internal objectives, not contractual SLAs.")
            if verdict == "PASSED":
                verdict = "PASSED_WITH_CAVEATS"
                severity = "MEDIUM"

    # 4. Check critical/high commitment expansions
    for f in commitment_flags:
        if f.get("risk_class") == "CRITICAL":
            challenges.append(f"Critical commitment expansion ({f['commitment_type']}): {f['explanation']}")
            corrections.append("Edit the draft to remove the expanded or unverified contractual commitment.")
            severity = "CRITICAL"
            verdict = "FAILED"
        elif f.get("risk_class") == "HIGH" and verdict == "PASSED":
            challenges.append(f"High-risk commitment phrasing ({f['commitment_type']}): {f['explanation']}")
            verdict = "PASSED_WITH_CAVEATS"
            severity = "MEDIUM"

    # 5. Partially supported or human-attested claims -> caveats (never clean PASSED)
    if verdict == "PASSED" and any(c["status"] == "HUMAN_ATTESTED" for c in claims):
        challenges.append("Contains human-attested claims without backing document evidence.")
        verdict = "PASSED_WITH_CAVEATS"
        severity = "MEDIUM"
    if verdict == "PASSED" and any(c["status"] == "PARTIALLY_SUPPORTED" for c in claims):
        challenges.append("One or more claims are only partially supported by retrieved passages.")
        verdict = "PASSED_WITH_CAVEATS"
        severity = "MEDIUM"

    if verdict == "PASSED":
        challenges.append("No contradictions, expiry violations, scope overgeneralizations, or commitment expansions found.")

    return {
        "verdict": verdict,
        "challenge": " ".join(challenges),
        "evidence_examined": evidence_examined,
        "missing_info": " ".join(missing),
        "severity": severity,
        "suggested_correction": " ".join(corrections) if corrections else "No correction required.",
    }


def audit_answer(
    question_text: str,
    draft_text: Optional[str],
    claims: list[dict],
    commitment_flags: list[dict],
    retrieved_passages: list[dict],
    org_id: str = "clouddesk",
    cache_getter=None,
    cache_setter=None,
    backend_override: Optional[str] = None,
) -> dict:
    """Run independent second-pass adversarial audit using a separate model/prompt."""
    backend = (backend_override or settings.AUDITOR_BACKEND).strip().lower()
    base_result = _deterministic_adversarial_audit(
        question_text, draft_text, claims, commitment_flags, retrieved_passages
    )

    model_used = (
        "deterministic-adversarial-mock"
        if backend == "mock"
        else (settings.LOCAL_QWEN_MODEL if backend == "local_qwen" else settings.AUDITOR_MODEL)
    )

    # If live Gemini API or local Qwen auditor is enabled and we have a draft, run it too
    # (never allowing the LLM to downgrade a deterministic FAILED verdict).
    if (
        draft_text
        and backend in ("gemini", "local_qwen")
        and base_result["verdict"] not in ("FAILED", "INSUFFICIENT_EVIDENCE")
    ):
        sys_p = load_prompt("audit_answer")
        user_p = (
            f"QUESTION: {question_text}\n"
            f"DRAFT ANSWER: {draft_text}\n\n"
            f"{wrap_untrusted_evidence(retrieved_passages[:4])}"
        )
        raw_out = ""
        try:
            if backend == "gemini":
                aud_client = LLMClient(
                    provider="gemini",
                    model=settings.AUDITOR_MODEL,
                    api_key=settings.AUDITOR_API_KEY,
                    cache_getter=cache_getter,
                    cache_setter=cache_setter,
                )
                raw_out = aud_client.complete(sys_p, user_p, org_id=org_id, task_hint="audit")["text"]
            elif backend == "local_qwen":
                raw_out = _run_local_qwen(sys_p, user_p)

            parsed = json.loads(re.search(r"\{.*\}", raw_out, re.S).group(0))
            llm_verdict = parsed.get("verdict", "").upper()
            severity_rank = {"LOW": 0, "MEDIUM": 1, "HIGH": 2, "CRITICAL": 3}
            verdict_rank = {"PASSED": 0, "PASSED_WITH_CAVEATS": 1, "FAILED": 2, "INSUFFICIENT_EVIDENCE": 2}

            if llm_verdict in verdict_rank and verdict_rank[llm_verdict] > verdict_rank[base_result["verdict"]]:
                base_result["verdict"] = llm_verdict
            if parsed.get("challenge"):
                base_result["challenge"] = f"{parsed['challenge']} | Rule check: {base_result['challenge']}"
            if parsed.get("missing_info"):
                base_result["missing_info"] = parsed["missing_info"]
            if parsed.get("suggested_correction"):
                base_result["suggested_correction"] = parsed["suggested_correction"]
            if parsed.get("severity") in severity_rank and severity_rank[parsed["severity"]] > severity_rank[base_result["severity"]]:
                base_result["severity"] = parsed["severity"]
        except Exception:
            # Keep deterministic adversarial audit intact if live model call fails or returns non-JSON
            base_result["fallback"] = True

    base_result["auditor_backend"] = backend
    base_result["auditor_model"] = model_used
    return base_result

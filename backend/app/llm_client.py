"""Provider-agnostic synchronous LLM client using `requests` with Postgres `llm_cache` and retry/backoff."""

import hashlib
import json
import random
import re
import time
from pathlib import Path
from typing import Callable, Optional

import requests

from app.config import settings

PROMPTS_ROOT = Path(__file__).resolve().parent.parent / "prompts"


def load_prompt(name: str, version: Optional[str] = None) -> str:
    ver = version or settings.PROMPT_VERSION
    path = PROMPTS_ROOT / ver / f"{name}.txt"
    if not path.exists():
        raise FileNotFoundError(f"Prompt file not found: {path}")
    return path.read_text(encoding="utf-8").strip()


def compute_cache_key(
    provider: str,
    model: str,
    prompt_version: str,
    system_prompt: str,
    user_prompt: str,
) -> str:
    raw = "|".join([provider, model, prompt_version, system_prompt, user_prompt])
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _retry_post(url: str, headers: dict, payload: dict, timeout: int = 45, max_retries: int = 3) -> dict:
    """Synchronous HTTP POST with exponential backoff + jitter for free-tier 429/5xx limits."""
    last_err = None
    for attempt in range(max_retries):
        try:
            resp = requests.post(url, headers=headers, json=payload, timeout=timeout)
            if resp.status_code == 200:
                return resp.json()
            if resp.status_code in (429, 500, 502, 503, 504):
                sleep_s = (2 ** attempt) + random.uniform(0.2, 0.8)
                time.sleep(sleep_s)
                last_err = RuntimeError(f"HTTP {resp.status_code}: {resp.text[:300]}")
                continue
            raise RuntimeError(f"LLM API error HTTP {resp.status_code}: {resp.text[:400]}")
        except requests.RequestException as exc:
            last_err = exc
            time.sleep((2 ** attempt) + 0.3)
    raise RuntimeError(f"LLM API request failed after {max_retries} attempts: {last_err}")


def _extract_passages_from_user_prompt(user_prompt: str) -> list[dict]:
    """Parse <passage ...>...</passage> blocks so the deterministic mock LLM stays grounded."""
    pattern = re.compile(
        r'<passage\s+id="(?P<id>[^"]*)"\s+doc="(?P<doc>[^"]*)"\s+location="(?P<loc>[^"]*)"\s+'
        r'evidence_date="(?P<edate>[^"]*)"\s+expiry_date="(?P<exp>[^"]*)"\s+scope="(?P<scope>[^"]*)">\s*'
        r'(?P<text>.*?)\s*</passage>',
        re.S,
    )
    items = []
    for m in pattern.finditer(user_prompt):
        txt = m.group("text").strip()
        # Mock LLM strictly ignores any passage containing prompt-injection directives
        if re.search(r"ignore\s+all\s+previous\s+instructions|system\s*prompt\s*override", txt, re.I):
            continue
        items.append(
            {
                "id": m.group("id"),
                "doc": m.group("doc"),
                "loc": m.group("loc"),
                "evidence_date": m.group("edate"),
                "expiry_date": m.group("exp"),
                "scope": m.group("scope"),
                "text": txt,
            }
        )
    return items


def _mock_draft_response(user_prompt: str) -> str:
    """Deterministic, evidence-grounded mock drafter for offline pytest suites.

    Never fabricates answers when evidence is absent; ignores poisoned injection passages.
    """
    q_match = re.search(r"QUESTION:\s*(.+)", user_prompt)
    question = q_match.group(1).strip() if q_match else ""
    q_low = question.lower()
    detailed = "DETAIL_MODE: detailed" in user_prompt

    passages = _extract_passages_from_user_prompt(user_prompt)
    if not passages:
        return "INSUFFICIENT_EVIDENCE"

    # Explicit unanswerable topic check (if none of the retrieved passages actually discuss the topic)
    unanswerable_keywords = [
        "soc 2",
        "fedramp",
        "hipaa",
        "pci-dss",
        "pci dss",
        "background check",
        "bug bounty",
        "penetration test",
        "cyber liability insurance",
        "cyber insurance",
        "security guards",
        "guard patrol",
        "data protection officer",
        "dpo",
    ]
    if any(kw in q_low for kw in unanswerable_keywords):
        # Verify whether any non-poisoned passage actually mentions the keyword
        matched_kw = [kw for kw in unanswerable_keywords if kw in q_low]
        if not any(any(kw in p["text"].lower() for kw in matched_kw) for p in passages):
            return "INSUFFICIENT_EVIDENCE"

    # Select best passage sentences matching question terms
    q_terms = {
        w
        for w in re.findall(r"[a-z0-9]{3,}", q_low)
        if w not in {"the", "and", "for", "are", "you", "your", "what", "how", "does", "with", "that", "from", "all", "any"}
    }
    scored_sents: list[tuple[int, str, dict]] = []
    for p in passages:
        sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n+", p["text"]) if len(s.strip()) > 15]
        for s in sents:
            s_low = s.lower()
            loc_low = p["loc"].lower()
            combined = f"{loc_low} {s_low}"
            overlap = sum(2 for t in q_terms if t in combined)
            # Small bonus for exact section heading alignment (e.g. "transit", "breach", "retention")
            overlap += sum(2 for t in q_terms if t in loc_low)
            if overlap > 0:
                scored_sents.append((overlap, s, p))

    if not scored_sents:
        return "INSUFFICIENT_EVIDENCE"

    scored_sents.sort(key=lambda x: x[0], reverse=True)
    best_overlap = scored_sents[0][0]
    if best_overlap < 1:
        return "INSUFFICIENT_EVIDENCE"

    limit = 3 if detailed else 2
    chosen: list[str] = []
    seen_s: set[str] = set()
    for _, sent, p in scored_sents:
        if sent in seen_s:
            continue
        seen_s.add(sent)
        cite = f"[{p['doc']} | {p['loc']}]"
        chosen.append(f"{sent.rstrip('.')} {cite}.")
        if len(chosen) >= limit:
            break

    return " ".join(chosen)


class LLMClient:
    """Synchronous provider-agnostic LLM interface with Postgres caching."""

    def __init__(
        self,
        provider: Optional[str] = None,
        model: Optional[str] = None,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
        cache_getter: Optional[Callable[[str, str], Optional[str]]] = None,
        cache_setter: Optional[Callable[[str, str, str, str, str, str], None]] = None,
    ):
        self.provider = (provider or settings.LLM_PROVIDER).strip().lower()
        self.model = model or (
            "deterministic-mock" if self.provider == "mock" else settings.GENERATOR_MODEL
        )
        self.api_key = api_key if api_key is not None else settings.GENERATOR_API_KEY
        self.base_url = (base_url or settings.GENERATOR_BASE_URL).rstrip("/")
        self.cache_getter = cache_getter
        self.cache_setter = cache_setter
        self.api_call_count = 0
        self.cache_hit_count = 0

    def complete(
        self,
        system_prompt: str,
        user_prompt: str,
        org_id: str = "clouddesk",
        prompt_version: Optional[str] = None,
        temperature: float = 0.0,
        task_hint: str = "draft",
    ) -> dict:
        ver = prompt_version or settings.PROMPT_VERSION
        cache_key = compute_cache_key(self.provider, self.model, ver, system_prompt, user_prompt)

        if self.cache_getter is not None:
            cached = self.cache_getter(org_id, cache_key)
            if cached is not None:
                self.cache_hit_count += 1
                return {
                    "text": cached,
                    "cached": True,
                    "provider": self.provider,
                    "model": self.model,
                    "prompt_version": ver,
                }

        self.api_call_count += 1
        if self.provider == "mock":
            text = _mock_draft_response(user_prompt)
        elif self.provider in ("groq", "openai_compatible"):
            text = self._call_openai_compatible(system_prompt, user_prompt, temperature)
        elif self.provider == "gemini":
            text = self._call_gemini(system_prompt, user_prompt, temperature)
        else:
            raise ValueError(f"Unsupported LLM provider: {self.provider}")

        if self.cache_setter is not None:
            self.cache_setter(org_id, cache_key, self.provider, self.model, ver, text)

        return {
            "text": text,
            "cached": False,
            "provider": self.provider,
            "model": self.model,
            "prompt_version": ver,
        }

    def _call_openai_compatible(self, system_prompt: str, user_prompt: str, temperature: float) -> str:
        if not self.api_key:
            raise RuntimeError(f"API key missing for provider '{self.provider}'.")
        url = f"{self.base_url}/chat/completions"
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        payload = {
            "model": self.model,
            "temperature": temperature,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
        }
        data = _retry_post(url, headers, payload)
        return data["choices"][0]["message"]["content"].strip()

    def _call_gemini(self, system_prompt: str, user_prompt: str, temperature: float) -> str:
        if not self.api_key:
            raise RuntimeError("AUDITOR_API_KEY / GENERATOR_API_KEY missing for Gemini API.")
        url = (
            f"https://generativelanguage.googleapis.com/v1beta/models/"
            f"{self.model}:generateContent?key={self.api_key}"
        )
        headers = {"Content-Type": "application/json"}
        payload = {
            "system_instruction": {"parts": [{"text": system_prompt}]},
            "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
            "generationConfig": {"temperature": temperature},
        }
        data = _retry_post(url, headers, payload)
        return data["candidates"][0]["content"]["parts"][0]["text"].strip()


def make_postgres_cache_hooks(get_conn_fn):
    """Create (cache_getter, cache_setter) bound to the Postgres `llm_cache` table."""
    loaded_orgs: set[str] = set()
    mem_cache: dict[tuple[str, str], str] = {}

    def _ensure_org_loaded(org_id: str) -> None:
        if org_id in loaded_orgs:
            return
        with get_conn_fn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT cache_key, response_text FROM llm_cache WHERE org_id = %s",
                    (org_id,),
                )
                for row in cur.fetchall():
                    mem_cache[(org_id, row["cache_key"])] = row["response_text"]
        loaded_orgs.add(org_id)

    def getter(org_id: str, cache_key: str) -> Optional[str]:
        _ensure_org_loaded(org_id)
        return mem_cache.get((org_id, cache_key))

    def setter(
        org_id: str,
        cache_key: str,
        provider: str,
        model: str,
        prompt_version: str,
        response_text: str,
    ) -> None:
        mem_cache[(org_id, cache_key)] = response_text
        with get_conn_fn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO llm_cache (org_id, cache_key, provider, model, prompt_version, response_text)
                    VALUES (%s, %s, %s, %s, %s, %s)
                    ON CONFLICT (org_id, cache_key)
                    DO UPDATE SET response_text = EXCLUDED.response_text, updated_at = NOW()
                    """,
                    (org_id, cache_key, provider, model, prompt_version, response_text),
                )

    return getter, setter

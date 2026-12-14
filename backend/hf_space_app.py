"""Hugging Face Gradio Space entrypoint hosting ProofGuard AI FastAPI + Gradio status UI."""

import os
import spaces
import gradio as gr
import uvicorn

from app.config import settings
from app.db import check_db_health
from app.embeddings import embed_query
from app.main import app as fastapi_app


@spaces.GPU
def warmup_embeddings_gpu(sample_text: str) -> str:
    vec = embed_query(sample_text or "AES-256 encryption at rest")
    return f"Embedded {len(vec)}-dim vector using {settings.EMBEDDING_MODEL}"


def get_status_markdown() -> str:
    db_ok, db_msg = check_db_health()
    models = settings.model_disclosure()
    return (
        "## ProofGuard AI — Backend & Verification API\n\n"
        f"- **Database**: `{'connected' if db_ok else 'degraded'}` (`{db_msg}`)\n"
        f"- **Embeddings**: `{models['embedding_model']}`\n"
        f"- **Generator**: `{models['generator_provider']}` / `{models['generator_model']}`\n"
        f"- **Auditor**: `{models['auditor_backend']}` / `{models['auditor_model']}`\n"
        "- **REST API Health**: `/api/health`\n"
        "- **OpenAPI Docs**: `/docs`\n"
    )


with gr.Blocks(title="ProofGuard AI") as demo:
    status_md = gr.Markdown(get_status_markdown)
    refresh_btn = gr.Button("Refresh Live Status")
    refresh_btn.click(fn=get_status_markdown, outputs=status_md)
    with gr.Row():
        probe_in = gr.Textbox(value="AES-256 encryption at rest", label="Embedding Probe")
        probe_out = gr.Textbox(label="ZeroGPU Probe Output")
    probe_btn = gr.Button("Warm Embeddings (ZeroGPU)")
    probe_btn.click(fn=warmup_embeddings_gpu, inputs=probe_in, outputs=probe_out)

app = gr.mount_gradio_app(fastapi_app, demo, path="/", ssr_mode=False)

if __name__ == "__main__":
    uvicorn.run(
        app,
        host="0.0.0.0",
        port=int(os.getenv("PORT", "7860")),
    )

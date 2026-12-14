FROM python:3.11-slim

WORKDIR /app

# System deps for PyMuPDF and psycopg
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Bake the Hugging Face embedding model into the image to avoid cold-start downloads
ENV EMBEDDING_MODEL=BAAI/bge-small-en-v1.5
ENV HF_HOME=/app/.cache/huggingface
RUN python -c "from sentence_transformers import SentenceTransformer; SentenceTransformer('${EMBEDDING_MODEL}')"

COPY app ./app
COPY prompts ./prompts

RUN mkdir -p /app/storage/uploads

# Hugging Face Spaces expects port 7860
EXPOSE 7860

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "7860"]

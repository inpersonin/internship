#!/usr/bin/env python3
"""Create a clean submission ZIP exclusively from tracked git files (no .env*, .neon, node_modules, storage)."""

from pathlib import Path
import subprocess
import sys


def main() -> int:
    repo_root = Path(__file__).resolve().parent.parent
    out_zip = repo_root.parent / "proofguard-ai-submission.zip"
    cmd = ["git", "archive", "--format=zip", f"--output={out_zip}", "HEAD"]
    subprocess.run(cmd, cwd=repo_root, check=True)
    print(f"Created clean archive from git HEAD: {out_zip}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

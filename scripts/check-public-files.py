"""Reject local credentials and session data, including files removed in later commits."""
import os
import subprocess
import sys
from pathlib import PurePosixPath

revision = sys.argv[1] if len(sys.argv) == 2 else "HEAD"
paths = subprocess.check_output([
    "git", "log", "--format=", "--name-only", "-z", "--no-renames", "-m",
    "--diff-filter=AMT", revision, "--",
])
blocked = set()
for raw_path in paths.split(b"\0"):
    if not raw_path:
        continue
    path = PurePosixPath(os.fsdecode(raw_path))
    name = path.name.lower()
    if (
        name == ".env"
        or (name.startswith(".env.") and name != ".env.example")
        or name.endswith((".pem", ".key", ".p12", ".pfx", ".log"))
        or name in {"id_rsa", "id_ed25519", ".ds_store", "distillation.jsonl"}
        or ".jev-logs" in path.parts
    ):
        blocked.add(path)

if blocked:
    sys.exit(f"Publication check found {len(blocked)} restricted path(s). "
             "Review the commit history locally for environment files, keys, or logs.")
print("Publication file check passed.")

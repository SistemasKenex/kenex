"""Run SQL against the Kenex Supabase project through the Management API.

Usage:
  python -I scripts/supa_sql.py path/to/file.sql      # run a file
  python -I scripts/supa_sql.py -                     # read SQL from stdin

SQL is always read from a file or stdin (never argv) so accents survive on Windows.
Prints the JSON result. Exit code 1 on error.
"""
import json
import pathlib
import sys
import urllib.request
import urllib.error

ROOT = pathlib.Path(__file__).resolve().parent.parent
PROJECT_REF = "pfmorgdfdalskqetysax"


def load_env():
    env = {}
    for line in (ROOT / ".env.local").read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip().strip('"').strip("'")
    return env


def run_sql(sql: str):
    token = load_env()["SUPABASE_ACCESS_TOKEN"]
    req = urllib.request.Request(
        f"https://api.supabase.com/v1/projects/{PROJECT_REF}/database/query",
        data=json.dumps({"query": sql}).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json; charset=utf-8",
            "User-Agent": "kenex-scripts",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        raise SystemExit(f"HTTP {e.code}: {body}")


def main():
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    src = sys.argv[1]
    # stdin as raw bytes decoded UTF-8: sys.stdin uses the Windows locale codepage and mangles accents
    sql = sys.stdin.buffer.read().decode("utf-8") if src == "-" else pathlib.Path(src).read_text(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(run_sql(sql), ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()

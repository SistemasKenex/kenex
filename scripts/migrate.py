"""Apply pending SQL migrations to the Kenex Supabase project (Management API).

Usage:
  python -I scripts/migrate.py            # apply pending migrations in order, stop at the first error
  python -I scripts/migrate.py --status   # list applied / pending / modified files
  python -I scripts/migrate.py --to 0099  # apply pending migrations up to prefix 0099 (inclusive)

Migrations: supabase/migrations/NNNN_name.sql (sorted by name). Each file is applied inside
BEGIN ... COMMIT together with its row in kenex_meta.applied_migrations (filename, checksum sha256).
A file whose first line contains `-- migrate:no-transaction` is sent without the BEGIN/COMMIT wrapper
(needed for e.g. CREATE INDEX CONCURRENTLY); its ledger row is written in a second request.
Applied files whose checksum changed are reported as MODIFIED and never re-applied: write a new migration.
The token is read from .env.local (SUPABASE_ACCESS_TOKEN) and never printed.
"""
import hashlib
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from supa_sql import ROOT, run_sql  # noqa: E402  (same Management API logic)

MIG_DIR = ROOT / "supabase" / "migrations"
NAME_RE = re.compile(r"^\d{4}_[A-Za-z0-9_\-]+\.sql$")

BOOTSTRAP = """
create schema if not exists kenex_meta;
create table if not exists kenex_meta.applied_migrations (
  filename   text primary key,
  checksum   text not null,
  applied_at timestamptz not null default now()
);
select filename, checksum, applied_at::text from kenex_meta.applied_migrations order by filename;
"""


def sql_literal(s: str) -> str:
    return "'" + s.replace("'", "''") + "'"


def local_files():
    files = sorted(p for p in MIG_DIR.glob("*.sql") if NAME_RE.match(p.name))
    out = []
    for p in files:
        raw = p.read_bytes()
        out.append((p.name, hashlib.sha256(raw).hexdigest(), raw.decode("utf-8")))
    return out


def applied():
    rows = run_sql(BOOTSTRAP) or []
    return {r["filename"]: (r["checksum"], r["applied_at"]) for r in rows}


def status():
    done = applied()
    files = local_files()
    names = {n for n, _, _ in files}
    for name, checksum, _ in files:
        if name in done:
            mark = "applied " if done[name][0] == checksum else "MODIFIED"
            print(f"{mark}  {name}  {done[name][1]}")
        else:
            print(f"pending   {name}")
    for name in sorted(set(done) - names):
        print(f"orphan    {name}  (in ledger, no local file)")


def migrate(upto=None):
    done = applied()
    pending = [f for f in local_files() if f[0] not in done and (upto is None or f[0][:4] <= upto)]
    for name, checksum, _ in local_files():
        if name in done and done[name][0] != checksum:
            print(f"warning: {name} changed after being applied (not re-applied)")
    if not pending:
        print("nothing to apply")
        return 0
    for name, checksum, sql in pending:
        ledger = (f"insert into kenex_meta.applied_migrations (filename, checksum) "
                  f"values ({sql_literal(name)}, {sql_literal(checksum)});")
        no_tx = "migrate:no-transaction" in sql.splitlines()[0] if sql else False
        print(f"applying  {name} ...", flush=True)
        try:
            if no_tx:
                run_sql(sql)
                run_sql(ledger)
            else:
                run_sql(f"begin;\n{sql}\n;\n{ledger}\ncommit;")
        except SystemExit as e:
            print(f"FAILED    {name}\n{e}", file=sys.stderr)
            return 1
        print(f"ok        {name}")
    return 0


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    args = sys.argv[1:]
    if args == ["--status"]:
        status()
        return 0
    if len(args) == 2 and args[0] == "--to" and re.fullmatch(r"\d{4}", args[1]):
        return migrate(args[1])
    if args:
        raise SystemExit(__doc__)
    return migrate()


if __name__ == "__main__":
    raise SystemExit(main())

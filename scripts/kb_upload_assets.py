"""Upload KB assets and original manuals to Supabase Storage and register kb_assets (stdlib only).

Usage:
  python -I scripts/kb_upload_assets.py --dry-run   # show the plan, no network
  python -I scripts/kb_upload_assets.py             # upload + register
  python -I scripts/kb_upload_assets.py --force     # also overwrite title/send_caption edited in the admin

What it does:
  * kb/assets.json entries -> bucket kb-assets at their "path"; then kb_assets row:
      - new row: document_id, section_id, kind, title, storage_path, mime, bytes, send_caption
      - existing row (same storage_path): only document_id, section_id, mime, bytes are refreshed
        (title and send_caption may have been edited in the admin) unless --force.
  * every file under kb/_fuentes -> bucket kb-sources at an ASCII path (see source_object_path).
Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local. Secrets are never printed.
Buckets that do not exist yet are created as PRIVATE.
"""
import argparse
import json
import mimetypes
import pathlib
import re
import sys
import unicodedata
import urllib.error
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
KB = ROOT / "kb"
FUENTES = KB / "_fuentes"
MANIFEST = KB / "assets.json"
PROJECT_REF = "pfmorgdfdalskqetysax"
ASSETS_BUCKET, SOURCES_BUCKET = "kb-assets", "kb-sources"


def load_env():
    env = {}
    for line in (ROOT / ".env.local").read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip().strip('"').strip("'")
    return env


def ascii_segment(seg: str) -> str:
    t = unicodedata.normalize("NFKD", seg).encode("ascii", "ignore").decode().lower()
    t = re.sub(r"[^a-z0-9.]+", "-", t)
    t = re.sub(r"\.{2,}", ".", t)
    t = re.sub(r"-*\.-*", ".", t).strip("-.")
    return t or "archivo"


def source_object_path(rel: pathlib.PurePosixPath) -> str:
    """kb/_fuentes/<rel> -> kb-sources object path, ASCII only (Storage rejects some characters)."""
    return "/".join(ascii_segment(p) for p in rel.parts)


class Supa:
    def __init__(self, url, key):
        self.url, self.key = url.rstrip("/"), key

    def call(self, method, path, body=None, headers=None, raw=False):
        h = {"Authorization": f"Bearer {self.key}", "apikey": self.key, "User-Agent": "kenex-scripts"}
        h.update(headers or {})
        data = body
        if body is not None and not isinstance(body, (bytes, bytearray)):
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            h.setdefault("Content-Type", "application/json; charset=utf-8")
        req = urllib.request.Request(self.url + path, data=data, headers=h, method=method)
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                txt = r.read().decode("utf-8", "replace")
                return r.status, (txt if raw else (json.loads(txt) if txt.strip() else None))
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode("utf-8", "replace")[:500]

    def ensure_bucket(self, bucket):
        st, _ = self.call("GET", f"/storage/v1/bucket/{bucket}")
        if st == 200:
            return "existe"
        st, msg = self.call("POST", "/storage/v1/bucket", {"id": bucket, "name": bucket, "public": False})
        if st not in (200, 201):
            raise SystemExit(f"no se pudo crear el bucket {bucket}: HTTP {st} {msg}")
        return "creado (privado)"

    def upload(self, bucket, obj_path, data, mime):
        quoted = urllib.parse.quote(obj_path)
        st, msg = self.call("POST", f"/storage/v1/object/{bucket}/{quoted}", data,
                            {"Content-Type": mime, "x-upsert": "true", "Cache-Control": "3600"}, raw=True)
        if st not in (200, 201):
            raise SystemExit(f"falló la subida {bucket}/{obj_path}: HTTP {st} {msg}")

    def select_one(self, table, filters, cols="id"):
        qs = "&".join(f"{k}=eq.{urllib.parse.quote(str(v))}" for k, v in filters.items())
        st, rows = self.call("GET", f"/rest/v1/{table}?select={cols}&{qs}")
        if st != 200:
            raise SystemExit(f"consulta a {table} falló: HTTP {st} {rows}")
        return rows[0] if rows else None


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")

    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))["assets"]
    plan_assets = []
    for it in manifest:
        f = KB / it["file"]
        if not f.is_file():
            raise SystemExit(f"no existe {f.relative_to(ROOT)}")
        plan_assets.append((it, f))
    plan_sources = [(f, source_object_path(pathlib.PurePosixPath(f.relative_to(FUENTES).as_posix())))
                    for f in sorted(FUENTES.rglob("*")) if f.is_file()]

    for it, f in plan_assets:
        print(f"asset  {f.relative_to(KB).as_posix()} -> {ASSETS_BUCKET}/{it['path']} "
              f"({f.stat().st_size} B) · {it['document']} / {it['section']}")
    for f, obj in plan_sources:
        print(f"fuente {f.relative_to(KB).as_posix()} -> {SOURCES_BUCKET}/{obj} ({f.stat().st_size} B)")
    if a.dry_run:
        return 0

    env = load_env()
    key = env.get("SUPABASE_SERVICE_ROLE_KEY")
    if not key:
        raise SystemExit("falta SUPABASE_SERVICE_ROLE_KEY en .env.local")
    supa = Supa(env.get("SUPABASE_URL") or f"https://{PROJECT_REF}.supabase.co", key)

    for b in (ASSETS_BUCKET, SOURCES_BUCKET):
        print(f"bucket {b}: {supa.ensure_bucket(b)}")

    for f, obj in plan_sources:
        mime = mimetypes.guess_type(f.name)[0] or "application/octet-stream"
        if f.suffix.lower() == ".md":
            mime = "text/markdown; charset=utf-8"
        supa.upload(SOURCES_BUCKET, obj, f.read_bytes(), mime)
        print(f"subido {SOURCES_BUCKET}/{obj}")

    for it, f in plan_assets:
        data = f.read_bytes()
        supa.upload(ASSETS_BUCKET, it["path"], data, it["mime"])
        doc = supa.select_one("kb_documents", {"slug": it["document"]})
        if not doc:
            raise SystemExit(f"no existe el documento {it['document']} (aplique primero la migración 0300)")
        sec = supa.select_one("kb_sections", {"document_id": doc["id"], "key": it["section"]})
        if not sec:
            raise SystemExit(f"no existe la sección {it['document']} / {it['section']}")
        row = {"document_id": doc["id"], "section_id": sec["id"], "mime": it["mime"], "bytes": len(data)}
        existing = supa.select_one("kb_assets", {"storage_path": it["path"]})
        if existing:
            if a.force:
                row.update({"title": it["title"], "send_caption": it["send_caption"], "kind": it["kind"]})
            st, msg = supa.call("PATCH", f"/rest/v1/kb_assets?id=eq.{existing['id']}", row,
                                {"Prefer": "return=minimal"})
            action = "actualizado" + (" (force)" if a.force else " (título y caption respetados)")
        else:
            row.update({"kind": it["kind"], "title": it["title"], "storage_path": it["path"],
                        "send_caption": it["send_caption"]})
            st, msg = supa.call("POST", "/rest/v1/kb_assets", row, {"Prefer": "return=minimal"})
            action = "registrado"
        if st not in (200, 201, 204):
            raise SystemExit(f"kb_assets {it['path']}: HTTP {st} {msg}")
        print(f"subido {ASSETS_BUCKET}/{it['path']} · kb_assets {action}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

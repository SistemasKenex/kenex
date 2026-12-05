"""Build the Kenex knowledge-base seed SQL from kb/**/*.md (stdlib only).

Usage:
  python -I scripts/kb_build.py                 # validate + write supabase/migrations/0300_kb_seed.sql
                                                # (refuses if it exists: applied migrations are immutable)
  python -I scripts/kb_build.py --check         # validate only, print a summary (no files written)
  python -I scripts/kb_build.py --out FILE      # write the SQL somewhere else ("-" = stdout)
  python -I scripts/kb_build.py --apply         # run the SQL now (supa_sql.run_sql, in-process)
  python -I scripts/kb_build.py --status        # compare files vs database, section by section (read only)
  python -I scripts/kb_build.py --apply --force # file wins: also overwrite sections edited in the admin

Source format (see kb/README.md):
  * YAML-like front matter: slug, title, country (VE | PA | ... | null), brand (cubitt | casio | null),
    vertical (ventas | pedidos | garantias | info), status (published | draft | archived),
    source_kind, source_file (string or list), description (optional), tags (optional list).
  * Every "## Heading" starts a section. Right under it, optional meta comments:
        <!-- key: stable-key | audience: interno | status: draft | tags: a, b -->
    key defaults to a slug of the heading (prefer an explicit key: it survives heading edits);
    audience defaults to "cliente"; status defaults to "published".
  * Text between the "# Title" and the first "##" is the document description (when the front matter
    has none). It is not searchable.

Reload rule (never clobber admin edits):
  * kb_documents: upsert by slug; existing rows are updated only when updated_by IS NULL.
  * kb_sections: upsert by (document_id, key); existing rows are updated only when updated_by IS NULL
    (nobody edited them in the admin) and something actually changed.
  * Sections that disappeared from a file are set to status 'draft' (never deleted), only when
    updated_by IS NULL.
  * --force drops the updated_by condition and resets updated_by to NULL (the previous text stays in
    kb_section_versions through the versioning trigger). --force is refused for the 0300 migration file.
"""
import argparse
import hashlib
import json
import pathlib
import re
import sys
import unicodedata

ROOT = pathlib.Path(__file__).resolve().parent.parent
KB = ROOT / "kb"
DEFAULT_OUT = ROOT / "supabase" / "migrations" / "0300_kb_seed.sql"
EXCLUDE_DIRS = {"_fuentes", "_agente"}
EXCLUDE_FILES = {"README.md", "REVISION-PENDIENTE.md"}

VERTICALS = {"ventas", "pedidos", "garantias", "info"}
DOC_STATUS = {"draft", "published", "archived"}
SEC_STATUS = {"draft", "published"}
AUDIENCES = {"cliente", "interno"}
BRANDS = {"cubitt", "casio", None}
MIN_WORDS, MAX_WORDS = 15, 450


class KbError(Exception):
    pass


# ---------------------------------------------------------------- parsing

def slugify(text: str) -> str:
    t = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
    t = re.sub(r"[^a-z0-9]+", "-", t).strip("-")
    return t[:80] or "seccion"


def _scalar(v: str):
    v = v.strip()
    if v == "" or v.lower() in ("null", "~", "none"):
        return None
    if v.startswith("[") and v.endswith("]"):
        return [_scalar(x) for x in v[1:-1].split(",") if x.strip()]
    if len(v) >= 2 and v[0] == v[-1] and v[0] in "'\"":
        return v[1:-1]
    return v


def parse_front_matter(text: str, path: pathlib.Path):
    if not text.startswith("---\n"):
        raise KbError(f"{path}: missing front matter (file must start with ---)")
    end = text.find("\n---\n", 4)
    if end < 0:
        raise KbError(f"{path}: front matter not closed with ---")
    fm, last_key = {}, None
    for raw in text[4:end].splitlines():
        if not raw.strip() or raw.lstrip().startswith("#"):
            continue
        m = re.match(r"^\s+-\s+(.*)$", raw)
        if m and last_key:
            if not isinstance(fm.get(last_key), list):
                fm[last_key] = []
            fm[last_key].append(_scalar(m.group(1)))
            continue
        m = re.match(r"^([A-Za-z_][\w-]*)\s*:\s*(.*)$", raw)
        if not m:
            raise KbError(f"{path}: cannot parse front matter line: {raw!r}")
        last_key = m.group(1)
        fm[last_key] = _scalar(m.group(2))
    return fm, text[end + 5:]


META_RE = re.compile(r"^<!--(.*)-->$")


def parse_meta(comment: str, path, heading):
    meta = {}
    for part in comment.split("|"):
        if not part.strip():
            continue
        if ":" not in part:
            raise KbError(f"{path} [{heading}]: bad meta {part.strip()!r} (expected name: value)")
        k, v = part.split(":", 1)
        meta[k.strip().lower()] = v.strip()
    return meta


def parse_sections(body: str, path):
    lines = body.split("\n")
    preamble, sections, cur, fence = [], [], None, False
    for line in lines:
        if line.strip().startswith("```"):
            fence = not fence
        if not fence and line.startswith("## "):
            cur = {"heading": line[3:].strip(), "meta": {}, "lines": [], "meta_open": True}
            sections.append(cur)
            continue
        if cur is None:
            preamble.append(line)
            continue
        s = line.strip()
        if cur["meta_open"]:
            if not s and not cur["lines"]:
                continue
            m = META_RE.match(s)
            if m:
                cur["meta"].update(parse_meta(m.group(1), path, cur["heading"]))
                continue
            cur["meta_open"] = False
        cur["lines"].append(line)
    desc_lines = [l for l in preamble if not l.startswith("# ")]
    description = "\n".join(desc_lines).strip() or None
    out = []
    for i, sec in enumerate(sections, start=1):
        meta = sec["meta"]
        tags = [t.strip() for t in meta.get("tags", "").split(",") if t.strip()]
        out.append({
            "position": i * 10,
            "heading": sec["heading"],
            "key": meta.get("key") or slugify(sec["heading"]),
            "audience": meta.get("audience", "cliente"),
            "status": meta.get("status", "published"),
            "tags": tags,
            "body_md": "\n".join(sec["lines"]).strip(),
        })
    return description, out


def as_list(v):
    if v is None:
        return []
    return v if isinstance(v, list) else [v]


def load_documents():
    docs, warnings = [], []
    files = sorted(p for p in KB.rglob("*.md")
                   if not (set(p.relative_to(KB).parts[:-1]) & EXCLUDE_DIRS)
                   and p.name not in EXCLUDE_FILES)
    for path in files:
        rel = path.relative_to(ROOT).as_posix()
        fm, body = parse_front_matter(path.read_text(encoding="utf-8"), rel)
        for req in ("slug", "title", "vertical"):
            if not fm.get(req):
                raise KbError(f"{rel}: front matter needs '{req}'")
        brand = fm.get("brand")
        brand = brand.lower() if isinstance(brand, str) else brand
        country = fm.get("country")
        country = country.upper() if isinstance(country, str) else None
        status = fm.get("status") or "published"
        if fm["vertical"] not in VERTICALS:
            raise KbError(f"{rel}: vertical must be one of {sorted(VERTICALS)}")
        if brand not in BRANDS:
            raise KbError(f"{rel}: brand must be cubitt, casio or null")
        if status not in DOC_STATUS:
            raise KbError(f"{rel}: status must be one of {sorted(DOC_STATUS)}")
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", fm["slug"]):
            raise KbError(f"{rel}: slug must be lowercase letters, digits and dashes")
        preamble, sections = parse_sections(body, rel)
        if not sections:
            raise KbError(f"{rel}: no '## ' sections")
        seen = set()
        for s in sections:
            if s["key"] in seen:
                raise KbError(f"{rel}: duplicate section key {s['key']!r}")
            seen.add(s["key"])
            if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", s["key"]):
                raise KbError(f"{rel} [{s['heading']}]: key must be lowercase letters, digits and dashes")
            if s["audience"] not in AUDIENCES:
                raise KbError(f"{rel} [{s['heading']}]: audience must be cliente or interno")
            if s["status"] not in SEC_STATUS:
                raise KbError(f"{rel} [{s['heading']}]: section status must be published or draft")
            if not s["body_md"]:
                raise KbError(f"{rel} [{s['heading']}]: empty section")
            words = len(re.findall(r"\w+", s["body_md"]))
            s["words"] = words
            if words < MIN_WORDS or words > MAX_WORDS:
                warnings.append(f"{rel} [{s['heading']}]: {words} words (target {MIN_WORDS}-{MAX_WORDS})")
            doc_tags = [t for t in as_list(fm.get("tags")) if t]
            s["tags"] = list(dict.fromkeys(s["tags"] + doc_tags))
        docs.append({
            "path": rel,
            "slug": fm["slug"],
            "title": fm["title"],
            "description": fm.get("description") or preamble,
            "country": country,
            "brand": brand,
            "vertical": fm["vertical"],
            "status": status,
            "source_kind": fm.get("source_kind"),
            "source_file": " + ".join(as_list(fm.get("source_file"))) or None,
            "sections": sections,
        })
    slugs = [d["slug"] for d in docs]
    dup = {s for s in slugs if slugs.count(s) > 1}
    if dup:
        raise KbError(f"duplicate document slugs: {sorted(dup)}")
    return docs, warnings


# ---------------------------------------------------------------- SQL

def q(v):
    if v is None:
        return "null"
    return "'" + str(v).replace("'", "''") + "'"


def arr(values):
    if not values:
        return "'{}'::text[]"
    return "array[" + ", ".join(q(v) for v in values) + "]::text[]"


def build_sql(docs, force=False):
    guard_doc = "" if force else "\n  and kb_documents.updated_by is null"
    guard_sec = "" if force else "\n  and kb_sections.updated_by is null"
    reset = "updated_by = null,\n    " if force else ""
    body = json.dumps([[d["slug"], [(s["key"], s["body_md"]) for s in d["sections"]]] for d in docs],
                      ensure_ascii=False, sort_keys=True)
    digest = hashlib.sha256(body.encode()).hexdigest()[:16]
    n_sec = sum(len(d["sections"]) for d in docs)
    out = [
        "-- GENERATED by scripts/kb_build.py from kb/**/*.md. Do not edit by hand: edit the .md files",
        "-- (or the sections in the admin) and rebuild. See kb/README.md.",
        f"-- documents: {len(docs)} · sections: {n_sec} · content hash: {digest} · force: {str(force).lower()}",
        "-- Rule: rows edited in the admin (updated_by is not null) are never overwritten unless --force.",
        "",
        "-- Contract additions (docs/CAMBIOS-CONTRATO.md): stable section key + unique asset path.",
        "alter table public.kb_sections add column if not exists key text;",
        "create unique index if not exists kb_sections_document_key_uidx on public.kb_sections (document_id, key);",
        "create unique index if not exists kb_assets_storage_path_uidx on public.kb_assets (storage_path);",
        "",
        "-- 1. Documents",
        "with src(slug, country, brand, vertical, title, description, source_file, source_kind, status) as (values",
    ]
    rows = [
        f"  ({q(d['slug'])}, {q(d['country'])}, {q(d['brand'])}, {q(d['vertical'])}, {q(d['title'])},"
        f" {q(d['description'])}, {q(d['source_file'])}, {q(d['source_kind'])}, {q(d['status'])})"
        for d in docs
    ]
    out.append(",\n".join(rows) + "\n)")
    out.append(
        "insert into public.kb_documents (slug, country, brand, vertical, title, description, source_file, source_kind, status)\n"
        "select slug, country, brand, vertical, title, description, source_file, source_kind, status from src\n"
        "on conflict (slug) do update set\n"
        f"    {reset}country = excluded.country, brand = excluded.brand, vertical = excluded.vertical,\n"
        "    title = excluded.title, description = excluded.description, source_file = excluded.source_file,\n"
        "    source_kind = excluded.source_kind, status = excluded.status, updated_at = now()\n"
        "where (kb_documents.country, kb_documents.brand, kb_documents.vertical, kb_documents.title,\n"
        "       kb_documents.description, kb_documents.source_file, kb_documents.source_kind, kb_documents.status)\n"
        "  is distinct from (excluded.country, excluded.brand, excluded.vertical, excluded.title,\n"
        f"       excluded.description, excluded.source_file, excluded.source_kind, excluded.status){guard_doc};\n"
    )
    out.append("-- 2. Sections")
    out.append("with src(doc_slug, key, position, heading, body_md, tags, audience, status) as (values")
    srows = []
    for d in docs:
        for s in d["sections"]:
            srows.append(
                f"  ({q(d['slug'])}, {q(s['key'])}, {s['position']}, {q(s['heading'])},\n"
                f"   {q(s['body_md'])},\n"
                f"   {arr(s['tags'])}, {q(s['audience'])}, {q(s['status'])})"
            )
    out.append(",\n".join(srows) + "\n)")
    out.append(
        "insert into public.kb_sections (document_id, key, position, heading, body_md, tags, audience, status)\n"
        "select d.id, s.key, s.position, s.heading, s.body_md, s.tags, s.audience, s.status\n"
        "from src s join public.kb_documents d on d.slug = s.doc_slug\n"
        "on conflict (document_id, key) do update set\n"
        f"    {reset}position = excluded.position, heading = excluded.heading, body_md = excluded.body_md,\n"
        "    tags = excluded.tags, audience = excluded.audience, status = excluded.status, updated_at = now()\n"
        "where (kb_sections.position, kb_sections.heading, kb_sections.body_md, kb_sections.tags,\n"
        "       kb_sections.audience, kb_sections.status)\n"
        "  is distinct from (excluded.position, excluded.heading, excluded.body_md, excluded.tags,\n"
        f"       excluded.audience, excluded.status){guard_sec};\n"
    )
    out.append("-- 3. Sections removed from a file: unpublish (never delete)")
    out.append("with src(doc_slug, key) as (values")
    out.append(",\n".join(f"  ({q(d['slug'])}, {q(s['key'])})" for d in docs for s in d["sections"]) + "\n)")
    out.append(
        "update public.kb_sections ks set status = 'draft', updated_at = now()\n"
        "from public.kb_documents d\n"
        "where ks.document_id = d.id\n"
        "  and d.slug in (select distinct doc_slug from src)\n"
        "  and ks.key is not null and ks.status = 'published'\n"
        f"  and not exists (select 1 from src where src.doc_slug = d.slug and src.key = ks.key){guard_sec.replace('kb_sections', 'ks')};\n"
    )
    return "\n".join(out)


# ---------------------------------------------------------------- database helpers

def run_supa_sql(sql: str):
    # Call supa_sql.run_sql in-process (like migrate.py). Do NOT pipe through `supa_sql.py -`:
    # with `python -I` on Windows its stdin is decoded as cp1252 and accents get corrupted.
    sys.path.insert(0, str(ROOT / "scripts"))
    from supa_sql import run_sql  # noqa: E402
    try:
        return run_sql(sql)
    except SystemExit as e:
        raise KbError(f"supa_sql failed: {e}")


def status_report(docs):
    slugs = ", ".join(q(d["slug"]) for d in docs)
    rows = run_supa_sql(
        "select d.slug, s.key, s.heading, s.body_md, s.audience, s.status, s.position,\n"
        "       (s.updated_by is not null) as admin_edited\n"
        "from public.kb_sections s join public.kb_documents d on d.id = s.document_id\n"
        f"where d.slug in ({slugs});")
    db = {(r["slug"], r["key"]): r for r in rows or []}
    counts = {}
    print(f"{'estado':<28} documento / clave")
    for d in docs:
        for s in d["sections"]:
            r = db.get((d["slug"], s["key"]))
            if r is None:
                st = "nueva (se insertará)"
            else:
                same = (r["body_md"] == s["body_md"] and r["heading"] == s["heading"]
                        and r["audience"] == s["audience"] and r["status"] == s["status"])
                if r["admin_edited"]:
                    st = "editada en admin" if same else "CONFLICTO admin vs archivo"
                else:
                    st = "igual" if same else "cambió en archivo"
            counts[st] = counts.get(st, 0) + 1
            if st != "igual":
                print(f"{st:<28} {d['slug']} / {s['key']}")
    file_keys = {(d["slug"], s["key"]) for d in docs for s in d["sections"]}
    for k, r in db.items():
        if k not in file_keys:
            st = "solo en base (admin)" if (r["admin_edited"] or k[1] is None) else "quitada del archivo"
            counts[st] = counts.get(st, 0) + 1
            print(f"{st:<28} {k[0]} / {k[1]}")
    print("resumen:", json.dumps(counts, ensure_ascii=False))
    print("CONFLICTO = el archivo cambió pero alguien editó la sección en el admin: se respeta el admin."
          " Copie el cambio a mano en el admin, o use --apply --force si el archivo debe ganar.")


# ---------------------------------------------------------------- main

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="validate only")
    ap.add_argument("--out", help="output file ('-' = stdout); default supabase/migrations/0300_kb_seed.sql")
    ap.add_argument("--apply", action="store_true", help="run the SQL now (supa_sql.run_sql)")
    ap.add_argument("--status", action="store_true", help="compare files with the database (read only)")
    ap.add_argument("--force", action="store_true", help="file wins over admin edits (never for 0300)")
    ap.add_argument("--overwrite", action="store_true",
                    help="allow rewriting an existing migration file (only if it was never applied)")
    a = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    try:
        docs, warnings = load_documents()
    except KbError as e:
        print("ERROR:", e, file=sys.stderr)
        return 1
    n_sec = sum(len(d["sections"]) for d in docs)
    summary = [f"{d['path']}: {len(d['sections'])} secciones ({d['status']}, {d['country'] or 'todos'}, "
               f"{d['brand'] or 'ambas'}, {d['vertical']})" for d in docs]
    if a.check or a.status:
        print("\n".join(summary))
        print(f"total: {len(docs)} documentos, {n_sec} secciones")
        for w in warnings:
            print("aviso:", w)
        if a.status:
            status_report(docs)
        return 0
    sql = build_sql(docs, force=a.force)
    if a.apply:
        run_supa_sql(sql)
        print(f"aplicado: {len(docs)} documentos, {n_sec} secciones (force={a.force})")
        return 0
    if a.out == "-":
        sys.stdout.write(sql)
        return 0
    out = pathlib.Path(a.out).resolve() if a.out else DEFAULT_OUT.resolve()
    if out.exists() and out.parent == DEFAULT_OUT.parent.resolve() and not a.overwrite:
        print(f"ERROR: {out.name} ya existe y las migraciones aplicadas no se reescriben (migrate.py las marca"
              " MODIFIED). Use --apply para recargar ahora, o --out supabase/migrations/03NN_kb_<tema>.sql"
              " para una migración nueva. --overwrite solo si esa migración aún no se aplicó en ninguna base.",
              file=sys.stderr)
        return 1
    if a.force and out == DEFAULT_OUT.resolve():
        print("ERROR: --force no se permite en la migración 0300; use --apply --force o --out otro archivo",
              file=sys.stderr)
        return 1
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(sql, encoding="utf-8", newline="\n")
    shown = out.relative_to(ROOT).as_posix() if out.is_relative_to(ROOT) else str(out)
    print(f"escrito {shown}: {len(docs)} documentos, {n_sec} secciones")
    for w in warnings:
        print("aviso:", w)
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""Development bootstrap for Kenex (idempotent). Never prints secrets.

  python -I scripts/dev_bootstrap.py

1. Reads the project API keys with the management token and adds to .env.local (only missing keys, never
   deletes): SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
2. Creates (or reuses) the dev users through the Auth Admin API with strong random passwords:
     admin@kenex.test      -> profile.is_platform_admin + membership admin (country null)
     asesor.ve@kenex.test  -> membership agent VE + queues "VE · Cubitt · Ventas" and "VE · Casio · Ventas"
   and stores KENEX_ADMIN_EMAIL/PASSWORD and KENEX_AGENT_EMAIL/PASSWORD in .env.local.
3. Fills commerce_connections(odoo VE).config.db from ODOO_DB in .env.local (the db name is not in the repo).
"""
import json
import pathlib
import secrets
import string
import sys
import urllib.error
import urllib.request

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from supa_sql import PROJECT_REF, ROOT, load_env, run_sql  # noqa: E402

ENV_PATH = ROOT / ".env.local"
SUPABASE_URL = f"https://{PROJECT_REF}.supabase.co"


def lit(s):
    return "null" if s is None else "'" + str(s).replace("'", "''") + "'"


def http(method, url, headers, body=None):
    req = urllib.request.Request(url, method=method, headers={**headers, "User-Agent": "kenex-scripts",
                                                              "Content-Type": "application/json"},
                                 data=json.dumps(body).encode("utf-8") if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read().decode("utf-8")
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, {"raw": raw[:300]}


def append_env(pairs):
    env = load_env()
    new = [(k, v) for k, v in pairs if k not in env or not env[k]]
    if not new:
        return []
    text = ENV_PATH.read_text(encoding="utf-8")
    if not text.endswith("\n"):
        text += "\n"
    if "# Supabase (Kenex) — generado por scripts/dev_bootstrap.py" not in text:
        text += "\n# Supabase (Kenex) — generado por scripts/dev_bootstrap.py\n"
    for k, v in new:
        text += f"{k}={v}\n"
    ENV_PATH.write_text(text, encoding="utf-8")
    return [k for k, _ in new]


def strong_password():
    alphabet = string.ascii_letters + string.digits + "-_.!@#"
    while True:
        p = "".join(secrets.choice(alphabet) for _ in range(28))
        if any(c.islower() for c in p) and any(c.isupper() for c in p) and any(c.isdigit() for c in p):
            return p


def api_keys():
    token = load_env()["SUPABASE_ACCESS_TOKEN"]
    status, data = http("GET", f"https://api.supabase.com/v1/projects/{PROJECT_REF}/api-keys?reveal=true",
                        {"Authorization": f"Bearer {token}"})
    if status != 200:
        raise SystemExit(f"api-keys: HTTP {status}")
    keys = {k.get("name"): k.get("api_key") for k in data if k.get("type") == "legacy"}
    if not keys.get("anon") or not keys.get("service_role"):
        raise SystemExit("legacy anon/service_role keys not found")
    return keys["anon"], keys["service_role"]


def ensure_user(service_key, email, password, full_name):
    headers = {"apikey": service_key, "Authorization": f"Bearer {service_key}"}
    rows = run_sql(f"select id::text from auth.users where lower(email) = lower({lit(email)});")
    if rows:
        uid = rows[0]["id"]
        status, _ = http("PUT", f"{SUPABASE_URL}/auth/v1/admin/users/{uid}", headers,
                         {"password": password, "email_confirm": True, "user_metadata": {"full_name": full_name}})
        if status >= 300:
            raise SystemExit(f"update user {email}: HTTP {status}")
        return uid, "updated"
    status, data = http("POST", f"{SUPABASE_URL}/auth/v1/admin/users", headers,
                        {"email": email, "password": password, "email_confirm": True,
                         "user_metadata": {"full_name": full_name}})
    if status >= 300:
        raise SystemExit(f"create user {email}: HTTP {status} {data.get('msg') or data.get('message') or ''}")
    return data["id"], "created"


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    anon, service = api_keys()
    added = append_env([("SUPABASE_URL", SUPABASE_URL), ("SUPABASE_ANON_KEY", anon),
                        ("SUPABASE_SERVICE_ROLE_KEY", service)])
    env = load_env()

    admin_email = env.get("KENEX_ADMIN_EMAIL") or "admin@kenex.test"
    admin_pw = env.get("KENEX_ADMIN_PASSWORD") or strong_password()
    agent_email = env.get("KENEX_AGENT_EMAIL") or "asesor.ve@kenex.test"
    agent_pw = env.get("KENEX_AGENT_PASSWORD") or strong_password()
    # write credentials first so a crash never leaves a user with an unknown password
    added += append_env([("KENEX_ADMIN_EMAIL", admin_email), ("KENEX_ADMIN_PASSWORD", admin_pw),
                         ("KENEX_AGENT_EMAIL", agent_email), ("KENEX_AGENT_PASSWORD", agent_pw)])

    admin_id, a_state = ensure_user(service, admin_email, admin_pw, "Admin Kenex (dev)")
    agent_id, g_state = ensure_user(service, agent_email, agent_pw, "Asesor VE (dev)")

    odoo_db = env.get("ODOO_DB")
    sql = f"""
    insert into public.profiles (id, email, full_name, is_platform_admin, active)
    values ({lit(admin_id)}, {lit(admin_email)}, 'Admin Kenex (dev)', true, true)
    on conflict (id) do update set is_platform_admin = true, active = true, full_name = excluded.full_name;
    insert into public.profiles (id, email, full_name, is_platform_admin, active)
    values ({lit(agent_id)}, {lit(agent_email)}, 'Asesor VE (dev)', false, true)
    on conflict (id) do update set active = true, full_name = excluded.full_name;

    insert into public.memberships (user_id, country, role)
    select {lit(admin_id)}, null, 'admin'
     where not exists (select 1 from public.memberships where user_id = {lit(admin_id)} and country is null and role = 'admin');
    insert into public.memberships (user_id, country, role)
    select {lit(agent_id)}, 'VE', 'agent'
     where not exists (select 1 from public.memberships where user_id = {lit(agent_id)} and country = 'VE' and role = 'agent');

    insert into public.queue_members (queue_id, user_id)
    select q.id, {lit(agent_id)} from public.queues q
     where q.country = 'VE' and q.name in ('VE · Cubitt · Ventas', 'VE · Casio · Ventas')
    on conflict (queue_id, user_id) do nothing;

    insert into public.user_presence (user_id, status) values ({lit(admin_id)}, 'offline'), ({lit(agent_id)}, 'offline')
    on conflict (user_id) do nothing;
    """
    if odoo_db:
        sql += f"""
    update public.commerce_connections
       set config = config || jsonb_build_object('db', {lit(odoo_db)})
     where country = 'VE' and kind = 'odoo';
    """
    sql += "select (select count(*) from public.memberships) as memberships, (select count(*) from public.queue_members) as queue_members;"
    res = run_sql(sql)
    print(json.dumps({"env_keys_added": added, "admin": a_state, "agent": g_state,
                      "odoo_db_filled": bool(odoo_db), "counts": res}, ensure_ascii=False))


if __name__ == "__main__":
    main()

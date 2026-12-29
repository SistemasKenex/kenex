"""Connect the two WhatsApp numbers of Panama to Kenex (docs/PANAMA.md).

  python -I -X utf8 scripts/conectar_wa_panama.py                      # only checks (default)
  python -I -X utf8 scripts/conectar_wa_panama.py --conectar cubitt    # subscribe the WABA to the Kenex app and open the channel
  python -I -X utf8 scripts/conectar_wa_panama.py --desconectar cubitt # rollback: unsubscribe and close the channel

Never prints the token. It does not touch Mercately's subscription.
"""
import json
import pathlib
import sys
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from supa_sql import load_env, run_sql  # noqa: E402

GRAPH = "https://graph.facebook.com/v23.0/"
BUSINESS = "517892775330294"
SYSTEM_USER = "122127422199411358"  # «Kenex OS Sync»
NUMBERS = {
    "cubitt": ("1401161895390704", "1148723401648950"),
    "casio": ("2260845124744525", "1027426783796639"),
}
TOKEN = load_env()["META_SYSTEM_USER_TOKEN"]


def graph(path, method="GET", **params):
    url = GRAPH + path + ("?" + urllib.parse.urlencode(params) if params else "")
    req = urllib.request.Request(url, method=method, headers={"Authorization": "Bearer " + TOKEN})
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        sys.exit("Meta: " + json.loads(e.read())["error"].get("message", "error"))


def check(brand):
    waba, phone = NUMBERS[brand]
    users = graph(waba + "/assigned_users", business=BUSINESS, fields="id,tasks")["data"]
    allowed = any(u["id"] == SYSTEM_USER and "MANAGE" in u.get("tasks", []) for u in users)
    p = graph(phone, fields="display_phone_number,status,quality_rating")
    apps = [a["whatsapp_business_api_data"]["name"] for a in graph(waba + "/subscribed_apps")["data"]]
    print(f"{brand}: {p['display_phone_number']} {p['status']} calidad {p['quality_rating']} · permiso de Kenex OS Sync: {'sí' if allowed else 'NO'} · apps: {', '.join(apps)}")
    return allowed


def set_channel(brand, status):
    phone = NUMBERS[brand][1]
    res = run_sql(f"update public.channel_accounts set status = '{status}' where country = 'PA' and kind = 'whatsapp' and external_id = '{phone}' returning name, status;")
    print("Canal en Kenex:", res)


def main():
    if len(sys.argv) == 1:
        for b in NUMBERS:
            check(b)
        return
    action, brand = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else ""
    if action not in ("--conectar", "--desconectar") or brand not in NUMBERS:
        sys.exit(__doc__)
    waba = NUMBERS[brand][0]
    if action == "--conectar":
        if not check(brand):
            sys.exit("Falta asignar la cuenta de WhatsApp a «Kenex OS Sync» con control total. No se cambió nada.")
        set_channel(brand, "active")  # first, so the first message already finds an open channel
        print("Suscripción:", graph(waba + "/subscribed_apps", "POST"))
    else:
        print("Suscripción:", graph(waba + "/subscribed_apps", "DELETE"))
        set_channel(brand, "pending_setup")
    check(brand)


main()

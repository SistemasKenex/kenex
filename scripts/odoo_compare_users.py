"""Compare the Odoo read-only API user (ODOO_*) against the previous one (ODOO_OLD_*), for every query Nova makes.
Usage: python -I -X utf8 scripts/odoo_compare_users.py <Kenex/scripts> <Kenex/.env.local>
Never prints keys. Read-only methods only (enforced by OdooRO)."""
import json, sys
sys.path.insert(0, sys.argv[1])  # Kenex/scripts
from odoo_ro import OdooRO, load_env

env = load_env(sys.argv[2])
# Since 6-dic ODOO_* is the read-only API user and ODOO_OLD_* the previous one.
old = OdooRO(dict(env, ODOO_USER=env["ODOO_OLD_USER"], ODOO_API_KEY=env["ODOO_OLD_API_KEY"]))
new = OdooRO(env)

ok_all = True
def rep(name, ok, detail=""):
    global ok_all
    ok_all &= bool(ok)
    print(("OK   " if ok else "FAIL ") + name + (("  | " + detail) if detail else ""))

def both(model, method, args, kw=None):
    a = old.call(model, method, args, kw or {})
    try:
        b = new.call(model, method, args, kw or {})
    except Exception as e:
        return a, "ERR " + str(e)[:300]
    return a, b

# --- 1. auth + identity
print("== identidad")
uid_old = old.login(); uid_new = new.login()
print("uid actual", uid_old, "variante", old.key_variant, "| uid nuevo", uid_new, "variante", new.key_variant)
me = new.call("res.users", "read", [[uid_new], ["name", "login", "share", "groups_id", "company_ids", "company_id", "active"]])[0]
print("usuario nuevo:", me["name"], me["login"], "share=", me["share"], "company:", me["company_id"], "companies:", me["company_ids"])
grp = new.call("res.groups", "read", [me["groups_id"][:50], ["full_name"]]) if me["groups_id"] else []
print("grupos (%d):" % len(me["groups_id"]), "; ".join(sorted(g["full_name"] for g in grp)))
me_old = old.call("res.users", "read", [[uid_old], ["company_ids"]])[0]
rep("mismas compañías permitidas que el usuario actual", sorted(me_old["company_ids"]) == sorted(me["company_ids"]),
    "actual %s / nuevo %s" % (me_old["company_ids"], me["company_ids"]))

MODELS = ["res.partner", "sale.order", "logistics.dispatch", "logistics.tracking.status", "logistics.agency",
          "stock.picking", "stock.warehouse", "pos.order", "pos.order.line", "account.move"]

# --- 2. write rights must be denied
print("== permisos de escritura (deben ser False)")
for m in MODELS + ["res.users", "account.payment", "product.product"]:
    rights = {}
    for op in ("read", "write", "create", "unlink"):
        try:
            rights[op] = new.call(m, "check_access_rights", [op], {"raise_exception": False})
        except Exception as e:
            rights[op] = "ERR"
    wr = [op for op in ("write", "create", "unlink") if rights[op] is True]
    need_read = m in MODELS
    rep("%-26s read=%s write=%s create=%s unlink=%s" % (m, rights["read"], rights["write"], rights["create"], rights["unlink"]),
        not wr and (rights["read"] is True or not need_read))

# --- 3. same visibility (record rules / companies)
print("== mismos registros visibles (search_count sin filtro)")
for m in MODELS:
    a, b = both(m, "search_count", [[]])
    rep("%-26s actual=%s nuevo=%s" % (m, a, b), a == b)

# --- 4. every field Nova reads must be readable
FIELDS = {
    "res.partner": ["name", "vat", "phone_sanitized", "phone_mobile_search"],
    "sale.order": ["name", "client_order_ref", "partner_id", "state", "date_order", "invoice_status", "amount_total",
                   "currency_id", "brand_ids", "it_dispatch_ids", "pos_order_line_ids", "invoice_ids", "csh_order_id"],
    "pos.order": ["name", "pos_reference", "partner_id", "state", "date_order", "amount_total", "account_move"],
    "pos.order.line": ["order_id"],
    "account.move": ["name", "invoice_date", "payment_state", "state", "move_type"],
    "logistics.dispatch": ["name", "date", "agency_id", "category_id", "tracking_code", "tracking_status_id", "shipped",
                           "label_image_date", "label_image", "customer_vat", "sale_order_id", "partner_id", "department"],
    "stock.picking": ["name", "state", "scheduled_date", "date_done", "location_dest_id", "location_id", "sale_id",
                      "picking_type_code", "partner_id"],
    "stock.warehouse": ["name", "view_location_id"],
}
print("== campos")
for m, fs in FIELDS.items():
    fg = new.call(m, "fields_get", [fs], {"attributes": ["type"]})
    missing = [f for f in fs if f not in fg]
    rep("%-20s %d campos" % (m, len(fs)), not missing, "faltan: %s" % missing if missing else "")

# --- 5. replay Nova's real queries with sample data, compare results
print("== consultas reales de Nova (mismo resultado con ambos usuarios)")
OF = FIELDS["sale.order"][:-1]
def cmp(name, model, method, args, kw=None):
    a, b = both(model, method, args, kw)
    same = json.dumps(a, sort_keys=True, default=str) == json.dumps(b, sort_keys=True, default=str)
    n = len(a) if isinstance(a, list) else a
    rep(name, same and not (isinstance(b, str) and b.startswith("ERR")), "filas=%s" % n if same else "difiere: %s" % str(b)[:200])
    return a

so = old.call("sale.order", "search_read", [[["client_order_ref", "=like", "SCU%"]]], {"fields": ["client_order_ref", "partner_id", "it_dispatch_ids", "pos_order_line_ids"], "limit": 1, "order": "id desc"})[0]
cmp("pedido Shopify por client_order_ref (%s)" % so["client_order_ref"], "sale.order", "search_read",
    [[["client_order_ref", "=", so["client_order_ref"]]]], {"fields": OF, "limit": 1, "order": "id desc"})
sca = old.call("sale.order", "search_read", [[["client_order_ref", "=like", "SCA%"]]], {"fields": ["client_order_ref"], "limit": 1, "order": "id desc"})
if sca:
    cmp("pedido Casio por client_order_ref (%s)" % sca[0]["client_order_ref"], "sale.order", "search_read",
        [[["client_order_ref", "=", sca[0]["client_order_ref"]]]], {"fields": OF, "limit": 1, "order": "id desc"})
s_name = old.call("sale.order", "search_read", [[["name", "=like", "S%"]]], {"fields": ["name"], "limit": 1, "order": "id desc"})[0]["name"]
cmp("pedido Odoo por nombre (%s)" % s_name, "sale.order", "search_read", [[["name", "=", s_name]]], {"fields": OF, "limit": 1, "order": "id desc"})
csh = old.call("sale.order", "search_read", [[["csh_order_id", "!=", False]]], {"fields": ["csh_order_id"], "limit": 1, "order": "id desc"})[0]["csh_order_id"]
base = csh.split("-")[0]
cmp("pedido Cashea por csh_order_id (%s)" % base, "sale.order", "search_read",
    [["|", ["csh_order_id", "=", base], ["csh_order_id", "=like", base + "-%"]]], {"fields": OF, "limit": 1, "order": "id desc"})
pid = so["partner_id"][0] if so["partner_id"] else None
if pid:
    cmp("pedidos recientes del cliente", "sale.order", "search_read", [[["partner_id", "in", [pid]], ["state", "!=", "cancel"]]],
        {"fields": OF, "limit": 5, "order": "date_order desc"})
    cmp("cédula del cliente (vat)", "res.partner", "read", [[pid], ["vat"]])
    p = old.call("res.partner", "read", [[pid], ["phone_sanitized"]])[0]
    if p.get("phone_sanitized"):
        cmp("identificar por teléfono (phone_sanitized)", "res.partner", "search_count", [[["phone_sanitized", "=", p["phone_sanitized"]]]])
        cmp("identificar por teléfono (phone_mobile_search)", "res.partner", "search_count", [[["phone_mobile_search", "ilike", p["phone_sanitized"][-10:]]]])
        cmp("nombre del contacto", "res.partner", "search_read", [[["phone_sanitized", "=", p["phone_sanitized"]]]], {"fields": ["name"], "limit": 1})
pos = old.call("pos.order", "search_read", [[["pos_reference", "!=", False], ["account_move", "!=", False]]], {"fields": ["pos_reference", "account_move"], "limit": 1, "order": "id desc"})[0]
cmp("venta en tienda por ticket (%s)" % pos["pos_reference"], "pos.order", "search_read", [[["pos_reference", "=", pos["pos_reference"]]]],
    {"fields": FIELDS["pos.order"], "limit": 1})
# invoice chain via PdV
web = old.call("sale.order", "search_read", [[["pos_order_line_ids", "!=", False]]], {"fields": ["pos_order_line_ids"], "limit": 1, "order": "id desc"})
if web:
    lines = cmp("factura: líneas del PdV", "pos.order.line", "read", [web[0]["pos_order_line_ids"][:20], ["order_id"]])
    po_ids = sorted({l["order_id"][0] for l in lines if l["order_id"]})
    pos_rows = cmp("factura: orden del PdV", "pos.order", "read", [po_ids[:10], ["account_move"]])
    mv = [r["account_move"][0] for r in pos_rows if r["account_move"]]
    if mv:
        cmp("factura: account.move", "account.move", "read", [mv[:10], FIELDS["account.move"]])
inv = old.call("sale.order", "search_read", [[["invoice_ids", "!=", False]]], {"fields": ["invoice_ids"], "limit": 1, "order": "id desc"})
if inv:
    cmp("factura directa del pedido", "account.move", "read", [inv[0]["invoice_ids"][:10], FIELDS["account.move"]])
# dispatch
d = old.call("logistics.dispatch", "search_read", [[["sale_order_id", "!=", False], ["label_image_date", "!=", False]]], {"fields": ["sale_order_id"], "limit": 1, "order": "id desc"})[0]
cmp("despachos del pedido", "logistics.dispatch", "search_read", [[["sale_order_id", "=", d["sale_order_id"][0]]]],
    {"fields": ["name", "date", "agency_id", "category_id", "tracking_code", "tracking_status_id", "shipped", "label_image_date"], "limit": 5, "order": "date desc"})
cmp("cédula del despacho (customer_vat)", "logistics.dispatch", "read", [[d["id"]], ["customer_vat"]])
a_img = old.call("logistics.dispatch", "read", [[d["id"]], ["label_image"]])[0]["label_image"]
try:
    b_img = new.call("logistics.dispatch", "read", [[d["id"]], ["label_image"]])[0]["label_image"]
except Exception as e:
    b_img = "ERR " + str(e)[:200]
rep("foto de la guía (label_image)", bool(a_img) and a_img == b_img, "%d bytes base64" % len(a_img or ""))
cmp("estados de seguimiento", "logistics.tracking.status", "search_read", [[]], {"fields": ["name"], "limit": 50})
cmp("agencias", "logistics.agency", "search_read", [[]], {"fields": ["name"], "limit": 50})
# pickings fallback
sp = old.call("stock.picking", "search_read", [[["sale_id", "!=", False], ["picking_type_code", "=", "outgoing"]]], {"fields": ["sale_id"], "limit": 1, "order": "id desc"})
if sp:
    cmp("salidas de almacén del pedido", "stock.picking", "search_read", [[["sale_id", "=", sp[0]["sale_id"][0]], ["picking_type_code", "=", "outgoing"]]],
        {"fields": ["name", "state", "scheduled_date", "date_done"], "limit": 5, "order": "id desc"})
# warranty
wh = cmp("almacenes de garantía", "stock.warehouse", "search_read", [["|", ["name", "ilike", "GARA"], ["name", "ilike", "TALLER"]]], {"fields": ["view_location_id"], "limit": 10})
locs = [w["view_location_id"][0] for w in wh if w["view_location_id"]]
if locs:
    wp = old.call("stock.picking", "search_read", [["|", ["location_dest_id", "child_of", locs], ["location_id", "child_of", locs]]], {"fields": ["partner_id"], "limit": 1, "order": "id desc"})
    wpid = [x["partner_id"][0] for x in wp if x["partner_id"]]
    if wpid:
        cmp("movimientos de garantía del cliente", "stock.picking", "search_read",
            [[["partner_id", "in", wpid], "|", ["location_dest_id", "child_of", locs], ["location_id", "child_of", locs]]],
            {"fields": ["name", "state", "date_done", "scheduled_date", "location_dest_id"], "limit": 5, "order": "id desc"})
sd = old.call("logistics.dispatch", "search_read", [[["department", "=", "support"], ["partner_id", "!=", False]]], {"fields": ["partner_id"], "limit": 1, "order": "id desc"})
if sd:
    cmp("reenvíos de garantía (despachos de soporte)", "logistics.dispatch", "search_read", [[["partner_id", "in", [sd[0]["partner_id"][0]]], ["department", "=", "support"]]],
        {"fields": ["name", "date", "agency_id", "tracking_code", "tracking_status_id"], "limit": 5, "order": "date desc"})

print("\nRESULTADO:", "TODO OK" if ok_all else "HAY FALLAS")

"""Cliente Odoo de SOLO LECTURA para la exploracion de Kenex.

Reglas:
- Solo se permiten common.version, common.authenticate y, en object.execute_kw,
  los metodos de la lista blanca READ_METHODS. Cualquier otro metodo aborta el proceso.
- limit <= 50 en search/search_read/name_search/read_group; read <= 50 ids.
- Lee .env.local sin imprimirlo. Nunca imprime la API key.

Uso como modulo:
    from odoo_ro import OdooRO
    o = OdooRO(); o.login()
    o.call("res.company", "search_read", [[]], {"fields": ["name"], "limit": 10})

Uso por CLI (args/kwargs en JSON):
    python -I odoo_ro.py version
    python -I odoo_ro.py call res.company search_read '[[]]' '{"fields":["name"],"limit":5}'
    python -I odoo_ro.py json2probe
"""
import json
import os
import sys
import urllib.error
import urllib.request
import xmlrpc.client

READ_METHODS = frozenset({
    "search", "search_count", "search_read", "read", "read_group",
    "fields_get", "name_search", "check_access_rights",
})
COMMON_METHODS = frozenset({"version", "authenticate"})
MAX_LIMIT = 50
LIMITED = {"search", "search_read", "name_search", "read_group"}

ENV_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".env.local")


class ForbiddenMethod(SystemExit):
    pass


def _abort(msg):
    sys.stderr.write("ABORT (solo lectura): %s\n" % msg)
    raise ForbiddenMethod(2)


def load_env(path=ENV_PATH):
    env = {}
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip('"').strip("'")
    return env


class OdooRO:
    def __init__(self, env=None):
        env = env or load_env()
        self.url = env["ODOO_URL"].rstrip("/")
        self.db = env["ODOO_DB"]
        self.user = env["ODOO_USER"]
        self._key = env["ODOO_API_KEY"]
        self.uid = None
        self.key_variant = None
        self._common = xmlrpc.client.ServerProxy(self.url + "/xmlrpc/2/common", allow_none=True)
        self._object = xmlrpc.client.ServerProxy(self.url + "/xmlrpc/2/object", allow_none=True)

    def __repr__(self):  # nunca exponer la clave
        return "<OdooRO %s db=%s user=%s uid=%s>" % (self.url, self.db, self.user, self.uid)

    # --- common ---
    def common(self, method, *args):
        if method not in COMMON_METHODS:
            _abort("common.%s no permitido" % method)
        return getattr(self._common, method)(*args)

    def version(self):
        return self.common("version")

    def login(self):
        """Prueba la clave tal cual, sin prefijo 'api-' y con prefijo 'api-'."""
        k = self._key
        candidates = [("tal cual", k)]
        if k.startswith("api-"):
            candidates.append(("sin prefijo api-", k[4:]))
        else:
            candidates.append(("con prefijo api-", "api-" + k))
        for label, cand in candidates:
            try:
                uid = self.common("authenticate", self.db, self.user, cand, {})
            except xmlrpc.client.Fault as e:
                sys.stderr.write("authenticate (%s) fault: %s\n" % (label, str(e.faultString)[:200]))
                uid = False
            if uid:
                self.uid, self._key, self.key_variant = uid, cand, label
                return uid
        raise RuntimeError("Autenticacion fallida con todas las variantes de la clave")

    # --- object.execute_kw ---
    def call(self, model, method, args=None, kwargs=None):
        if method not in READ_METHODS:
            _abort("%s.%s no esta en la lista blanca" % (model, method))
        args = list(args or [])
        kwargs = dict(kwargs or {})
        if method in LIMITED:
            lim = kwargs.get("limit")
            if lim is None or not isinstance(lim, int) or lim <= 0 or lim > MAX_LIMIT:
                _abort("%s.%s requiere limit entre 1 y %d" % (model, method, MAX_LIMIT))
        if method == "search_read" and not kwargs.get("fields"):
            _abort("search_read requiere fields explicitos")
        if method == "read":
            ids = args[0] if args else kwargs.get("ids", [])
            if len(ids) > MAX_LIMIT:
                _abort("read de mas de %d ids" % MAX_LIMIT)
            if len(args) < 2 and not kwargs.get("fields"):
                _abort("read requiere fields explicitos")
        if self.uid is None:
            self.login()
        return self._object.execute_kw(self.db, self.uid, self._key, model, method, args, kwargs)

    # --- JSON-2 (Odoo 19+) probe, solo con metodos de la lista blanca ---
    def json2(self, model, method, body):
        if method not in READ_METHODS:
            _abort("json2 %s.%s no esta en la lista blanca" % (model, method))
        if self.uid is None:
            self.login()
        req = urllib.request.Request(
            "%s/json/2/%s/%s" % (self.url, model, method),
            data=json.dumps(body).encode(),
            headers={
                "Authorization": "bearer " + self._key,
                "X-Odoo-Database": self.db,
                "Content-Type": "application/json; charset=utf-8",
                "User-Agent": "odoo-ro-explorer",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.status, json.loads(r.read().decode() or "null")
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode(errors="replace")[:300]


def main(argv):
    o = OdooRO()
    if not argv or argv[0] == "version":
        print(json.dumps(o.version(), indent=1, default=str))
        return
    if argv[0] == "login":
        uid = o.login()
        print("uid=%s variante_clave=%s" % (uid, o.key_variant))
        return
    if argv[0] == "json2probe":
        print(o.json2("res.company", "search_count", {"domain": []}))
        return
    if argv[0] == "call":
        model, method = argv[1], argv[2]
        args = json.loads(argv[3]) if len(argv) > 3 else []
        kwargs = json.loads(argv[4]) if len(argv) > 4 else {}
        print(json.dumps(o.call(model, method, args, kwargs), indent=1, ensure_ascii=False, default=str))
        return
    _abort("comando desconocido %r" % argv[0])


if __name__ == "__main__":
    main(sys.argv[1:])

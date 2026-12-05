"""Cliente Shopify Admin GraphQL de SOLO LECTURA para la exploracion de Kenex.

Reglas:
- La unica escritura HTTP permitida es el POST del token (client credentials grant).
- Solo documentos GraphQL de tipo `query`. Cualquier documento que contenga la palabra
  "mutation" (en cualquier forma) o "subscription" aborta el proceso antes de enviarse.
- Paginacion pequena: first/last <= 50.
- Respeta el throttle: lee extensions.cost y espera si el balance queda bajo.
- Lee .env.local sin imprimirlo. Nunca imprime el client secret ni el token.

Uso como modulo:
    import sys; sys.path.insert(0, r"...\\Kenex\\scripts")
    from shopify_ro import ShopifyRO
    s = ShopifyRO("CUBITT_VE"); s.connect()
    data = s.query("{ shop { name } }")

Uso por CLI:
    python -I shopify_ro.py probe [STORE]          # versiones de API que responden
    python -I shopify_ro.py query [STORE] file.graphql   (o '-' para stdin)
STORE por defecto: CUBITT_VE (lee SHOPIFY_<STORE>_SHOP/_CLIENT_ID/_CLIENT_SECRET).
"""
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

ENV_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".env.local")
# 2026-10 = ultima estable al 5-dic-2026; 2027-01 responde pero es release candidate hasta enero.
API_VERSIONS = ["2026-10", "2026-07", "2026-04", "2026-01"]
PROBE_VERSIONS = ["2027-01"] + API_VERSIONS + ["2025-10"]
MAX_PAGE = 50
UA = "kenex-explorer/1.0 (read-only)"


def _abort(msg):
    sys.stderr.write("ABORT (solo lectura): %s\n" % msg)
    raise SystemExit(2)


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


def guard(doc):
    """Rechaza todo lo que no sea una query pequena."""
    low = doc.lower()
    if "mutation" in low:
        _abort("el documento contiene 'mutation'")
    if "subscription" in low:
        _abort("el documento contiene 'subscription'")
    stripped = re.sub(r"#[^\n]*", "", doc).strip()
    if not (stripped.startswith("{") or re.match(r"query\b", stripped)):
        _abort("el documento debe ser una query")
    for m in re.finditer(r"\b(first|last)\s*:\s*(\d+)", doc):
        if int(m.group(2)) > MAX_PAGE:
            _abort("%s: %s supera %d" % (m.group(1), m.group(2), MAX_PAGE))
    for m in re.finditer(r"\b(first|last)\s*:\s*\$(\w+)", doc):
        pass  # se valida en variables
    return doc


class ShopifyRO:
    def __init__(self, store="CUBITT_VE", env=None):
        env = env or load_env()
        p = "SHOPIFY_%s_" % store
        self.shop = env[p + "SHOP"].replace("https://", "").replace("http://", "").strip("/")
        self._cid = env[p + "CLIENT_ID"]
        self._secret = env[p + "CLIENT_SECRET"]
        self._token = None
        self.scope = None
        self.expires_in = None
        self.version = None
        self.last_cost = None

    def __repr__(self):  # nunca exponer secretos
        return "<ShopifyRO %s api=%s>" % (self.shop, self.version)

    # --- token (unico POST permitido fuera de GraphQL query) ---
    def get_token(self):
        url = "https://%s/admin/oauth/access_token" % self.shop
        body = urllib.parse.urlencode({
            "grant_type": "client_credentials",
            "client_id": self._cid,
            "client_secret": self._secret,
        }).encode()
        req = urllib.request.Request(url, data=body, method="POST", headers={
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json", "User-Agent": UA})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                data = json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            txt = e.read().decode(errors="replace")[:300]
            raise SystemExit("token HTTP %s: %s" % (e.code, txt))
        self._token = data["access_token"]
        self.scope = data.get("scope")
        self.expires_in = data.get("expires_in")
        return True

    def _post_graphql(self, version, doc, variables=None):
        guard(doc)
        if variables:
            for k, v in variables.items():
                if k in ("first", "last") and isinstance(v, int) and v > MAX_PAGE:
                    _abort("variable %s=%s supera %d" % (k, v, MAX_PAGE))
            if "mutation" in json.dumps(variables).lower():
                _abort("variables contienen 'mutation'")
        url = "https://%s/admin/api/%s/graphql.json" % (self.shop, version)
        payload = json.dumps({"query": doc, "variables": variables or {}}).encode()
        req = urllib.request.Request(url, data=payload, method="POST", headers={
            "Content-Type": "application/json", "Accept": "application/json",
            "X-Shopify-Access-Token": self._token, "User-Agent": UA})
        t0 = time.perf_counter()
        with urllib.request.urlopen(req, timeout=60) as r:
            out = json.loads(r.read().decode())
            out["_api_version_served"] = r.headers.get("X-Shopify-API-Version")
        out["_elapsed"] = time.perf_counter() - t0
        return out

    def probe_versions(self):
        res = {}
        for v in PROBE_VERSIONS:
            try:
                out = self._post_graphql(v, "{ shop { name } }")
                res[v] = ("ok, served=%s" % out.get("_api_version_served")) if "data" in out else str(out.get("errors"))[:120]
            except urllib.error.HTTPError as e:
                res[v] = "HTTP %s" % e.code
        return res

    def connect(self):
        if not self._token:
            self.get_token()
        for v in API_VERSIONS:
            try:
                out = self._post_graphql(v, "{ shop { name } }")
                if "data" in out and out.get("_api_version_served") == v:
                    self.version = v
                    return v
            except urllib.error.HTTPError:
                continue
        raise SystemExit("ninguna version de API respondio")

    def query(self, doc, variables=None, raw=False):
        if not self.version:
            self.connect()
        for attempt in range(5):
            try:
                out = self._post_graphql(self.version, doc, variables)
            except urllib.error.HTTPError as e:
                if e.code == 429:
                    time.sleep(2 + attempt * 2)
                    continue
                raise
            errs = out.get("errors") or []
            if any((er.get("extensions") or {}).get("code") == "THROTTLED" for er in errs if isinstance(er, dict)):
                time.sleep(2 + attempt * 2)
                continue
            cost = (out.get("extensions") or {}).get("cost")
            self.last_cost = cost
            if cost:
                ts = cost.get("throttleStatus") or {}
                avail, rate = ts.get("currentlyAvailable", 1000), ts.get("restoreRate", 50) or 50
                if avail < 200:
                    time.sleep(min(10, (200 - avail) / rate))
            return out if raw else out.get("data") if not errs else out
        raise SystemExit("throttle persistente")


def main(argv):
    if len(argv) < 2:
        print(__doc__)
        return
    cmd = argv[1]
    store = argv[2] if len(argv) > 2 and cmd == "probe" else (argv[2] if len(argv) > 3 else "CUBITT_VE")
    s = ShopifyRO(store)
    s.get_token()
    if cmd == "probe":
        print(json.dumps(s.probe_versions(), indent=2))
    elif cmd == "query":
        src = argv[-1]
        doc = sys.stdin.read() if src == "-" else open(src, encoding="utf-8").read()
        print(json.dumps(s.query(doc, raw=True), indent=2, ensure_ascii=False))
    else:
        _abort("comando desconocido")


if __name__ == "__main__":
    main(sys.argv)

// Sources for the official BCV USD→Bs rate. Pure parsing is exported for tests (sources_test.ts).
//
// Primary: https://www.bcv.org.ve/ (home page box "USD" + "Fecha Valor").
//   The BCV server sends the wrong intermediate certificate (it serves "Sectigo RSA Domain Validation
//   Secure Server CA" while its leaf is issued by "Sectigo Public Server Authentication CA OV R36"),
//   so a strict TLS client (Deno/rustls) cannot build the chain. Browsers and Windows fetch the missing
//   intermediate through AIA; Deno does not. Fix: a dedicated HTTP client for this host only that adds
//   the real public intermediate below as an extra trust anchor. TLS stays fully verified (hostname,
//   validity, signature); nothing is disabled, and no other request uses this client.
//   Intermediate: CN=Sectigo Public Server Authentication CA OV R36, issued by Sectigo Public Server
//   Authentication Root R46, valid until 2036-03-21, SHA-256 65:42:D1:76:BE:D5:0F:19:3C:0C:E2:97:AE:44:EC:D8:
//   A0:A8:6B:EC:2E:DE:68:27:69:34:40:59:B4:E7:85:30 (from http://crt.sectigo.com/SectigoPublicServerAuthenticationCAOVR36.crt).
// Fallback: DolarApi (https://ve.dolarapi.com/v1/dolares/oficial), which replicates the BCV rate keyed by
//   fecha valor (checked 5-dic-2026 against the BCV quarterly file for 20-nov…4-dic: identical values).
//   It only lists a rate once its fecha valor has arrived, so it lags the BCV page by one business day.

export type Rate = { source: string; rate: number; valid_on: string; raw?: string };

const UA = "Mozilla/5.0 (compatible; KenexFx/1.0)";
const TIMEOUT_MS = 20_000;

const SECTIGO_OV_R36_PEM = `-----BEGIN CERTIFICATE-----
MIIGTDCCBDSgAwIBAgIQLBo8dulD3d3/GRsxiQrtcTANBgkqhkiG9w0BAQwFADBf
MQswCQYDVQQGEwJHQjEYMBYGA1UEChMPU2VjdGlnbyBMaW1pdGVkMTYwNAYDVQQD
Ey1TZWN0aWdvIFB1YmxpYyBTZXJ2ZXIgQXV0aGVudGljYXRpb24gUm9vdCBSNDYw
HhcNMjEwMzIyMDAwMDAwWhcNMzYwMzIxMjM1OTU5WjBgMQswCQYDVQQGEwJHQjEY
MBYGA1UEChMPU2VjdGlnbyBMaW1pdGVkMTcwNQYDVQQDEy5TZWN0aWdvIFB1Ymxp
YyBTZXJ2ZXIgQXV0aGVudGljYXRpb24gQ0EgT1YgUjM2MIIBojANBgkqhkiG9w0B
AQEFAAOCAY8AMIIBigKCAYEApkMtJ3R06jo0fceI0M52B7K+TyMeGcv2BQ5AVc3j
lYt76TvHIu/nNe22W/RJXX9rWUD/2GE6GF5x0V4bsY7K3IeJ8E7+KzG/TGboySfD
u+F52jqQBbY62ofhYjMeiAbLI02+FqwHeM8uIrUtcX8b2RCxF358TB0NHVccAXZc
FYgZndZCeXxjuca7pJJ20LLUnXtgXcjAE1vY4WvbReW0W6mkeZyNGdmpTcFs5Y+s
yy6LtE5Zocji9J9NlNnReox2RWVyEXpA1ChZ4gqN+ZpVSIQ0HBorVFbBKyhdZyEX
gZgNSNtBRwxqwIzJePJhYd4ZUhO1vk+/uP3nwDk0p95q/j7naXNCSvESnrHPypaB
WRK066nKfPRPi9m9kIOhMdYfS8giFRTcdgL24Ycilj7ecAK9Trh0VbjwouJ4WH+x
bt47u68ZFCD/ac55I0DNHkCpaPruj6e9Rmr7K46wZDAYXuEAqB7tGG/jd6JAA+H2
O44CV98NRsU213f1kScIZntNAgMBAAGjggGBMIIBfTAfBgNVHSMEGDAWgBRWc1hk
lfmSGrASKgRieaFAFYghSTAdBgNVHQ4EFgQU42Z0u3BojSxdTg6mSo+bNyKcgpIw
DgYDVR0PAQH/BAQDAgGGMBIGA1UdEwEB/wQIMAYBAf8CAQAwHQYDVR0lBBYwFAYI
KwYBBQUHAwEGCCsGAQUFBwMCMBsGA1UdIAQUMBIwBgYEVR0gADAIBgZngQwBAgIw
VAYDVR0fBE0wSzBJoEegRYZDaHR0cDovL2NybC5zZWN0aWdvLmNvbS9TZWN0aWdv
UHVibGljU2VydmVyQXV0aGVudGljYXRpb25Sb290UjQ2LmNybDCBhAYIKwYBBQUH
AQEEeDB2ME8GCCsGAQUFBzAChkNodHRwOi8vY3J0LnNlY3RpZ28uY29tL1NlY3Rp
Z29QdWJsaWNTZXJ2ZXJBdXRoZW50aWNhdGlvblJvb3RSNDYucDdjMCMGCCsGAQUF
BzABhhdodHRwOi8vb2NzcC5zZWN0aWdvLmNvbTANBgkqhkiG9w0BAQwFAAOCAgEA
BZXWDHWC3cubb/e1I1kzi8lPFiK/ZUoH09ufmVOrc5ObYH/XKkWUexSPqRkwKFKr
7r8OuG+p7VNB8rifX6uopqKAgsvZtZsq7iAFw04To6vNcxeBt1Eush3cQ4b8nbQR
MQLChgEAqwhuXp9P48T4QEBSksYav7+aFjNySsLYlPzNqVM3RNwvBdvp6vgDtGwc
xlKQZVuuNVIaoYyls8swhxDeSHKpRdxRauTLZ+pl+wGvy0pnrLEJGSz9mOEmfbod
e/XopR2NGqaHJ6bIjyxPu6UtyQGI26En7UAEozACrHz06Nx2jTAY9E6NeB6XuobE
wLK025ZRmvglcURG1BrV24tGHHTgxCe8M3oGlpUSMTKQ2dkgljZVYt+gKdFtWELZ
MuRdi+X3XsrR8LFz+aLUiDRfQqhmw3RxjIyVKvvu9UPYY1nsvxYmFnUSeM+2q1z/
iPUry+xDY9MC6+IhleKT094VKdFVp7LXH42+wvU+17lRolQ2mK2N/nBLVBwaIhib
QXw4VYKwB86Bc6eS6iqsc94KEgD/U4VsjmgfhK+Xp4NM+VYzTTa3QeV3p8xOM0cw
q1p8oZFA+OBcz3FYWpDIe5j0NWKlw9hXsTyPY/HeZUV59akskSOSRSmDfe8wJDPX
58uB9/7lud0G3x0pxQAcffP0ayKavNwDTw4UfJ34cEw=
-----END CERTIFICATE-----`;

/** "936,35180000" or "1.036,35" (Venezuelan format) → number. */
export function parseVeNumber(s: string): number {
  const n = Number(s.trim().replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
}

/** Extracts the USD rate and its fecha valor from the BCV home page HTML. Throws if the layout changed. */
export function parseBcvHome(html: string): Rate {
  const box = html.match(/id="dolar"[\s\S]{0,1500}?<strong[^>]*>\s*([\d.,]+)\s*<\/strong>/i);
  if (!box) throw new Error("BCV: no se encontró el recuadro USD (id=\"dolar\")");
  const rate = parseVeNumber(box[1]);
  const after = html.slice((box.index ?? 0) + box[0].length);
  const fv = after.match(/Fecha\s+Valor:\s*<span[^>]*content="(\d{4}-\d{2}-\d{2})/i);
  if (!fv) throw new Error("BCV: no se encontró la Fecha Valor");
  if (!(rate > 0)) throw new Error(`BCV: tasa ilegible "${box[1]}"`);
  return { source: "bcv", rate, valid_on: fv[1], raw: box[1] };
}

/** DolarApi /v1/dolares/oficial → Rate. */
export function parseDolarApi(body: any): Rate {
  const rate = Number(body?.promedio);
  const date = String(body?.fechaActualizacion ?? "").slice(0, 10);
  if (!(rate > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("DolarApi: respuesta inesperada");
  return { source: "fallback:dolarapi", rate, valid_on: date };
}

let bcvClient: unknown = null;
function bcvHttpClient(): unknown {
  // Deno.createHttpClient adds caCerts on top of the default roots. If the runtime lacks it, plain fetch
  // is used (it will fail on the broken chain and the fallback takes over, with an incident).
  const d = Deno as any;
  if (!bcvClient && typeof d.createHttpClient === "function") bcvClient = d.createHttpClient({ caCerts: [SECTIGO_OV_R36_PEM] });
  return bcvClient;
}

export async function fetchBcv(): Promise<Rate> {
  const client = bcvHttpClient();
  const res = await fetch("https://www.bcv.org.ve/", {
    headers: { "User-Agent": UA, Accept: "text/html" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    ...(client ? { client } : {}),
  } as RequestInit);
  if (!res.ok) throw new Error(`BCV HTTP ${res.status}`);
  return parseBcvHome(await res.text());
}

export async function fetchDolarApi(): Promise<Rate> {
  const res = await fetch("https://ve.dolarapi.com/v1/dolares/oficial", {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`DolarApi HTTP ${res.status}`);
  return parseDolarApi(await res.json());
}

/** DolarApi history (keyed by fecha valor), only dates >= sinceIso. Used for backfill. */
export async function fetchDolarApiHistory(sinceIso: string): Promise<Rate[]> {
  const res = await fetch("https://ve.dolarapi.com/v1/historicos/dolares/oficial", {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`DolarApi historicos HTTP ${res.status}`);
  const rows = (await res.json()) as any[];
  return rows
    .filter((r) => typeof r?.fecha === "string" && r.fecha >= sinceIso && Number(r.promedio) > 0)
    .map((r) => ({ source: "fallback:dolarapi", rate: Number(r.promedio), valid_on: r.fecha }));
}

/** YYYY-MM-DD in the given IANA timezone. */
export function todayIn(tz: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

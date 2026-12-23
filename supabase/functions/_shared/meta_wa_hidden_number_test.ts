// PEN-15885: the whole path of a customer who hides the number, against a stub of PostgREST and of the Graph API.
import { assertEquals } from "jsr:@std/assert@1";

Deno.env.set("SUPABASE_URL", "http://stub.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "stub");
Deno.env.set("WA_STUB_TOKEN", "stub");
const { flushOutbox, processMetaBody } = await import("./meta.ts");

const BSUID = "VE.1579962684038002";
type Call = { method: string; path: string; query: URLSearchParams; body: any };

let calls: Call[] = [];
let routes: (c: Call) => unknown = () => null;
// installed once: the Supabase client keeps the fetch it finds when it is created
const realFetch = globalThis.fetch;
const stubFetch = (async (input: any, init?: any) => {
  const req = new Request(input, init);
  const url = new URL(req.url);
  if (!["stub.local", "graph.facebook.com"].includes(url.hostname)) return realFetch(input, init);
  const text = await req.text();
  const c: Call = { method: req.method, path: url.pathname.replace("/rest/v1/", ""), query: url.searchParams, body: text ? JSON.parse(text) : null };
  calls.push(c);
  const out = routes(c);
  const one = req.headers.get("accept")?.includes("vnd.pgrst.object");
  return Response.json(one && Array.isArray(out) ? out[0] ?? null : out ?? (one || c.path.startsWith("rpc/") ? null : []));
}) as typeof fetch;

/** Answers every request with `r` and returns what was sent. */
async function withStub(r: (c: Call) => unknown, run: () => Promise<unknown>): Promise<Call[]> {
  calls = [];
  routes = r;
  globalThis.fetch = stubFetch;
  try {
    await run();
  } finally {
    globalThis.fetch = realFetch;
  }
  return calls;
}

const event = (message: Record<string, unknown>, contact: Record<string, unknown>) => ({
  object: "whatsapp_business_account",
  entry: [{ id: "1", changes: [{ field: "messages", value: { metadata: { phone_number_id: "PN" }, contacts: [contact], messages: [{ id: "wamid.1", type: "text", text: { body: "Hola" }, ...message }] } }] }],
});
const hidden = event({ from_user_id: BSUID }, { user_id: BSUID, profile: { name: "Ana", username: "anap" } });

const base = (identities: unknown[]) => (c: Call) => {
  if (c.path === "channel_accounts") return [{ id: "acc", kind: "whatsapp", token_secret_name: "WA_STUB_TOKEN" }];
  if (c.path === "inboxes") return [{ id: "inb", country: "VE", brand: "cubitt" }];
  if (c.path === "contact_identities" && c.method === "GET") return identities.filter((i: any) => ["external_id", "wa_user_id"].every((k) => !c.query.get(k) || c.query.get(k) === `eq.${i[k]}`));
  if (c.path === "contacts" && c.method === "POST") return [{ id: "new-contact" }];
  if (c.path === "conversations" && c.method === "POST") return [{ id: "conv" }];
  if (c.path === "rpc/motor_ingest") return { duplicate: false, message_id: "m" };
  return null;
};
const find = (calls: Call[], method: string, path: string) => calls.find((c) => c.method === method && c.path === path);

Deno.test("a hidden number enters the inbox as its own contact, without phone", async () => {
  const calls = await withStub(base([]), () => processMetaBody(hidden));
  assertEquals(find(calls, "POST", "contacts")!.body, { country: "VE", name: "Ana (@anap)", phone_e164: null, attrs: { source: "whatsapp" } });
  assertEquals(find(calls, "POST", "contact_identities")!.body, { contact_id: "new-contact", channel_account_id: "acc", external_id: BSUID, wa_user_id: BSUID, verified_level: 0 });
  assertEquals(find(calls, "POST", "rpc/motor_ingest")!.body.p_body, "Hola");
});

Deno.test("a known customer who hides the number stays the same contact", async () => {
  const calls = await withStub(base([{ id: "i", contact_id: "known", external_id: "584121234567", wa_user_id: BSUID }]), () => processMetaBody(hidden));
  assertEquals(find(calls, "POST", "contacts"), undefined);
  assertEquals(find(calls, "PATCH", "contact_identities"), undefined);
  assertEquals(find(calls, "POST", "conversations")!.body.contact_id, "known");
});

Deno.test("the number appears later: same contact, now answered by number", async () => {
  const shown = event({ from: "584121234567", from_user_id: BSUID }, { wa_id: "584121234567", user_id: BSUID, profile: { name: "Ana" } });
  const calls = await withStub(base([{ id: "i", contact_id: "known", external_id: BSUID, wa_user_id: BSUID }]), () => processMetaBody(shown));
  assertEquals(find(calls, "POST", "contacts"), undefined);
  assertEquals(find(calls, "PATCH", "contact_identities")!.body, { external_id: "584121234567", verified_level: 1 });
  assertEquals(find(calls, "PATCH", "contacts")!.body, { phone_e164: "+584121234567" });
});

Deno.test("a customer with a number, as before; the user id is linked once", async () => {
  const shown = event({ from: "584121234567", from_user_id: BSUID }, { wa_id: "584121234567", user_id: BSUID, profile: { name: "Ana" } });
  const first = await withStub(base([]), () => processMetaBody(shown));
  assertEquals(find(first, "POST", "contacts")!.body, { country: "VE", name: "Ana", phone_e164: "+584121234567", attrs: { source: "whatsapp" } });
  assertEquals(find(first, "POST", "contact_identities")!.body.external_id, "584121234567");
  const linked = await withStub(base([{ id: "i", contact_id: "known", external_id: "584121234567", wa_user_id: null }]), () => processMetaBody(shown));
  assertEquals(find(linked, "PATCH", "contact_identities")!.body, { wa_user_id: BSUID });
});

for (const [to, address] of [[BSUID, { recipient: BSUID }], ["584121234567", { to: "584121234567" }]] as const) {
  Deno.test(`the advisor's reply is addressed with ${Object.keys(address)[0]}`, async () => {
    const calls = await withStub((c) => {
      if (c.path === "rpc/motor_outbox_claim_messages") return [{ id: "o", conversation_id: "conv", created_at: "2026-12-23", payload: { kind: "text", body: "Hola Ana" } }];
      if (c.path === "rpc/motor_outbox_targets") return [{ outbox_id: "o", account_id: "acc", kind: "whatsapp", external_id: "PN", token_secret_name: "WA_STUB_TOKEN", status: "active", recipient: to }];
      if (c.path.endsWith("/PN/messages")) return { messages: [{ id: "wamid.out" }] };
      return null;
    }, () => flushOutbox(1, { messageIds: ["m"] }));
    assertEquals(calls.find((c) => c.path.endsWith("/PN/messages"))!.body, { messaging_product: "whatsapp", ...address, type: "text", text: { body: "Hola Ana", preview_url: true } });
  });
}

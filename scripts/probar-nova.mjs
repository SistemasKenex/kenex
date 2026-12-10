// Live check of Nova through the public web chat; the conversation is labelled `test` and resolved at the end.
// Brand: NOVA_SLUG=casio-ve node scripts/probar-nova.mjs .env.local "pregunta" (default cubitt-ve).
import fs from 'node:fs';
const [envPath, ...preguntas] = process.argv.slice(2);
const env = Object.fromEntries(fs.readFileSync(envPath, 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]));
const FN = 'https://pfmorgdfdalskqetysax.supabase.co/functions/v1/webchat';
const call = async (b) => (await fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://cubitt.com.ve' }, body: JSON.stringify(b) })).json();
const sql = async (q) => (await fetch('https://api.supabase.com/v1/projects/pfmorgdfdalskqetysax/database/query', { method: 'POST', headers: { Authorization: 'Bearer ' + env.SUPABASE_ACCESS_TOKEN, 'Content-Type': 'application/json', 'User-Agent': 'kenex-scripts' }, body: JSON.stringify({ query: q }) })).json();
const s = await call({ action: 'start', slug: process.env.NOVA_SLUG || 'cubitt-ve' });
if (!s.session_token) { console.log('start', s); process.exit(1); }
await sql(`update public.conversations set labels = array_append(coalesce(labels,'{}'),'test') where id = '${s.conversation_id}';`);
let after = null;
// A question that starts with ">>" is sent 3 s after the previous one without waiting for Nova (lands while the model
// is answering; conv 1244, 6-dic).
for (const [i, raw] of preguntas.entries()) {
  if (raw.startsWith('>>')) continue; // already sent with its group
  const group = [raw];
  for (let j = i + 1; preguntas[j]?.startsWith('>>'); j++) group.push(preguntas[j].slice(2).trim());
  for (const [k, p] of group.entries()) {
    if (k) await new Promise((r) => setTimeout(r, 3000));
    await call({ action: 'send', session_token: s.session_token, client_msg_id: crypto.randomUUID(), text: p });
    console.log('\n> CLIENTE:', p);
  }
  const t0 = Date.now(); let got = false;
  while (Date.now() - t0 < 90000 && !(got && Date.now() - t0 > 25000)) {
    await new Promise((r) => setTimeout(r, 3000));
    const r = await call({ action: 'poll', session_token: s.session_token, after });
    for (const m of r.messages ?? []) { after = m.created_at ?? m.id; if (m.direction === 'out' || m.author_type === 'ai') { console.log('< NOVA:', m.body ?? m.text); got = true; } }
  }
}
const runs = await sql(`select outcome, guard_flags, tools from public.ai_runs where conversation_id = '${s.conversation_id}' order by created_at;`);
console.log('\nruns:', JSON.stringify(runs));
await sql(`update public.conversations set status = 'resolved' where id = '${s.conversation_id}';`);
console.log('conversación de prueba', s.conversation_id, 'resuelta');

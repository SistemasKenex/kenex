// Web chat transport. The public page talks ONLY to the Edge Function `webchat` (never to tables: anon has no grants).
// Contract (docs/CONTRATO-DATOS.md + PLAN §3): POST {action:'start'|'send'|'poll', ...}.
// The mock exists only for local development behind NEXT_PUBLIC_WEBCHAT_MOCK=1.
import { SUPABASE_ANON_KEY, SUPABASE_CONFIGURED, WEBCHAT_MOCK, functionsUrl } from '../env';
import { AGENT_PERSONA, storeName } from '../labels';
import type { WebchatMessage, WebchatPollResponse, WebchatStartResponse } from '../types';

export interface StartInput {
  slug: string;
  name?: string;
  phone?: string;
}
export interface WebchatTransport {
  readonly mock: boolean;
  start(input: StartInput): Promise<WebchatStartResponse>;
  send(token: string, clientMsgId: string, text: string): Promise<{ message?: WebchatMessage | null }>;
  poll(token: string, after: string | null): Promise<WebchatPollResponse>;
}

export class WebchatError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
    this.name = 'WebchatError';
  }
}

async function call<T>(body: Record<string, unknown>): Promise<T> {
  if (!SUPABASE_CONFIGURED) throw new WebchatError('El chat no está configurado en este entorno.', 0);
  let res: Response;
  try {
    res = await fetch(functionsUrl('webchat'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    throw new WebchatError('Sin conexión. Revisa tu internet e intenta de nuevo.', 0);
  }
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) {
    const msg = (json as { error?: string; message?: string } | null)?.error ?? (json as { message?: string } | null)?.message;
    if (res.status === 404) throw new WebchatError(msg && !/not found/i.test(msg) ? msg : 'Este chat no está disponible en este momento.', 404);
    if (res.status === 429) throw new WebchatError('Vas muy rápido. Espera unos segundos e intenta de nuevo.', 429);
    throw new WebchatError(msg || `El chat no respondió (${res.status}).`, res.status);
  }
  return json as T;
}

const real: WebchatTransport = {
  mock: false,
  start: (i) => call<WebchatStartResponse>({ action: 'start', slug: i.slug, name: i.name || undefined, phone: i.phone || undefined }),
  send: (token, client_msg_id, text) => call<{ message?: WebchatMessage | null }>({ action: 'send', session_token: token, client_msg_id, text }),
  poll: (token, after) => call<WebchatPollResponse>({ action: 'poll', session_token: token, after }),
};

// ---------------- Mock (dev only) ----------------
interface MockState {
  slug: string;
  msgs: WebchatMessage[];
  typingUntil: number;
}
const mockKey = (t: string) => `kenex.webchat.mock.${t}`;
function loadMock(token: string): MockState | null {
  try {
    return JSON.parse(sessionStorage.getItem(mockKey(token)) ?? 'null') as MockState | null;
  } catch {
    return null;
  }
}
function saveMock(token: string, s: MockState) {
  sessionStorage.setItem(mockKey(token), JSON.stringify(s));
}
const rid = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2));
function mockReply(slug: string, text: string): WebchatMessage[] {
  const casio = slug.startsWith('casio');
  const t = text.toLowerCase();
  const at = new Date().toISOString();
  const base = { direction: 'out' as const, author_type: 'ai' as const, created_at: at };
  if (/precio|cu[aá]nto|reloj|modelo|negro|comprar/.test(t)) {
    return [
      { ...base, id: rid(), kind: 'text', body: casio ? 'Te muestro el G-Shock GA-2100 en negro, disponible en Caracas:' : 'Te muestro el Cubitt Viva en negro, disponible en Caracas:' },
      {
        ...base,
        id: rid(),
        kind: 'product_card',
        body: null,
        payload: casio
          ? { title: 'G-Shock GA-2100-1A1 · Negro', price_usd: 129, url: 'https://example.com/ga-2100', available: true, image_url: null, subtitle: 'Paga con Cashea' }
          : { title: 'Cubitt Viva · Negro', price_usd: 49, compare_at_usd: 59, url: 'https://example.com/viva', available: true, low_stock: true, image_url: null, subtitle: 'Paga con Cashea' },
      },
    ];
  }
  if (/garant/.test(t)) return [{ ...base, id: rid(), kind: 'text', body: 'La garantía es de 12 meses por defectos de fábrica. ¿Me compartes tu número de pedido para revisarlo?' }];
  if (/humano|asesor|persona/.test(t)) return [{ ...base, id: rid(), kind: 'event', body: 'Te paso con una persona del equipo. Te responderá por aquí.' }];
  return [{ ...base, id: rid(), kind: 'text', body: '¡Listo! (respuesta simulada) Pregúntame por un modelo, su precio o la garantía.' }];
}

const mock: WebchatTransport = {
  mock: true,
  async start(i) {
    await new Promise((r) => setTimeout(r, 350));
    const token = `mock-${rid()}`;
    const brand = i.slug.startsWith('casio') ? 'casio' : 'cubitt';
    const welcome = `¡Hola${i.name ? ` ${i.name.split(' ')[0]}` : ''}! Soy ${AGENT_PERSONA}, asistente virtual de ${storeName(brand)}. Te ayudo con modelos, precios, pedidos y garantías.`;
    saveMock(token, { slug: i.slug, msgs: [{ id: rid(), direction: 'out', author_type: 'ai', kind: 'text', body: welcome, created_at: new Date().toISOString() }], typingUntil: 0 });
    return { session_token: token, conversation_id: rid(), welcome: null, brand, title: `${brand === 'casio' ? 'Casio' : 'Cubitt'} Venezuela` };
  },
  async send(token, client_msg_id, text) {
    const s = loadMock(token);
    if (!s) throw new WebchatError('Sesión vencida', 401);
    const m: WebchatMessage = { id: rid(), direction: 'in', author_type: 'contact', kind: 'text', body: text, created_at: new Date().toISOString(), client_msg_id };
    s.msgs.push(m);
    s.typingUntil = Date.now() + 1400;
    saveMock(token, s);
    setTimeout(() => {
      const cur = loadMock(token);
      if (!cur) return;
      cur.msgs.push(...mockReply(cur.slug, text));
      cur.typingUntil = 0;
      saveMock(token, cur);
    }, 1400);
    return { message: m };
  },
  async poll(token, after) {
    const s = loadMock(token);
    if (!s) throw new WebchatError('Sesión vencida', 401);
    return { messages: s.msgs.filter((m) => !after || m.created_at > after), typing: Date.now() < s.typingUntil };
  },
};

export const webchat: WebchatTransport = WEBCHAT_MOCK ? mock : real;

// ---------------- Session persistence ----------------
export interface StoredSession {
  token: string;
  conversationId: string;
  brand: string | null;
  title: string | null;
  mock: boolean;
}
const sessKey = (slug: string) => `kenex.webchat.${slug}`;
export function loadSession(slug: string): StoredSession | null {
  try {
    const s = JSON.parse(localStorage.getItem(sessKey(slug)) ?? 'null') as StoredSession | null;
    return s && s.mock === webchat.mock ? s : null;
  } catch {
    return null;
  }
}
export function saveSession(slug: string, s: StoredSession) {
  localStorage.setItem(sessKey(slug), JSON.stringify(s));
}
export function clearSession(slug: string) {
  localStorage.removeItem(sessKey(slug));
}

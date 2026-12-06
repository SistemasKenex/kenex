// Web chat transport. The public page talks ONLY to the Edge Function `webchat` (never to tables: anon has no grants).
// Contract (docs/CONTRATO-DATOS.md + PLAN §3): POST {action:'start'|'send'|'poll'|'cart_get'|'cart_add'|'cart_set_qty', ...}.
// The mock exists only for local development behind NEXT_PUBLIC_WEBCHAT_MOCK=1.
import { SUPABASE_ANON_KEY, SUPABASE_CONFIGURED, WEBCHAT_MOCK, functionsUrl } from '../env';
import { AGENT_PERSONA, storeName } from '../labels';
import { asCartState, cartSubtotal } from '../cart';
import type { CartItem, CartState, WebchatMessage, WebchatPollResponse, WebchatStartResponse } from '../types';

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
  cartGet(token: string): Promise<CartState>;
  /** hint = what the card shows (only the mock uses it; the server reads the variant from the catalog). */
  cartAdd(token: string, variantGid: string, qty?: number, hint?: Partial<CartItem>, opId?: string): Promise<CartState>;
  cartSetQty(token: string, variantGid: string, qty: number, opId?: string): Promise<CartState>;
  /** Attachments (contrato "Adjuntos webchat"): signed upload URL → PUT the file → send with storage_path. */
  uploadUrl(token: string, kind: MediaKind, mime: string, bytes: number): Promise<{ upload_url: string; storage_path: string }>;
  uploadFile(uploadUrl: string, file: Blob, mime: string, onProgress?: (fraction: number) => void): Promise<void>;
  sendMedia(token: string, clientMsgId: string, m: { kind: MediaKind; storage_path: string; text?: string; duration_s?: number }): Promise<{ message?: WebchatMessage | null }>;
}
export type MediaKind = 'audio' | 'image';

/** PUT to a signed Storage upload URL with progress (fetch has no upload progress). */
export function xhrPut(url: string, file: Blob, mime: string, onProgress?: (f: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url);
    x.setRequestHeader('Content-Type', mime);
    x.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : reject(new WebchatError(`No se pudo subir el archivo (${x.status}).`, x.status)));
    x.onerror = () => reject(new WebchatError('Sin conexión. No se pudo subir el archivo.', 0));
    x.send(file);
  });
}

const EMPTY_CART: CartState = { items: [], subtotal_usd: 0, bs_label: null, checkout_url: null };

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
    // The server explains its own limit (e.g. too many new chats from this connection); generic text is only a fallback.
    if (res.status === 429) throw new WebchatError(msg || 'Vas muy rápido. Espera unos segundos e intenta de nuevo.', 429);
    throw new WebchatError(msg || `El chat no respondió (${res.status}).`, res.status);
  }
  return json as T;
}

/** Satisfaction survey (0448), keyed by the survey token: the chat card and the /s/<token> page use these. */
export interface CsatState {
  status: 'sent' | 'answered';
  score: number | null;
  comment: string | null;
  brand: string | null;
  brand_name: string;
  expired: boolean;
  editable: boolean;
}
export const csatGet = (token: string) => call<CsatState>({ action: 'csat_get', token });
export const csatSubmit = (token: string, score: number, comment: string) => call<{ ok: boolean; score: number }>({ action: 'csat_submit', token, score, comment });

const real: WebchatTransport = {
  mock: false,
  start: (i) => call<WebchatStartResponse>({ action: 'start', slug: i.slug, name: i.name || undefined, phone: i.phone || undefined }),
  send: (token, client_msg_id, text) => call<{ message?: WebchatMessage | null }>({ action: 'send', session_token: token, client_msg_id, text }),
  poll: (token, after) => call<WebchatPollResponse>({ action: 'poll', session_token: token, after }),
  cartGet: async (token) => asCartState(await call<unknown>({ action: 'cart_get', session_token: token })) ?? EMPTY_CART,
  // cart_add / cart_set_qty may answer with the cart or just {ok}: fall back to cart_get.
  // client_op_id makes each click idempotent (contrato Carrito).
  cartAdd: async (token, variant_gid, qty = 1, _hint, opId) =>
    asCartState(await call<unknown>({ action: 'cart_add', session_token: token, variant_gid, qty, client_op_id: opId })) ?? real.cartGet(token),
  cartSetQty: async (token, variant_gid, qty, opId) =>
    asCartState(await call<unknown>({ action: 'cart_set_qty', session_token: token, variant_gid, qty, client_op_id: opId })) ?? real.cartGet(token),
  uploadUrl: (token, kind, mime, bytes) => call<{ upload_url: string; storage_path: string }>({ action: 'upload_url', session_token: token, kind, mime, bytes }),
  uploadFile: (url, file, mime, onProgress) => xhrPut(url, file, mime, onProgress),
  sendMedia: (token, client_msg_id, m) => call<{ message?: WebchatMessage | null }>({ action: 'send', session_token: token, client_msg_id, ...m }),
};

// ---------------- Mock (dev only) ----------------
interface MockState {
  slug: string;
  msgs: WebchatMessage[];
  typingUntil: number;
  cart?: CartItem[];
}
const MOCK_RATE = 935.4819;
const mockFiles = new Map<string, string>(); // upload id → object URL (dev mock only)
const mockBs = (usd: number) => `Bs ${(usd * MOCK_RATE).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} a tasa BCV del 04/12/2026`;
function mockCart(s: MockState): CartState {
  const items = s.cart ?? [];
  const sub = cartSubtotal(items);
  const domain = s.slug.startsWith('casio') ? 'casio.com.ve' : 'cubitt.com.ve';
  return {
    items,
    subtotal_usd: sub,
    bs_label: items.length ? mockBs(sub) : null,
    checkout_url: items.length ? `https://${domain}/cart/${items.map((i) => `${i.variant_gid.split('/').pop()}:${i.qty}`).join(',')}?storefront=true&utm_source=kenex&utm_medium=chat` : null,
    unavailable: [],
    payment_note: items.length ? 'En el carrito eliges si pagas en bolívares (Pago Móvil, débito inmediato, tarjeta o Cashea) o en divisas.' : null,
  };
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
function mockReply(slug: string, text: string, state?: MockState): WebchatMessage[] {
  const casio = slug.startsWith('casio');
  const t = text.toLowerCase();
  const at = new Date().toISOString();
  const base = { direction: 'out' as const, author_type: 'ai' as const, created_at: at };
  if (/precio|cu[aá]nto|reloj|modelo|negro|comprar/.test(t)) {
    return [
      { ...base, id: rid(), kind: 'text', body: casio ? 'Te muestro el G-Shock GA-2100 en negro, disponible en Caracas:' : 'Te muestro el Cubitt Viva en negro, disponible en Caracas:' },
      ...(casio
        ? [
            { title: 'G-Shock GA-2100-1A1 · Negro', price_usd: 129, url: 'https://example.com/ga-2100', available: true, image_url: null, subtitle: 'Paga con Cashea', variant_gid: 'gid://shopify/ProductVariant/1001', legacy_id: '1001', bs_label: mockBs(129) },
            { title: 'Casio Vintage A168WA-1 · Plateado', price_usd: 69, url: 'https://example.com/a168', available: true, image_url: null, variant_gid: 'gid://shopify/ProductVariant/1002', legacy_id: '1002', bs_label: mockBs(69) },
          ]
        : [
            { title: 'AURA Pro 2 · negro (Obsidian Black)', price_usd: 79, url: 'https://example.com/aura-pro-2', available: true, image_url: null, subtitle: 'AMOLED · GPS', variant_gid: 'gid://shopify/ProductVariant/2001', legacy_id: '2001', bs_label: mockBs(79) },
            { title: 'Cubitt Viva · Negro', price_usd: 49, compare_at_usd: 59, url: 'https://example.com/viva', available: true, low_stock: true, image_url: null, subtitle: 'Paga con Cashea', variant_gid: 'gid://shopify/ProductVariant/2002', legacy_id: '2002', bs_label: mockBs(49) },
          ]
      ).map((payload) => ({ ...base, id: rid(), kind: 'product_card' as const, body: payload.title, payload })),
    ];
  }
  if (/pagar|listo|checkout|carrito|eso es todo/.test(t) && state) {
    const c = mockCart(state);
    if (!c.items.length) return [{ ...base, id: rid(), kind: 'text', body: 'Tu carrito está vacío. Agrega un producto desde una ficha y te armo el link de pago.' }];
    return [
      { ...base, id: rid(), kind: 'text', body: '¡Listo! Te armé el carrito con todo lo que elegiste. Puedes pagar con este link:' },
      {
        ...base,
        id: rid(),
        kind: 'text',
        body: `Paga aquí: ${c.checkout_url}`,
        payload: { cart_checkout: { url: c.checkout_url, items: c.items.map((i) => ({ title: i.title, variant_title: i.variant_title, qty: i.qty, price_usd: i.price_usd, image_url: i.image_url })), subtotal_usd: c.subtotal_usd, bs_label: c.bs_label } },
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
    // Dev mock: window.__kenexMockStartFail = N makes the next N starts fail with the server's 429 text.
    const w = window as unknown as { __kenexMockStartFail?: number };
    if (w.__kenexMockStartFail) {
      w.__kenexMockStartFail--;
      throw new WebchatError('Demasiados chats nuevos desde esta conexión. Intenta más tarde.', 429);
    }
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
      cur.msgs.push(...mockReply(cur.slug, text, cur));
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
  async uploadUrl(token, kind, mime, bytes) {
    if (!loadMock(token)) throw new WebchatError('Sesión vencida', 401);
    if (bytes > 8 * 1024 * 1024) throw new WebchatError('El archivo pesa más de 8 MB.', 400);
    const id = rid();
    return { upload_url: `mock://upload/${id}`, storage_path: `webchat/mock/${id}.${kind === 'audio' ? (mime.includes('mp4') ? 'm4a' : 'webm') : 'jpg'}` };
  },
  async uploadFile(url, file, _mime, onProgress) {
    // Dev mock: fake progress; window.__kenexMockUploadFail = N makes the next N uploads fail (retry test).
    const w = window as unknown as { __kenexMockUploadFail?: number };
    for (let i = 1; i <= 5; i++) {
      await new Promise((r) => setTimeout(r, 120));
      onProgress?.(i / 5);
      if (i === 3 && w.__kenexMockUploadFail) {
        w.__kenexMockUploadFail--;
        throw new WebchatError('Sin conexión. No se pudo subir el archivo.', 0);
      }
    }
    mockFiles.set(url.replace('mock://upload/', ''), URL.createObjectURL(file));
  },
  async sendMedia(token, client_msg_id, m) {
    const s = loadMock(token);
    if (!s) throw new WebchatError('Sesión vencida', 401);
    const id = m.storage_path.split('/').pop()!.split('.')[0];
    const media_url = mockFiles.get(id) ?? null;
    const msg: WebchatMessage = {
      id: rid(),
      direction: 'in',
      author_type: 'contact',
      kind: m.kind,
      body: m.text ?? null,
      created_at: new Date().toISOString(),
      client_msg_id,
      payload: { media_url, mime: m.kind === 'audio' ? 'audio/webm' : 'image/jpeg', duration_s: m.duration_s ?? null, transcript: null, storage_path: m.storage_path },
    };
    s.msgs.push(msg);
    s.typingUntil = Date.now() + 1600;
    saveMock(token, s);
    setTimeout(() => {
      const cur = loadMock(token);
      if (!cur) return;
      const x = cur.msgs.find((y) => y.id === msg.id);
      if (x && m.kind === 'audio') x.payload = { ...(x.payload as object), transcript: 'Hola, quería saber si tienen el AURA Pro 2 en negro. (transcripción simulada)' };
      cur.msgs.push({ id: rid(), direction: 'out', author_type: 'ai', kind: 'text', created_at: new Date().toISOString(), body: m.kind === 'audio' ? '¡Te escuché! Sí, el AURA Pro 2 negro está disponible. (respuesta simulada)' : '¡Recibí tu foto! Déjame revisarla. (respuesta simulada)' });
      cur.typingUntil = 0;
      saveMock(token, cur);
    }, 1600);
    return { message: msg };
  },
  async cartGet(token) {
    const s = loadMock(token);
    if (!s) throw new WebchatError('Sesión vencida', 401);
    return mockCart(s);
  },
  async cartAdd(token, variant_gid, qty = 1, hint) {
    await new Promise((r) => setTimeout(r, 450));
    const s = loadMock(token);
    if (!s) throw new WebchatError('Sesión vencida', 401);
    if (/fail/.test(variant_gid)) throw new WebchatError('Ese producto ya no está disponible.', 409);
    const cart = (s.cart ??= []);
    const it = cart.find((i) => i.variant_gid === variant_gid);
    if (it) it.qty = Math.min(10, it.qty + qty);
    else cart.push({ variant_gid, title: hint?.title ?? 'Producto', variant_title: hint?.variant_title ?? null, image_url: hint?.image_url ?? null, qty, price_usd: hint?.price_usd ?? null, available: true });
    saveMock(token, s);
    return mockCart(s);
  },
  async cartSetQty(token, variant_gid, qty) {
    await new Promise((r) => setTimeout(r, 300));
    const s = loadMock(token);
    if (!s) throw new WebchatError('Sesión vencida', 401);
    s.cart = (s.cart ?? []).map((i) => (i.variant_gid === variant_gid ? { ...i, qty } : i)).filter((i) => i.qty > 0);
    saveMock(token, s);
    return mockCart(s);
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

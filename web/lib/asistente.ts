// Cliente de la función `asistente` (0465): asistente de análisis para administradores sobre Managed Agents.
// La respuesta llega por SSE mientras el agente trabaja; `functions.invoke` espera el cuerpo entero, así que se usa
// `fetch` con el token de la sesión. El protocolo está en supabase/functions/asistente/index.ts.
import { supabase } from './supabase/client';
import { functionsUrl, SUPABASE_ANON_KEY } from './env';

export interface ArchivoAsistente {
  id: string;
  nombre: string;
  tipo: string;
  tamano: number;
}

export interface SesionAsistente {
  session_id: string;
  titulo: string;
  created_at: string;
  ultimo_uso: string;
}

export type EventoAsistente =
  | { t: 'sesion'; id: string; nueva: boolean }
  | { t: 'delta'; id: string; texto: string }
  | { t: 'mensaje'; id: string; texto: string }
  | { t: 'herramienta'; nombre: string }
  | ({ t: 'archivo' } & ArchivoAsistente)
  | { t: 'sigue' }
  | { t: 'fin'; motivo: string }
  | { t: 'error'; mensaje: string };

async function token(): Promise<string> {
  const { data } = await supabase().auth.getSession();
  if (!data.session?.access_token) throw new Error('Tu sesión venció. Vuelve a iniciar sesión.');
  return data.session.access_token;
}

async function llamar(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
  const res = await fetch(functionsUrl('asistente'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${await token()}`, apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
    cache: 'no-store',
  });
  if (!res.ok) {
    let msg = `El asistente respondió ${res.status}.`;
    try {
      msg = ((await res.json()) as { error?: string }).error ?? msg;
    } catch {
      /* cuerpo no JSON */
    }
    throw new Error(msg);
  }
  return res;
}

/** Manda un turno (o, con `seguir`, se reconecta a uno largo) y entrega cada evento a medida que llega. */
export async function enviarTurno(args: {
  texto: string;
  sesion: string | null;
  seguir?: boolean;
  onEvento: (e: EventoAsistente) => void;
  signal?: AbortSignal;
}): Promise<void> {
  const res = await llamar(
    args.seguir ? { accion: 'seguir', sesion: args.sesion } : { accion: 'turno', texto: args.texto, sesion: args.sesion },
    args.signal,
  );
  if (!res.body) throw new Error('El asistente no respondió.');
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const linea = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (!linea.startsWith('data: ')) continue;
      try {
        args.onEvento(JSON.parse(linea.slice(6)) as EventoAsistente);
      } catch {
        /* una línea corrupta no tumba la conversación */
      }
    }
  }
}

export async function interrumpir(sesion: string): Promise<void> {
  await llamar({ accion: 'interrumpir', sesion }).catch(() => undefined);
}

export async function historial(sesion: string): Promise<{ turnos: { rol: 'usuario' | 'asistente'; texto: string }[]; archivos: ArchivoAsistente[] }> {
  return (await llamar({ accion: 'historial', sesion })).json();
}

export async function sesiones(): Promise<SesionAsistente[]> {
  const r = (await (await llamar({ accion: 'sesiones' })).json()) as { sesiones?: SesionAsistente[] };
  return r.sesiones ?? [];
}

export async function archivo(sesion: string, id: string): Promise<Blob> {
  return (await llamar({ accion: 'archivo', sesion, id })).blob();
}

/** Qué está haciendo el agente mientras usa una herramienta. */
export const ETIQUETA_HERRAMIENTA: Record<string, string> = {
  consultar_base: 'Consultando la base',
  ver_tablas: 'Revisando las tablas',
  leer_conversacion: 'Leyendo la conversación',
  odoo_pedido: 'Consultando Odoo',
  odoo_buscar: 'Buscando en Odoo',
  odoo_leer: 'Consultando Odoo',
  cashea_orden: 'Consultando Cashea',
  bash: 'Preparando el informe',
  write: 'Preparando un archivo',
  read: 'Leyendo',
  edit: 'Preparando un archivo',
};

export const tamanoLegible = (bytes: number) =>
  bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

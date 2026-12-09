// Asistente de análisis para administradores (0465; Gabriel, 7-dic). Managed Agent de Anthropic con Opus 5.5.
//
// El agente (prompt, modelo, herramientas) y el entorno viven en Anthropic y se administran con
// `scripts/asistente-setup.ts`; los ids están en `agente.json`. Esta función es el plano de datos: abre o continúa
// la sesión del admin, le pasa su mensaje, retransmite la respuesta por SSE y ejecuta las herramientas propias
// (tools.ts), todas de solo lectura. La sesión no lleva bóveda: las claves de Odoo y Cashea no salen de aquí.
//
// Quién: solo administradores (asistente_puede()). Cada admin ve solo sus conversaciones (asistente_sesiones).
//
// Protocolo con el navegador (igual que el asistente de BoostyDesk):
// POST {accion:"turno", texto, sesion?} → text/event-stream con líneas `data: {...}`:
//   {t:"sesion",id,nueva} · {t:"delta",id,texto} · {t:"mensaje",id,texto} (definitivo) · {t:"herramienta",nombre} ·
//   {t:"archivo",id,nombre,tipo,tamano} · {t:"fin",motivo} · {t:"error",mensaje} ·
//   {t:"sigue"}: turno largo; el agente sigue en Anthropic y el navegador vuelve con «seguir».
// POST {accion:"seguir", sesion} → el mismo stream para un turno en curso.
// POST {accion:"interrumpir", sesion} · {accion:"historial", sesion} → {turnos, archivos} ·
// POST {accion:"sesiones"} → las conversaciones propias · {accion:"archivo", sesion, id} → el archivo.
import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.4";
import ids from "./agente.json" with { type: "json" };
import { corsHeaders, json, preflight } from "../_shared/http.ts";
import { serviceClient, userClient } from "../_shared/supa.ts";
import { ejecutar } from "./tools.ts";
import { cierraTurno, describirErrorSesion, type EstadoTurno, estadoDelTurno, motivoSinRespuesta, textoDe, TIPOS_TURNO } from "./turno.ts";

/** Supabase corta la petición a los 150 s: pasado esto se avisa «sigue» y el navegador vuelve. El trabajo no se corta. */
const TRAMO_MS = Number(Deno.env.get("ASISTENTE_TRAMO_MS")) || 115_000; // la variable solo para probar los reenganches
/** Tope por conversación, a precio de lista (centavos de USD). Al llegar, la sesión se pausa: se empieza otra. */
const TOPE_SESION_CENTAVOS = "500";

type Evento = Record<string, unknown>;

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Usa POST." }, 405);
  const db = userClient(req);
  if (!db) return json(req, { error: "Inicia sesión." }, 401);
  const { data: auth } = await db.auth.getUser();
  const user = auth?.user;
  if (!user) return json(req, { error: "Sesión inválida o vencida." }, 401);
  const { data: puede, error: errPuede } = await db.rpc("asistente_puede");
  if (errPuede) return json(req, { error: errPuede.message }, 500);
  if (puede !== true) return json(req, { error: "El asistente es solo para administradores." }, 403);
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return json(req, { error: "Falta la clave de Anthropic." }, 503);

  const servicio = serviceClient();
  const anthropic = new Anthropic({ apiKey });
  const body = await req.json().catch(() => ({}));

  if (body?.accion === "sesiones") {
    const { data } = await servicio.from("asistente_sesiones").select("session_id,titulo,created_at,ultimo_uso")
      .eq("user_id", user.id).order("ultimo_uso", { ascending: false }).limit(30);
    return json(req, { sesiones: data ?? [] });
  }

  if (body?.accion === "interrumpir") {
    const s = await sesionPropia(servicio, body.sesion, user.id);
    if (!s) return json(req, { error: "Sesión no encontrada." }, 404);
    await anthropic.beta.sessions.events.send(s.session_id, { events: [{ type: "user.interrupt" }] } as any);
    return json(req, { ok: true });
  }

  if (body?.accion === "historial") {
    const s = await sesionPropia(servicio, body.sesion, user.id);
    if (!s) return json(req, { error: "Sesión no encontrada." }, 404);
    try {
      const turnos: { rol: "usuario" | "asistente"; texto: string }[] = [];
      for await (const ev of anthropic.beta.sessions.events.list(s.session_id) as AsyncIterable<any>) {
        if (ev.type !== "user.message" && ev.type !== "agent.message") continue;
        const nImg = ev.type === "user.message" ? (ev.content ?? []).filter((b: any) => b.type === "image").length : 0;
        const texto = (nImg ? `[${nImg === 1 ? "1 imagen adjunta" : `${nImg} imágenes adjuntas`}]\n` : "") + textoDe(ev);
        if (!texto.trim()) continue;
        const rol = ev.type === "user.message" ? "usuario" : "asistente";
        const ultimo = turnos[turnos.length - 1];
        if (rol === "asistente" && ultimo?.rol === "asistente") ultimo.texto += `\n\n${texto}`;
        else turnos.push({ rol, texto });
      }
      return json(req, { turnos, archivos: await archivosDeSesion(anthropic, s.session_id) });
    } catch (e) {
      return json(req, { error: describirFallo(e) }, 502);
    }
  }

  if (body?.accion === "archivo") {
    const s = await sesionPropia(servicio, body.sesion, user.id);
    if (!s || typeof body.id !== "string") return json(req, { error: "Archivo no encontrado." }, 404);
    const archivo = (await archivosDeSesion(anthropic, s.session_id)).find((a) => a.id === body.id);
    if (!archivo) return json(req, { error: "Archivo no encontrado." }, 404);
    const r = await (anthropic as any).beta.files.download(archivo.id);
    return new Response(r.body, {
      headers: {
        ...corsHeaders(req),
        "Content-Type": archivo.tipo || "application/octet-stream",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(archivo.nombre)}`,
        "Cache-Control": "private, max-age=3600",
        "Access-Control-Expose-Headers": "Content-Disposition",
      },
    });
  }

  if (body?.accion === "seguir") {
    const s = await sesionPropia(servicio, body.sesion, user.id);
    if (!s) return json(req, { error: "Sesión no encontrada." }, 404);
    return transmitir(req, anthropic, servicio, db, s.session_id, null);
  }

  if (body?.accion !== "turno") return json(req, { error: "Acción desconocida." }, 400);
  // Imágenes pegadas, adjuntas o arrastradas en el widget (Gabriel, 7-dic): el navegador ya las reduce a ≤1568 px
  const imagenes = Array.isArray(body.imagenes) ? body.imagenes.slice(0, IMG_MAX) : [];
  for (const im of imagenes) {
    if (!IMG_TIPOS.has(im?.media_type) || typeof im?.data !== "string" || !im.data || im.data.length > IMG_MAX_B64) {
      return json(req, { error: "Imagen no válida: PNG, JPG, GIF o WebP de menos de 5 MB." }, 400);
    }
  }
  const texto = (typeof body.texto === "string" ? body.texto.trim().slice(0, 8000) : "") ||
    (imagenes.length ? (imagenes.length === 1 ? "Revisa esta imagen." : "Revisa estas imágenes.") : "");
  if (!texto) return json(req, { error: "Falta el texto." }, 400);

  const [{ data: perfil }, { data: membresias }] = await Promise.all([
    db.from("profiles").select("full_name,email,is_platform_admin").eq("id", user.id).maybeSingle(),
    db.from("memberships").select("country,role,brands,active").eq("user_id", user.id).eq("active", true),
  ]);
  const nombre = perfil?.full_name || user.email || "administrador";

  let sesion = body.sesion ? await sesionPropia(servicio, body.sesion, user.id) : null;
  if (body.sesion && !sesion) return json(req, { error: "Sesión no encontrada." }, 404);
  const nueva = !sesion;
  if (!sesion) {
    try {
      const s = await anthropic.beta.sessions.create({
        agent: ids.agent_id,
        environment_id: ids.environment_id,
        title: `${nombre} · ${texto.slice(0, 60)}`,
        metadata: { user_id: user.id, app: "kenex" },
        budget: { type: "limit", max_list_cost: { amount: TOPE_SESION_CENTAVOS, currency: "USD" } },
      } as any);
      const { error } = await servicio.from("asistente_sesiones").insert({ session_id: s.id, user_id: user.id, titulo: texto.slice(0, 120) });
      if (error) return json(req, { error: `No se pudo guardar la sesión: ${error.message}` }, 500);
      sesion = { session_id: s.id, ultimo_contexto: null, ultimo_uso: null };
    } catch (e) {
      console.error("asistente: crear sesión:", e);
      return json(req, { error: describirFallo(e) }, 502);
    }
  }

  const alcance = perfil?.is_platform_admin
    ? "admin de plataforma (todos los países)"
    : (membresias ?? []).filter((m: any) => m.role === "admin").map((m: any) => `admin de ${m.country ?? "todos los países"}${m.brands?.length ? ` (${m.brands.join(", ")})` : ""}`).join("; ") || "admin";
  const contexto = `Contexto: ahora es ${ahoraCaracas()} (hora de Venezuela). Hablas con ${nombre}` +
    `${perfil?.email ? ` (${perfil.email})` : ""}, ${alcance}. Sus consultas a la base ven lo que su rol permite.`;
  const eventos: any[] = [{
    type: "user.message",
    content: [
      ...imagenes.map((im: { media_type: string; data: string }) => ({ type: "image", source: { type: "base64", media_type: im.media_type, data: im.data } })),
      { type: "text", text: texto },
    ],
  }];
  // La hora va de nuevo si pasó más de media hora desde el último turno (para que «hoy» y «hace X» sigan bien)
  const viejo = !sesion.ultimo_uso || Date.now() - Date.parse(sesion.ultimo_uso) > 30 * 60_000;
  if (nueva || viejo || sinHora(contexto) !== sinHora(sesion.ultimo_contexto)) {
    eventos.push({ type: "system.message", content: [{ type: "text", text: contexto }] });
  }
  return transmitir(req, anthropic, servicio, db, sesion.session_id, { eventos, nueva, contexto });
});

const sinHora = (c: string | null | undefined) => (c ?? "").replace(/ahora es .+? \(hora de Venezuela\)/, "");

function transmitir(
  req: Request,
  anthropic: Anthropic,
  servicio: SupabaseClient,
  db: SupabaseClient,
  sessionId: string,
  turno: { eventos: any[]; nueva: boolean; contexto: string } | null,
): Response {
  const enc = new TextEncoder();
  let controlador: ReadableStreamDefaultController<Uint8Array> | null = null;
  let clienteSeFue = false;
  const emitir = (e: Evento) => {
    if (clienteSeFue || !controlador) return;
    try {
      controlador.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`));
    } catch {
      clienteSeFue = true;
    }
  };
  const cerrar = () => {
    if (clienteSeFue || !controlador) return;
    try { controlador.close(); } catch { /* ya cerrado */ }
  };
  const sesiones = (anthropic as any).beta.sessions;

  const procesar = async () => {
    const inicio = Date.now();
    let usoHerramientas = !turno;
    const pendientes: Promise<void>[] = [];
    const atendidas = new Set<string>();
    const mostrados = new Set<string>(); // agent.message ya entregados en esta petición
    let ultimoError: string | null = null;
    const atender = (ev: { id: string; name: string; input: unknown }) => {
      if (atendidas.has(ev.id)) return;
      atendidas.add(ev.id);
      usoHerramientas = true;
      emitir({ t: "herramienta", nombre: ev.name });
      const p = ejecutar(ev.name, ev.input, db)
        .then((r) => sesiones.events.send(sessionId, {
          events: [{ type: "user.custom_tool_result", custom_tool_use_id: ev.id, content: [{ type: "text", text: r.texto }], is_error: r.error }],
        }))
        .then(() => {}, (e: unknown) => {
          // 400/409: ya la respondió otra petición (un «seguir» que la retomó). Interrumpir ahí cortaría el turno.
          if (e instanceof Anthropic.APIError && (e.status === 400 || e.status === 409)) {
            console.warn("asistente: resultado ya entregado o fuera de tiempo:", ev.id, e.message.slice(0, 200));
            return;
          }
          console.error("asistente: resultado de herramienta:", e);
          return sesiones.events.send(sessionId, { events: [{ type: "user.interrupt" }] }).then(() => {}, () => {});
        });
      pendientes.push(p);
      // Si el tramo cierra antes de que termine, el resultado se entrega igual.
      (globalThis as unknown as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime?.waitUntil(p);
    };
    const mostrar = (id: string, texto: string) => {
      if (!texto.trim()) return;
      mostrados.add(id);
      emitir({ t: "mensaje", id, texto });
    };
    let previos = new Set<string>();
    let desde: string | null = null;
    let stream: any = null;

    /** Los eventos del turno en curso (desde el último mensaje del usuario), sin recorrer toda la sesión. */
    const eventosDelTurno = async (): Promise<any[]> => {
      if (!desde) {
        for await (const ev of sesiones.events.list(sessionId, { types: ["user.message"], order: "desc", limit: 1 }) as AsyncIterable<any>) {
          desde = ev.processed_at ?? ev.created_at ?? null;
          break;
        }
      }
      const evs: any[] = [];
      const filtro: Record<string, unknown> = { types: TIPOS_TURNO, limit: 500 };
      if (desde) filtro["created_at[gte]"] = desde;
      for await (const ev of sesiones.events.list(sessionId, filtro) as AsyncIterable<any>) evs.push(ev);
      return evs;
    };

    /** Lee la lista y retoma: muestra lo dicho, responde las herramientas pendientes. La lista puede venir atrasada. */
    const ponerseAlDia = async (): Promise<EstadoTurno> => {
      let estado = estadoDelTurno(await eventosDelTurno());
      for (let intento = 0; intento < 4; intento++) {
        const sesion = await sesiones.retrieve(sessionId);
        if (sesion.status === "terminated") return { ...estado, reposo: "terminated" };
        // Al día si: la sesión trabaja, o la lista ya muestra un reposo que cierra, o hay herramientas por responder
        // y no falta ninguna de las que el reposo espera.
        const alDia = sesion.status !== "idle" || cierraTurno(estado.reposo) ||
          (estado.reposo === "requires_action" && estado.faltan.length === 0);
        if (alDia) break;
        await new Promise((r) => setTimeout(r, 800));
        estado = estadoDelTurno(await eventosDelTurno());
      }
      for (const m of estado.mensajes) if (!mostrados.has(m.id)) mostrar(m.id, m.texto);
      for (const h of estado.herramientas) atender(h);
      if (estado.error) ultimoError = estado.error;
      return estado;
    };

    const terminar = async (motivo: string) => {
      await Promise.allSettled(pendientes);
      // Si el stream se saltó el mensaje final (o el turno cerró sin texto), se recupera de la lista.
      if (!mostrados.size) {
        const estado = await ponerseAlDia().catch(() => null);
        if (!mostrados.size) emitir({ t: "error", mensaje: motivoSinRespuesta(cierraTurno(estado?.reposo ?? null) ? estado!.reposo : motivo, estado?.error ?? ultimoError) });
      }
      if (usoHerramientas) {
        for (let intento = 0; intento < 3; intento++) {
          const nuevos = (await archivosDeSesion(anthropic, sessionId).catch(() => []))
            .filter((a) => !previos.has(a.id) && (!desde || a.creado >= desde));
          if (nuevos.length) {
            for (const a of nuevos) emitir({ t: "archivo", ...a });
            break;
          }
          if (intento < 2) await new Promise((r) => setTimeout(r, 1500));
        }
      }
      emitir({ t: "fin", motivo });
    };

    try {
      emitir({ t: "sesion", id: sessionId, nueva: turno?.nueva ?? false });
      if (turno && !turno.nueva) previos = new Set((await archivosDeSesion(anthropic, sessionId).catch(() => [])).map((a) => a.id));
      // Primero el stream, después el mensaje: el stream no repite lo que pasó antes de abrirse.
      stream = await sesiones.events.stream(sessionId, { event_deltas: ["agent.message"] });
      const it = (stream as AsyncIterable<any>)[Symbol.asyncIterator]();

      if (turno) {
        // Un mensaje nuevo sobre un turno en curso se mezcla con ese turno: se interrumpe y se espera el reposo.
        const esperarReposo = async () => {
          await sesiones.events.send(sessionId, { events: [{ type: "user.interrupt" }] });
          const hasta = Date.now() + 15_000;
          while (Date.now() < hasta) {
            const r = await it.next();
            if (r.done) break;
            const ev = r.value;
            if (ev.type === "session.status_idle" && ev.stop_reason?.type !== "requires_action") return;
            if (ev.type === "session.status_terminated") throw new Error("La sesión terminó. Empieza una conversación nueva.");
          }
        };
        const estado = await sesiones.retrieve(sessionId);
        if (estado.status === "running" || estado.status === "rescheduling") await esperarReposo();
        try {
          await sesiones.events.send(sessionId, { events: turno.eventos });
        } catch (e) {
          if (e instanceof Anthropic.BadRequestError && /budget/i.test(e.message)) {
            emitir({ t: "error", mensaje: "Esta conversación llegó a su tope de US$5. Empieza una conversación nueva." });
            return;
          }
          if (!(e instanceof Anthropic.BadRequestError)) throw e;
          await esperarReposo();
          await sesiones.events.send(sessionId, { events: turno.eventos });
        }
        await servicio.from("asistente_sesiones")
          .update({ ultimo_contexto: turno.contexto, ultimo_uso: new Date().toISOString() })
          .eq("session_id", sessionId);
      } else {
        // «seguir»: ponerse al día con lo que el agente dijo y las herramientas sin responder desde el último mensaje
        const estado = await ponerseAlDia();
        if (estado.reposo === "terminated") return void emitir({ t: "fin", motivo: "terminada" });
        if (cierraTurno(estado.reposo) && pendientes.length === 0) {
          if (estado.reposo === "budget_reached") {
            emitir({ t: "error", mensaje: motivoSinRespuesta("budget_reached", null) });
            mostrados.add("tope");
          }
          return void (await terminar(estado.reposo!));
        }
      }

      let esNuestro = !turno;
      const TIEMPO = Symbol("tiempo");
      for (;;) {
        const restante = TRAMO_MS - (Date.now() - inicio);
        if (restante <= 0) {
          // Hasta 20 s para entregar lo pendiente: el aviso «sigue» tiene que salir antes del corte de los 150 s.
          await Promise.race([Promise.allSettled(pendientes), new Promise((r) => setTimeout(r, 20_000))]);
          emitir({ t: "sigue" });
          return;
        }
        let espera: ReturnType<typeof setTimeout> | undefined;
        const r: any = await Promise.race([it.next(), new Promise((res) => { espera = setTimeout(() => res(TIEMPO), restante); })]);
        clearTimeout(espera);
        if (r === TIEMPO) continue;
        if (r.done) {
          // El stream de Anthropic se cerró antes del reposo: el agente puede seguir trabajando; el navegador vuelve.
          await Promise.race([Promise.allSettled(pendientes), new Promise((r) => setTimeout(r, 20_000))]);
          emitir({ t: "sigue" });
          return;
        }
        const ev = r.value;
        if (!esNuestro) {
          if (ev.type === "user.message" && ev.processed_at) {
            esNuestro = true;
            desde = ev.processed_at;
          }
          continue;
        }
        if (ev.type === "event_delta") {
          const t = ev.delta?.content?.text;
          if (t) emitir({ t: "delta", id: ev.event_id, texto: t });
        } else if (ev.type === "agent.message") {
          mostrar(ev.id, textoDe(ev));
        } else if (ev.type === "agent.custom_tool_use") {
          atender(ev);
        } else if (ev.type === "agent.tool_use") {
          usoHerramientas = true;
          emitir({ t: "herramienta", nombre: ev.name });
        } else if (ev.type === "session.error") {
          ultimoError = describirErrorSesion(ev);
          console.warn("asistente session.error:", JSON.stringify(ev).slice(0, 500));
        } else if (ev.type === "session.status_terminated") {
          return void emitir({ t: "fin", motivo: "terminada" });
        } else if (ev.type === "session.status_idle") {
          if (ev.stop_reason?.type === "requires_action") {
            // Si el stream se saltó alguna herramienta pedida (se abrió tarde), se busca en la lista.
            const ids: string[] = ev.stop_reason?.event_ids ?? [];
            if (ids.some((id) => !atendidas.has(id))) await ponerseAlDia();
            continue;
          }
          if (ev.stop_reason?.type === "budget_reached") {
            emitir({ t: "error", mensaje: motivoSinRespuesta("budget_reached", null) });
            mostrados.add("tope");
          }
          return void (await terminar(ev.stop_reason?.type ?? "end_turn"));
        }
      }
    } catch (e) {
      console.error("asistente:", e);
      emitir({ t: "error", mensaje: describirFallo(e) });
    } finally {
      try { stream?.controller?.abort(); } catch { /* ya cerrado */ }
      cerrar();
    }
  };

  const salida = new ReadableStream<Uint8Array>({
    start(c) {
      controlador = c;
      const trabajo = procesar();
      (globalThis as unknown as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime?.waitUntil(trabajo);
    },
    cancel() {
      clienteSeFue = true;
    },
  });
  return new Response(salida, { headers: { ...corsHeaders(req), "Content-Type": "text/event-stream", "Cache-Control": "no-store" } });
}

const IMG_MAX = 4;
const IMG_TIPOS = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const IMG_MAX_B64 = 6_800_000; // ≈5 MB decoded

/** La sesión solo se continúa si es de quien la pide. */
async function sesionPropia(servicio: SupabaseClient, id: unknown, userId: string) {
  if (typeof id !== "string" || !id.startsWith("sesn_")) return null;
  const { data } = await servicio.from("asistente_sesiones").select("session_id,ultimo_contexto,ultimo_uso")
    .eq("session_id", id).eq("user_id", userId).maybeSingle();
  return data as { session_id: string; ultimo_contexto: string | null; ultimo_uso: string | null } | null;
}

/** Lo que el agente dejó en /mnt/session/outputs de esa sesión. */
async function archivosDeSesion(anthropic: Anthropic, sessionId: string) {
  const out: { id: string; nombre: string; tipo: string; tamano: number; creado: string }[] = [];
  for await (const f of (anthropic as any).beta.files.list({ scope_id: sessionId, betas: ["managed-agents-2026-04-01"] }) as AsyncIterable<any>) {
    out.push({ id: f.id, nombre: f.filename, tipo: f.mime_type, tamano: f.size_bytes ?? 0, creado: f.created_at });
  }
  return out.sort((a, b) => a.creado.localeCompare(b.creado));
}

function ahoraCaracas() {
  return new Intl.DateTimeFormat("es-VE", {
    timeZone: "America/Caracas", weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: true,
  }).format(new Date());
}

function describirFallo(error: unknown): string {
  if (error instanceof Anthropic.AuthenticationError) return "La clave de Anthropic fue rechazada.";
  if (error instanceof Anthropic.RateLimitError) return "Demasiadas solicitudes a Anthropic. Prueba en un momento.";
  if (error instanceof Anthropic.APIConnectionError) return "No se pudo conectar con Anthropic.";
  if (error instanceof Anthropic.APIError) return `Anthropic rechazó la solicitud (HTTP ${error.status ?? "?"}): ${error.message}`;
  return error instanceof Error ? error.message : "Error inesperado.";
}

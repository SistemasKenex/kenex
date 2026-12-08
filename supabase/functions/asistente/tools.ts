// Herramientas propias del asistente (0465). Todas de SOLO LECTURA; las ejecuta la función `asistente`, así que las
// claves de Odoo y Cashea nunca salen de nuestro servidor.
//  - consultar_base / ver_tablas / leer_conversacion: con la sesión del admin (la RLS de su país aplica).
//  - odoo_pedido / odoo_buscar / odoo_leer: Odoo en vivo por el cliente de solo lectura (lista blanca de métodos y modelos).
//  - cashea_orden: la copia (cashea_orders) y, si se pide, la API de Cashea en vivo (solo GET).
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.4";
import {
  ODOO_ALLOWED_MODELS,
  ODOO_MAX_LIMIT,
  OdooCommerce,
  OdooReadOnlyClient,
  type OrderRecord,
} from "../_shared/odoo.ts";
import { DispatchLabels } from "../_shared/dispatch_label.ts";
import {
  CASHEA_DELIVERY_ES,
  CASHEA_STATUS_ES,
  type CasheaOrderRow,
  cancellationOf,
  casheaCancelledByEs,
  casheaChannelEs,
  casheaConfigured,
  fetchCasheaPage,
} from "../_shared/cashea.ts";
import { serviceClient } from "../_shared/supa.ts";

export const MAX_SALIDA = 90_000;

export interface Resultado {
  texto: string;
  error: boolean;
}

const ok = (v: unknown): Resultado => {
  const t = typeof v === "string" ? v : JSON.stringify(v);
  return t.length > MAX_SALIDA
    ? { texto: t.slice(0, MAX_SALIDA) + "…(cortado: filtra, agrega o pide menos columnas)", error: false }
    : { texto: t, error: false };
};
const fallo = (m: string): Resultado => ({ texto: m, error: true });

/** Hora de Caracas legible (UTC-4, sin horario de verano). */
export function caracas(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("es-VE", {
    timeZone: "America/Caracas", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true,
  }).format(d);
}

// Campos de Odoo que el asistente no pide: documento de identidad, direcciones completas y cualquier credencial.
const ODOO_CAMPO_VEDADO = /(^|_)(vat|identification|ident|cedula|street|street2|zip|password|token|api_key|signature|image|avatar)(_|$)/i;

let odooCliente: OdooReadOnlyClient | null = null;
let odooComercio: OdooCommerce | null = null;
function odoo(): { cliente: OdooReadOnlyClient; comercio: OdooCommerce } {
  if (!odooCliente) {
    const need = (k: string) => {
      const v = Deno.env.get(k);
      if (!v) throw new Error(`Odoo no está configurado (${k})`);
      return v;
    };
    odooCliente = new OdooReadOnlyClient({ url: need("ODOO_URL"), db: need("ODOO_DB"), user: need("ODOO_USER"), apiKey: need("ODOO_API_KEY"), timeoutMs: 15_000 });
    odooComercio = new OdooCommerce(odooCliente);
  }
  return { cliente: odooCliente, comercio: odooComercio! };
}

export async function ejecutar(nombre: string, input: any, db: SupabaseClient): Promise<Resultado> {
  try {
    switch (nombre) {
      case "consultar_base": return await consultarBase(db, input);
      case "ver_tablas": return await verTablas(db, input);
      case "leer_conversacion": return await leerConversacion(db, input);
      case "odoo_pedido": return await odooPedido(input);
      case "odoo_buscar": return await odooBuscar(input);
      case "odoo_leer": return await odooLeer(input);
      case "cashea_orden": return await casheaOrden(input);
      default: return fallo(`La herramienta ${nombre} no existe.`);
    }
  } catch (e) {
    return fallo(e instanceof Error ? e.message : String(e));
  }
}

async function consultarBase(db: SupabaseClient, input: any): Promise<Resultado> {
  const sql = String(input?.sql ?? "");
  const limite = Number.isFinite(Number(input?.limite)) ? Number(input.limite) : 500;
  const { data, error } = await db.rpc("asistente_consultar", { p_sql: sql, p_limite: limite });
  if (error) {
    const m = error.message ?? "";
    return fallo(/statement timeout|canceling statement/i.test(m)
      ? "La consulta pasó de 8 segundos: filtra por fecha (created_at, last_message_at), agrega en SQL o usa los índices."
      : m);
  }
  return ok(data);
}

async function verTablas(db: SupabaseClient, input: any): Promise<Resultado> {
  const tablas = Array.isArray(input?.tablas) && input.tablas.length ? input.tablas.map((t: unknown) => String(t)).slice(0, 30) : null;
  const { data, error } = await db.rpc("asistente_esquema", { p_tablas: tablas });
  if (error) return fallo(error.message);
  return ok(data);
}

/** Una conversación completa por su número (#1234): datos, mensajes (con notas internas), traspasos, asignaciones. */
async function leerConversacion(db: SupabaseClient, input: any): Promise<Resultado> {
  const numero = Number(String(input?.numero ?? "").replace(/\D/g, ""));
  if (!numero) return fallo("Falta el número de la conversación (por ejemplo 1259).");
  const { data: c, error } = await db.from("conversations")
    .select("id,number,country,brand,channel_kind,status,handled_by,ai_paused,awaiting_advisor,assignee_user_id,queue_id,vertical,intent,stage_id,outcome,sentiment,summary,order_refs,labels,identity_level,created_at,last_message_at,last_inbound_at,first_reply_at,human_replied_at,assigned_at,resolved_at,cost_ai_usd,contact_id")
    .eq("number", numero).maybeSingle();
  if (error) return fallo(error.message);
  if (!c) return fallo(`La conversación #${numero} no existe o no es de tu país.`);
  const maxMensajes = Math.min(Math.max(Number(input?.max_mensajes ?? 300), 20), 800);
  const [contacto, cola, etapa, mensajes, traspasos, asignaciones, vigilante, encuestas, pedidos] = await Promise.all([
    c.contact_id ? db.from("contacts").select("name,phone_e164,email").eq("id", c.contact_id).maybeSingle() : Promise.resolve({ data: null }),
    c.queue_id ? db.from("queues").select("name").eq("id", c.queue_id).maybeSingle() : Promise.resolve({ data: null }),
    c.stage_id ? db.from("pipeline_stages").select("key,name").eq("id", c.stage_id).maybeSingle() : Promise.resolve({ data: null }),
    db.from("messages").select("created_at,author_type,author_id,is_private,kind,body,delivery_status")
      .eq("conversation_id", c.id).order("created_at", { ascending: false }).limit(maxMensajes),
    db.from("handoffs").select("created_at,reason,summary,taken_by,taken_at").eq("conversation_id", c.id).order("created_at"),
    db.from("assignment_events").select("created_at,reason,result,user_id,actor_id,eligible_count,detail").eq("conversation_id", c.id).order("created_at"),
    db.from("watchdog_events").select("created_at,kind,action,detail,resolved_at,resolution").eq("conversation_id", c.id).order("created_at"),
    db.from("csat_surveys").select("status,skip_reason,due_at,sent_at,answered_at,score,comment").eq("conversation_id", c.id),
    db.from("conversation_orders").select("ref,source,linked_at,linked_by").eq("conversation_id", c.id),
  ]);
  const msgs = [...((mensajes as any).data ?? [])].reverse();
  const ids = new Set<string>();
  if (c.assignee_user_id) ids.add(c.assignee_user_id);
  for (const m of msgs) if (m.author_type === "user" && m.author_id) ids.add(m.author_id);
  for (const h of (traspasos as any).data ?? []) if (h.taken_by) ids.add(h.taken_by);
  for (const a of (asignaciones as any).data ?? []) {
    if (a.user_id) ids.add(a.user_id);
    if (a.actor_id) ids.add(a.actor_id);
  }
  const { data: gente } = ids.size ? await db.from("profiles").select("id,full_name").in("id", [...ids]) : { data: [] };
  const nombre = new Map((gente ?? []).map((p: any) => [p.id, p.full_name]));
  const n = (id: string | null | undefined) => (id ? nombre.get(id) ?? id.slice(0, 8) : null);
  return ok({
    numero: c.number,
    pais: c.country,
    marca: c.brand,
    canal: c.channel_kind,
    estado: c.status,
    atiende: c.handled_by,
    ia_pausada: c.ai_paused,
    espera_asesor: c.awaiting_advisor,
    asesor: n(c.assignee_user_id),
    asignada: caracas(c.assigned_at),
    cola: (cola as any).data?.name ?? null,
    etapa: (etapa as any).data?.name ?? null,
    vertical: c.vertical,
    intencion: c.intent,
    resultado: c.outcome,
    sentimiento: c.sentiment,
    resumen: c.summary,
    pedidos: c.order_refs,
    pedidos_asignados: ((pedidos as any).data ?? []).map((p: any) => ({ ref: p.ref, origen: p.source, cuando: caracas(p.linked_at), por: n(p.linked_by) })),
    etiquetas: c.labels,
    nivel_identidad: c.identity_level,
    contacto: (contacto as any).data ?? null,
    creada: caracas(c.created_at),
    ultimo_mensaje: caracas(c.last_message_at),
    ultimo_del_cliente: caracas(c.last_inbound_at),
    primera_respuesta: caracas(c.first_reply_at),
    primera_respuesta_humana: caracas(c.human_replied_at),
    resuelta: caracas(c.resolved_at),
    costo_ia_usd: c.cost_ai_usd,
    traspasos: ((traspasos as any).data ?? []).map((h: any) => ({ cuando: caracas(h.created_at), motivo: h.reason, resumen: h.summary, tomado_por: n(h.taken_by), tomado: caracas(h.taken_at) })),
    asignaciones: ((asignaciones as any).data ?? []).map((a: any) => ({ cuando: caracas(a.created_at), motivo: a.reason, resultado: a.result, a: n(a.user_id), por: n(a.actor_id), elegibles: a.eligible_count, detalle: a.detail })),
    vigilante: ((vigilante as any).data ?? []).map((w: any) => ({ cuando: caracas(w.created_at), tipo: w.kind, accion: w.action, detalle: w.detail, resuelto: caracas(w.resolved_at), resolucion: w.resolution })),
    encuesta: (encuestas as any).data ?? [],
    mensajes_mostrados: msgs.length,
    mensajes: msgs.map((m: any) => ({
      cuando: caracas(m.created_at),
      de: m.author_type === "contact" ? "cliente" : m.author_type === "ai" ? "Nova" : m.author_type === "user" ? n(m.author_id) ?? "asesor" : "sistema",
      ...(m.is_private ? { privado: true } : {}),
      ...(m.kind !== "text" ? { tipo: m.kind } : {}),
      texto: typeof m.body === "string" ? m.body.slice(0, 2000) : null,
    })),
  });
}

function pedidoVista(o: OrderRecord) {
  return {
    ref: o.ref,
    documento_odoo: o.odooName ?? null,
    tipo: o.kind,
    estado: o.stateEs,
    fecha: o.date,
    cliente: o.partnerName ?? null,
    total: o.amountTotal,
    moneda: o.currency,
    facturacion: o.invoiceStatusEs,
    orden_cashea: o.casheaRef ?? null,
  };
}

async function odooPedido(input: any): Promise<Resultado> {
  const ref = String(input?.ref ?? "").trim();
  if (!ref) return fallo("Falta la referencia (SCU…, SCA…, S…, orden de Cashea de 9 dígitos o código CS-…).");
  const { comercio } = odoo();
  const o = await comercio.findOrderByRef(ref);
  if (!o) return ok({ encontrado: false, ref, nota: "No está en Odoo. Si es de Cashea, revísala con cashea_orden." });
  const [lineas, despacho, factura] = await Promise.all([
    comercio.orderLines(o).catch(() => []),
    comercio.dispatchForOrder(o).catch(() => ({ dispatches: [], pickings: [] })),
    comercio.invoiceStatus(o).catch(() => null),
  ]);
  const etiquetas = new DispatchLabels(comercio, "VE");
  const despachos = await Promise.all(despacho.dispatches.slice(0, 4).map(async (d) => ({
    despacho: d.dispatch,
    registrado: d.date,
    salida_guia_cargada: d.labelAt,
    agencia: d.agency,
    categoria: d.category,
    guia_odoo: d.trackingCode,
    ...(d.labelAtUtc && /^CS-/i.test(d.trackingCode ?? "")
      ? { guia_mrw_leida_de_la_foto: await etiquetas.trackingNumber({ id: d.id, labelAtUtc: d.labelAtUtc }).catch(() => null) }
      : {}),
    estado_envio: d.status,
    salio: d.shipped,
  })));
  return ok({
    encontrado: true,
    pedido: pedidoVista(o),
    productos: lineas,
    despachos,
    movimientos_almacen: despacho.pickings,
    factura,
  });
}

async function odooBuscar(input: any): Promise<Resultado> {
  const texto = String(input?.texto ?? "").trim();
  if (texto.length < 3) return fallo("Escribe al menos 3 caracteres (número de pedido, nombre o teléfono).");
  const { comercio } = odoo();
  const r = await comercio.searchOrders(texto, Math.min(Number(input?.limite ?? 8), 20));
  return ok(r.map(pedidoVista));
}

async function odooLeer(input: any): Promise<Resultado> {
  const modelo = String(input?.modelo ?? "");
  if (!ODOO_ALLOWED_MODELS.has(modelo)) return fallo(`Modelo no permitido. Permitidos: ${[...ODOO_ALLOWED_MODELS].join(", ")}.`);
  const campos: string[] = Array.isArray(input?.campos) ? input.campos.map((c: unknown) => String(c)).slice(0, 40) : [];
  if (!campos.length) return fallo("Indica los campos (campos: [...]).");
  const vedados = campos.filter((c) => ODOO_CAMPO_VEDADO.test(c));
  if (vedados.length) return fallo(`Campos no permitidos para el asistente: ${vedados.join(", ")}.`);
  const dominio = Array.isArray(input?.dominio) ? input.dominio : [];
  const limite = Math.min(Math.max(Number(input?.limite ?? 20), 1), ODOO_MAX_LIMIT);
  const { cliente } = odoo();
  if (input?.contar) return ok({ cantidad: await cliente.searchCount(modelo, dominio) });
  const filas = await cliente.searchRead(modelo, dominio, campos, limite, typeof input?.orden === "string" ? input.orden : undefined);
  return ok({ filas, cantidad: filas.length, tope: limite });
}

function casheaVista(r: CasheaOrderRow, fuente: string) {
  const c = r.status === "CANCELLED" ? cancellationOf(r) : null;
  return {
    orden: r.order_id,
    marca: r.brand,
    estado: CASHEA_STATUS_ES[r.status ?? ""] ?? r.status,
    entrega: CASHEA_DELIVERY_ES[r.delivery_status ?? ""] ?? r.delivery_status,
    canal: casheaChannelEs(r.channel),
    tienda: r.store,
    comprada: caracas(r.created_at),
    tipo_entrega: r.delivery_type,
    monto: r.amount,
    productos: r.products,
    ...(c ? { anulacion: { quien: casheaCancelledByEs(c), por: c.by, motivo: c.reason, cuando: caracas(c.at), origen: c.origin } } : {}),
    fuente,
  };
}

/** Busca la orden en la API de Cashea. Con la copia, estima la página por cuántas órdenes más nuevas hay. */
async function buscarEnVivo(id: number, base: CasheaOrderRow | null, hastaMs: number): Promise<CasheaOrderRow | null> {
  const marcas = base ? [base.brand] : ["cubitt", "casio"];
  for (const marca of marcas) {
    if (!casheaConfigured("VE", marca)) continue;
    let paginas: number[];
    if (base) {
      const { count } = await serviceClient().from("cashea_orders").select("order_id", { count: "exact", head: true })
        .eq("brand", marca).gt("created_at", base.created_at);
      const inicio = Math.max(0, Math.floor((count ?? 0) / 100) - 1);
      paginas = [inicio, inicio + 1, inicio + 2, inicio + 3];
    } else {
      paginas = Array.from({ length: 60 }, (_, i) => i);
    }
    for (const p of paginas) {
      if (Date.now() > hastaMs) return null;
      const { rows, fetched } = await fetchCasheaPage("VE", marca, p * 100, 100);
      const hit = rows.find((r) => r.order_id === id);
      if (hit) {
        // la copia queda al día con lo que se acaba de leer (lo mismo que hace la sincronización)
        await serviceClient().from("cashea_orders").upsert({ ...hit, synced_at: new Date().toISOString() }, { onConflict: "brand,order_id" });
        return hit;
      }
      if (fetched === 0) break;
    }
  }
  return null;
}

async function casheaOrden(input: any): Promise<Resultado> {
  const id = Number(String(input?.orden ?? "").split("-")[0].replace(/\D/g, ""));
  if (!id || String(id).length < 8 || String(id).length > 10) return fallo("La orden de Cashea tiene 9 dígitos (por ejemplo 256225406).");
  const { data: copia } = await serviceClient().from("cashea_orders")
    .select("brand,order_id,country,created_at,status,delivery_status,channel,store,amount,products,delivery_type,cancelled_by,cancellation_reason,cancelled_at,cancellation_origin,synced_at")
    .eq("order_id", id).limit(1).maybeSingle();
  const enVivo = input?.en_vivo !== false;
  if (enVivo) {
    const vivo = await buscarEnVivo(id, copia as CasheaOrderRow | null, Date.now() + 30_000).catch((e) => {
      console.warn("asistente cashea en vivo:", e instanceof Error ? e.message : e);
      return null;
    });
    if (vivo) return ok(casheaVista(vivo, "Cashea en vivo (recién consultada)"));
  }
  if (copia) {
    const min = copia.synced_at ? Math.round((Date.now() - Date.parse(copia.synced_at)) / 60000) : null;
    return ok({
      ...casheaVista(copia as CasheaOrderRow, `copia local (sincronizada hace ${min ?? "?"} min)`),
      ...(enVivo ? { aviso: "No se pudo confirmar en vivo; el dato es de la copia." } : {}),
    });
  }
  return ok({ encontrada: false, orden: id, nota: "No está en la copia de Cashea ni apareció en las páginas recientes de la API." });
}

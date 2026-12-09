// Plano de control del asistente de administradores (Managed Agents de Anthropic, 0465): crea o actualiza el AGENTE y
// el ENTORNO, y deja sus ids en supabase/functions/asistente/agente.json (la función lo empaqueta al desplegar).
// Se corre a mano desde la raíz del repo, nunca en el camino de una petición.
//
//   DENO_NO_PACKAGE_JSON=1 deno run -A --no-lock scripts/asistente-setup.ts            # crea lo que falta / sube versión
//   DENO_NO_PACKAGE_JSON=1 deno run -A --no-lock scripts/asistente-setup.ts --dry-run
//   DENO_NO_PACKAGE_JSON=1 deno run -A --no-lock scripts/asistente-setup.ts --entorno  # aplica la config del entorno
//
// Prompt: agents/asistente-kenex/system.md (cambiar el prompt = editar el .md + correr esto).
// Clave: ANTHROPIC_API_KEY de .env.local, la misma del secret de las funciones (mismo workspace).
// Sin bóveda: las herramientas de datos son propias y las ejecuta la función con sus secretos.
import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";

const IDS_PATH = "supabase/functions/asistente/agente.json";
const MODEL = { id: "claude-opus-5-5", effort: "medium" };
const args = new Set(Deno.args);

function env(clave: string): string {
  const linea = Deno.readTextFileSync(".env.local").replace(/^﻿/, "").split(/\r?\n/).find((l) => l.startsWith(`${clave}=`));
  if (!linea) throw new Error(`Falta ${clave} en .env.local`);
  return linea.slice(clave.length + 1).replace(/^"|"$/g, "").trim();
}

let ids: Record<string, unknown> = {};
try {
  ids = JSON.parse(Deno.readTextFileSync(IDS_PATH));
} catch { /* primera vez */ }
const client = new Anthropic({ apiKey: env("ANTHROPIC_API_KEY") });
const beta = client.beta as any;

const custom = (name: string, description: string, properties: Record<string, unknown>, required: string[]) => ({
  type: "custom", name, description, input_schema: { type: "object", properties, required },
});

const agentConfig = {
  name: "asistente-kenex",
  description: "Asistente de análisis para administradores de Kenex (widget del panel). Solo lectura: base, Odoo y Cashea en vivo.",
  model: MODEL,
  system: Deno.readTextFileSync("agents/asistente-kenex/system.md"),
  tools: [
    {
      type: "agent_toolset_20260401",
      // El sandbox no tiene credenciales ni red: bash y archivos solo sirven para armar informes (Excel).
      default_config: { enabled: true, permission_policy: { type: "always_allow" } },
      configs: [{ name: "web_fetch", enabled: false }, { name: "web_search", enabled: false }],
    },
    custom("consultar_base",
      "Ejecuta UNA consulta de solo lectura (SELECT o WITH) sobre el esquema public de Kenex con los permisos de quien te habla. " +
        "Devuelve {filas, cantidad, truncado}. Sin punto y coma ni funciones de la aplicación; tope de 8 s: filtra por fecha y agrega en SQL. " +
        "Un error SIN_PERMISO es definitivo.",
      {
        sql: { type: "string", description: "La consulta (SELECT o WITH), sin punto y coma final." },
        limite: { type: "integer", description: "Máximo de filas (1-2000, por defecto 500)." },
      }, ["sql"]),
    custom("ver_tablas",
      "Sin tablas: lista las tablas con descripción y filas aproximadas. Con tablas: sus columnas con tipo y comentario.",
      { tablas: { type: "array", items: { type: "string" }, description: "Nombres de tabla (opcional)." } }, []),
    custom("leer_conversacion",
      "Una conversación completa por su número: datos, mensajes en orden (con notas internas y resúmenes de traspaso), traspasos, " +
        "asignaciones, vigilante, encuesta y pedidos asignados. Horas en Caracas.",
      {
        numero: { type: "integer", description: "Número de la conversación (#1259 → 1259)." },
        max_mensajes: { type: "integer", description: "Últimos N mensajes (20-800, por defecto 300)." },
      }, ["numero"]),
    custom("odoo_pedido",
      "Un pedido en Odoo EN VIVO (solo lectura): estado, productos, despachos (agencia, guía, estado del envío, cuándo salió) y factura. " +
        "Acepta SCU…, SCA…, S…, número de orden de Cashea (9 dígitos) o código CS-….",
      { ref: { type: "string", description: "Referencia del pedido." } }, ["ref"]),
    custom("odoo_buscar",
      "Busca pedidos en Odoo EN VIVO por número parcial, nombre del cliente o teléfono. Devuelve hasta 20.",
      { texto: { type: "string" }, limite: { type: "integer" } }, ["texto"]),
    custom("odoo_leer",
      "search_read genérico de Odoo EN VIVO (solo lectura) para listas y conteos. Modelos: sale.order, sale.order.line, logistics.dispatch, " +
        "logistics.tracking.status, logistics.agency, stock.picking, stock.warehouse, pos.order, pos.order.line, account.move, res.partner, product.product (inventario: qty_available, free_qty; context de almacén no disponible). " +
        "Hasta 50 filas; campos explícitos; sin documentos de identidad ni direcciones. Con contar=true devuelve solo la cantidad.",
      {
        modelo: { type: "string" },
        dominio: { type: "array", description: "Dominio de Odoo, por ejemplo [[\"state\",\"=\",\"Pendiente\"]]." },
        campos: { type: "array", items: { type: "string" } },
        limite: { type: "integer" },
        orden: { type: "string", description: "Por ejemplo \"create_date desc\"." },
        contar: { type: "boolean" },
      }, ["modelo"]),
    custom("cashea_orden",
      "Una orden de Cashea (9 dígitos). Por defecto la consulta EN VIVO en la API de Cashea y actualiza la copia; si no puede, " +
        "devuelve la copia local con su antigüedad. Trae estado, entrega, canal, fecha de compra, productos y, si está anulada, quién y por qué.",
      { orden: { type: "string" }, en_vivo: { type: "boolean", description: "false = solo la copia (más rápido)." } }, ["orden"]),
  ],
  skills: [{ type: "anthropic", skill_id: "xlsx" }],
};

const envConfig = { type: "cloud", networking: { type: "limited", allowed_hosts: [], allow_package_managers: true } };

console.log(`Agente: ${agentConfig.name} · ${MODEL.id} esfuerzo ${MODEL.effort} · prompt ${agentConfig.system.length} caracteres`);
if (args.has("--dry-run")) {
  console.log("Ids actuales:", ids);
  Deno.exit(0);
}

if (!ids.environment_id) {
  const e = await beta.environments.create({ name: "asistente-kenex", config: envConfig });
  ids.environment_id = e.id;
  console.log(`Entorno creado: ${e.id}`);
} else if (args.has("--entorno")) {
  await beta.environments.update(ids.environment_id, { config: envConfig });
  console.log(`Entorno actualizado: ${ids.environment_id}`);
}

if (ids.agent_id) {
  const a = await beta.agents.update(ids.agent_id, agentConfig);
  ids.agent_version = a.version;
  console.log(`Agente actualizado: ${a.id} v${a.version}`);
} else {
  const a = await beta.agents.create(agentConfig);
  ids.agent_id = a.id;
  ids.agent_version = a.version;
  console.log(`Agente creado: ${a.id} v${a.version}`);
}
ids.modelo = MODEL;
Deno.writeTextFileSync(IDS_PATH, JSON.stringify(ids, null, 2) + "\n");
console.log(`Ids guardados en ${IDS_PATH}`);

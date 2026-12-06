// Tutorials for «Inbox» (module `inbox`). Demo data: estudio/demo.mjs.
export const modulo = 'inbox';
const K = 'KENEX · TUTORIAL';
const conv = (page, nombre) => page.locator('button.cv').filter({ hasText: nombre }).first();
const panel = (page) => page.locator('[aria-label="Contexto del cliente"]');
import { REPARTO_DEMO } from '../estudio/demo.mjs';
const tab = (page, t) => page.locator('[aria-label="Bandejas"] button').filter({ hasText: t });

export const capitulos = [
  {
    id: 'recorrido',
    titulo: 'Cómo está organizado el Inbox',
    descripcion: 'La lista de conversaciones, las bandejas, los filtros, el chat y la ficha del cliente.',
    ruta: '/inbox',
    async guion(page, a, { marcarInicio }) {
      marcarInicio();
      await a.portada(K, 'El Inbox', 'WhatsApp, Instagram y chat web de Cubitt y Casio en un solo lugar');
      await a.quitarPortada();
      await a.sub('Aquí llegan todas las conversaciones: WhatsApp, Instagram y el chat web, de las dos marcas.', 2600);
      await a.resaltar(page.locator('.convs').first(), 2400);
      await a.sub('Arriba eliges país y marca. Todo el admin se filtra con esta selección.', 600);
      await a.resaltar(page.locator('.seg-brand'), 2200);
      await a.sub('Las bandejas: las tuyas, las que no tienen asesor, las que atiende la IA, las que esperan respuesta de una persona, y todas.', 600);
      await a.resaltar(page.locator('[aria-label="Bandejas"]'), 3600);
      await a.sub('«Esperan asesor» se pone en rojo cuando un cliente está esperando que alguien del equipo le conteste.', 600);
      await a.señalar(page.locator('[aria-label="Bandejas"] button').filter({ hasText: 'Esperan' }), 2400);
      await a.sub('Con los filtros ves solo un estado, un canal, una vertical o una etapa.', 600);
      await a.resaltar(page.locator('select[aria-label="Estado"]').locator('..').locator('..'), 2600);
      await a.sub('El buscador encuentra por nombre, teléfono, número de pedido o cualquier texto del chat.', 600);
      await a.escribir(page.getByPlaceholder('Buscar por nombre, teléfono, pedido o texto…'), 'garantía', 1800);
      await a.escribir(page.getByPlaceholder('Buscar por nombre, teléfono, pedido o texto…'), '', 900);
      await a.sub('Cada fila dice quién es, la marca, el último mensaje, la etapa y si la atiende la IA o una persona.', 600);
      await a.resaltar(conv(page, 'María Fernanda'), 3000);
      await a.sub('Al abrir una conversación ves el chat completo en el centro…', 500);
      await a.clic(conv(page, 'María Fernanda'), 1500);
      await a.resaltar(page.locator('[aria-label="Conversación"]'), 2600);
      await a.sub('…y a la derecha la ficha del cliente: datos, carrito, pedidos y conversaciones anteriores.', 500);
      await a.resaltar(panel(page), 3200);
      await a.sub('Los mensajes de la IA llevan la marca «IA». Mientras la IA atiende, tú puedes leer sin interrumpir.', 3400);
      await a.sub('');
    },
  },
  {
    id: 'mias-y-por-asesor',
    titulo: 'Mis conversaciones y las de cada asesor',
    descripcion: 'Ver solo las tuyas y, si eres supervisor o administrador, las de cualquier asesor con el filtro «Asesor».',
    ruta: '/inbox',
    preparar: REPARTO_DEMO,
    async guion(page, a, { marcarInicio }) {
      marcarInicio();
      await a.portada(K, 'Mías y por asesor', 'Qué tienes tú y qué tiene cada persona del equipo');
      await a.quitarPortada();
      await a.sub('Para ver solo lo tuyo, toca la bandeja «Mías»: son las conversaciones asignadas a ti.', 600);
      await a.clic(tab(page, 'Mías'), 2200);
      await a.resaltar(page.locator('.convs').first(), 2200);
      await a.sub('«Sin asignar» son las que esperan a que alguien las tome, e «IA» las que está atendiendo Nova.', 600);
      await a.clic(tab(page, 'Sin asignar'), 2000);
      await a.clic(tab(page, 'Todas'), 1200);
      await a.sub('Si eres supervisor o administrador, el filtro «Asesor» te muestra lo que tiene cualquier persona del equipo.', 600);
      await a.señalar(page.locator('select[aria-label="Asesor"]'), 1200);
      await a.elegir(page.locator('select[aria-label="Asesor"]'), { label: 'Asesor: Andrea Pérez' }, 1800);
      await a.resaltar(page.locator('.convs').first(), 2400);
      await a.sub('Los contadores de las bandejas también se ajustan: ves cuántas tiene y cuántas esperan su respuesta.', 600);
      await a.resaltar(page.locator('[aria-label="Bandejas"]'), 3000);
      await a.sub('Cambia de asesor para comparar la carga del equipo.', 600);
      await a.elegir(page.locator('select[aria-label="Asesor"]'), { label: 'Asesor: José Martínez' }, 2400);
      await a.sub('Y para volver a ver todo, elige «Asesor: todos» o toca «Limpiar».', 600);
      await a.elegir(page.locator('select[aria-label="Asesor"]'), '', 2200);
      await a.sub('');
    },
  },
  {
    id: 'tomar-y-responder',
    titulo: 'Tomar una conversación y responder',
    descripcion: 'Cómo pasar una conversación a tu nombre, contestarle al cliente y dejar notas internas.',
    ruta: '/inbox',
    async guion(page, a, { marcarInicio }) {
      marcarInicio();
      await a.portada(K, 'Tomar y responder', 'Cuando un cliente necesita a una persona');
      await a.quitarPortada();
      await a.sub('Carolina quiere pagar por Pago Móvil: Nova le pidió a un asesor que la atienda.', 600);
      await a.clic(conv(page, 'Carolina Suárez'), 1600);
      await a.sub('Arriba ves el motivo del traspaso y el resumen que dejó la IA, para no preguntarle todo de nuevo.', 600);
      await a.resaltar(page.locator('[aria-label="Conversación"] .banner').filter({ hasText: 'Esperando humano' }), 2600);
      await a.resaltar(page.locator('details.pinned'), 3000);
      await a.sub('Escribe tu respuesta abajo y pulsa «Enviar». Le llega al cliente por el mismo canal.', 600);
      const caja = page.locator('.composer textarea').first();
      await a.escribir(caja, 'Hola Carolina, soy Daniela. Te paso los datos del Pago Móvil: Banco Demo, RIF J-00000000-0, teléfono 0414-000-0000. Cuando pagues, envíame la captura por aquí.', 600);
      await a.clic(page.locator('.composer').getByRole('button', { name: /^Enviar$/ }), 2200);
      await a.sub('Al responder, la conversación queda a tu nombre y la IA se pausa para no pisarte.', 3000);
      await a.sub('Las notas internas solo las ve el equipo: sirven para dejar contexto al compañero.', 600);
      await a.clic(page.locator('.composer [role="tab"].note'), 900);
      await a.escribir(page.locator('.composer textarea').first(), 'Esperando captura del Pago Móvil. Si paga, despachar hoy mismo.', 600);
      await a.clic(page.locator('.composer').getByRole('button', { name: /Guardar nota/ }), 2000);
      await a.sub('La nota queda en amarillo dentro del chat y el cliente no la ve.', 3000);
      await a.sub('');
    },
  },
  {
    id: 'esperan-asesor',
    titulo: 'Conversaciones que esperan asesor',
    descripcion: 'Qué significa «Esperan asesor», cómo tomar un traspaso de la IA y cuándo resolver.',
    ruta: '/inbox',
    async guion(page, a, { marcarInicio }) {
      marcarInicio();
      await a.portada(K, 'Esperan asesor', 'Los clientes que le toca contestar a una persona');
      await a.quitarPortada();
      await a.sub('La IA atiende primero. Cuando hace falta una persona (garantías, pagos asistidos, ventas al mayor) hace un traspaso.', 3200);
      await a.sub('Esas conversaciones se juntan en «Esperan asesor».', 600);
      await a.clic(page.locator('[aria-label="Bandejas"] button').filter({ hasText: 'Esperan' }), 1600);
      await a.sub('El reloj dice cuánto lleva esperando el cliente. Pasados 30 minutos se pone en rojo.', 600);
      await a.resaltar(conv(page, 'Pedro Castillo'), 2800);
      await a.clic(conv(page, 'Pedro Castillo'), 1600);
      await a.sub('Pedro pide garantía. Nova ya recogió la factura y las fotos y dejó este resumen.', 3200);
      await a.sub('Pulsa «Tomar conversación» para quedártela: deja de estar sin asignar y pasa a «Mías».', 600);
      await a.clic(page.getByRole('button', { name: /Tomar conversación|^Tomar$/ }).first(), 2200);
      await a.sub('Mientras nadie la tome, Nova sigue contestando para que el cliente no quede solo.', 3000);
      await a.sub('Cuando termines la gestión, «Resolver» la cierra. Si el cliente vuelve a escribir, se reabre sola.', 600);
      await a.señalar(page.getByRole('button', { name: /^Resolver$/ }).first(), 2600);
      await a.sub('');
    },
  },
  {
    id: 'ficha-del-cliente',
    titulo: 'La ficha del cliente',
    descripcion: 'Datos de contacto, etiquetas, carrito, pedidos de Odoo y Shopify, y conversaciones anteriores.',
    ruta: '/inbox',
    async guion(page, a, { marcarInicio }) {
      marcarInicio();
      await a.portada(K, 'La ficha del cliente', 'Todo lo que sabemos del cliente, a la derecha del chat');
      await a.quitarPortada();
      await a.clic(conv(page, 'Patricia Lugo'), 1600);
      await a.sub('La ficha muestra el teléfono, el correo, la cédula y desde cuándo es cliente.', 600);
      await a.resaltar(panel(page).locator('.ccard, .ch, header').first().or(panel(page)), 2600);
      await a.sub('Con «Editar» corriges o completas sus datos.', 600);
      await a.señalar(panel(page).getByRole('button', { name: /Editar/ }).first(), 1800);
      await a.sub('Las etiquetas sirven para marcar conversaciones y encontrarlas después.', 600);
      const et = panel(page).getByPlaceholder(/Agregar etiqueta/);
      await a.escribir(et, 'cliente frecuente', 500);
      await page.keyboard.press('Enter');
      await a.pausa(1400);
      await a.sub('En «Pedidos» ves sus compras en Odoo y Shopify, en solo lectura: estado, factura y despacho.', 600);
      await a.resaltar(panel(page).getByText(/PEDIDOS/i).first().locator('..').locator('..'), 3600);
      await a.sub('Si el cliente está comprando, el carrito muestra lo que Nova le armó y el link de pago.', 600);
      await a.clic(conv(page, 'María Fernanda'), 1600);
      await a.resaltar(panel(page).getByText(/^CARRITO$/i).first().locator('..').locator('..'), 3200);
      await a.sub('Más abajo están la memoria de la IA y las conversaciones anteriores del mismo cliente.', 3000);
      await a.sub('');
    },
  },
  {
    id: 'etapas-y-resolver',
    titulo: 'Cambiar la etapa y resolver',
    descripcion: 'Mover una conversación de etapa desde el chat, marcar una venta ganada o perdida y resolver.',
    ruta: '/inbox',
    async guion(page, a, { marcarInicio }) {
      marcarInicio();
      await a.portada(K, 'Etapa y resolver', 'En qué punto del negocio está cada conversación');
      await a.quitarPortada();
      await a.clic(conv(page, 'Ricardo Paredes'), 1600);
      await a.sub('La etapa dice en qué punto está el negocio. La IA la va moviendo, y tú también puedes cambiarla.', 600);
      const etapa = page.locator('[aria-label="Conversación"] button.stpick').first();
      await a.clic(etapa, 1200);
      await a.sub('Elige la etapa nueva. Si marcas «Perdida», te pide el motivo para medirlo después.', 600);
      await a.clic(page.locator('.stmenu [role="menuitemradio"]').filter({ hasText: 'Asesorando' }), 1800);
      await a.sub('Listo: la conversación pasó a «Asesorando», y el tablero de Etapas se actualiza solo.', 3000);
      await a.sub('Cuando la atención termina, «Resolver» la saca de las activas.', 600);
      await a.clic(page.getByRole('button', { name: /^Resolver$/ }).first(), 2000);
      await a.sub('Las resueltas se ven con el filtro de estado. Si el cliente vuelve a escribir, la conversación se reabre.', 600);
      await a.elegir(page.locator('select[aria-label="Estado"]'), { index: 0 }, 1200);
      await a.resaltar(page.locator('select[aria-label="Estado"]'), 2600);
      await a.sub('');
    },
  },
];

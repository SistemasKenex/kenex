// Tutorials for «Etapas» (module `etapas`). Demo data: estudio/demo.mjs.
export const modulo = 'etapas';
const K = 'KENEX · TUTORIAL';
const col = (page, nombre) => page.locator('section.bcol').filter({ has: page.locator('.bh', { hasText: nombre }) }).first();
const tarjeta = (page, nombre) => page.locator('article.kcard').filter({ hasText: nombre }).first();

export const capitulos = [
  {
    id: 'tablero',
    titulo: 'El tablero de etapas',
    descripcion: 'Ver cada conversación según el punto del negocio en que está, y moverla de etapa arrastrándola.',
    ruta: '/etapas',
    async guion(page, a, { marcarInicio }) {
      marcarInicio();
      await a.portada(K, 'El tablero de etapas', 'En qué punto del negocio está cada conversación');
      await a.quitarPortada();
      await a.sub('Cada conversación está en una etapa del negocio: nueva, asesorando, link enviado, ganada…', 2600);
      await a.sub('Hay un tablero por vertical: Ventas, Pedidos, Garantías e Información.', 600);
      await a.resaltar(page.locator('[aria-label="Vertical"]'), 2600);
      await a.sub('Cada columna es una etapa. Arriba dice cuántas hay y cuánto lleva la más antigua.', 600);
      await a.resaltar(col(page, 'Asesorando'), 2800);
      await a.sub('La tarjeta muestra el cliente, la marca, el motivo y quién la atiende: la IA o un asesor.', 600);
      await a.resaltar(tarjeta(page, 'Oscar'), 2800);
      await a.sub('Para cambiar la etapa, arrastra la tarjeta a otra columna.', 600);
      await a.arrastrar(tarjeta(page, 'María Fernanda'), col(page, 'Propuesta enviada'), 1800);
      await a.sub('También puedes usar el menú «…» de la tarjeta y elegir la etapa.', 600);
      await a.clic(page.locator('article.kcard').filter({ hasText: 'Ricardo' }).locator('button.kmove'), 1200);
      await a.clic(page.getByRole('menuitem').filter({ hasText: 'Asesorando' }).or(page.locator('.pop button, [role="menu"] button').filter({ hasText: 'Asesorando' })).first(), 1800);
      await a.sub('Al hacer clic en una tarjeta se abre esa conversación en el Inbox.', 3000);
      await a.sub('Pedidos y Garantías tienen sus propias etapas: por ejemplo, el camino de una garantía hasta el reemplazo.', 600);
      await a.clic(page.locator('[aria-label="Vertical"] button').filter({ hasText: 'Garantías' }), 2600);
      await a.sub('');
    },
  },
  {
    id: 'embudo-y-nombres',
    titulo: 'Embudo y nombres de las etapas',
    descripcion: 'Medir cuántas conversaciones avanzan de etapa en etapa y cambiar el nombre de una etapa.',
    ruta: '/etapas',
    async guion(page, a, { marcarInicio }) {
      marcarInicio();
      await a.portada(K, 'Embudo y nombres', 'Medir el avance y ajustar las etapas a tu equipo');
      await a.quitarPortada();
      await a.sub('Los supervisores pueden cambiar el nombre de una etapa: pasa el mouse por el título y toca el lápiz.', 600);
      const c = col(page, 'Propuesta enviada');
      await c.locator('.bh').hover();
      await a.clic(c.getByRole('button', { name: /Editar el nombre de la etapa/ }), 800);
      await a.escribir(page.locator('input.stren-in'), 'Cotización enviada', 500);
      await a.clic(page.getByRole('button', { name: 'Guardar nombre' }), 1600);
      await a.sub('La IA y las reglas usan la clave interna de la etapa: cambiar el nombre no rompe nada.', 3000);
      await a.sub('La vista «Embudo» muestra cuántas conversaciones llegaron a cada etapa y por qué se perdieron.', 600);
      await a.clic(page.locator('[aria-label="Vista"] button').filter({ hasText: 'Embudo' }), 2200);
      await a.sub('Elige el periodo: 7, 30 o 90 días.', 600);
      await a.clic(page.locator('[aria-label="Periodo"] button').filter({ hasText: '30 días' }), 2400);
      await a.resaltar(page.locator('.card.pad.chart').first(), 3200);
      await a.sub('Así ves dónde se quedan los clientes y qué etapa conviene reforzar.', 3000);
      await a.sub('');
    },
  },
];

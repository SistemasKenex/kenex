// Tutorials for «Agente IA» (module `agente`). Demo data: estudio/demo.mjs (AI turns with tools).
export const modulo = 'agente';
const K = 'KENEX · TUTORIAL';

export const capitulos = [
  {
    id: 'interruptores-y-modos',
    titulo: 'Encender, apagar y modos de la IA',
    descripcion: 'Los interruptores de emergencia y el modo de la IA en cada bandeja: apagado, sombra o automático.',
    ruta: '/agente',
    async guion(page, a, { marcarInicio }) {
      marcarInicio();
      await a.portada(K, 'Agente IA', 'Cómo y dónde atiende Nova');
      await a.quitarPortada();
      await a.sub('Aquí se controla a Nova, el agente de IA que atiende primero a los clientes.', 2400);
      await a.sub('Los interruptores son el freno de emergencia: apagan la IA en toda la plataforma o solo en un país.', 600);
      await a.resaltar(page.locator('.card').filter({ has: page.getByRole('heading', { name: 'Interruptores' }) }), 3400);
      await a.sub('Si se apaga, todas las conversaciones nuevas pasan directo al equipo humano.', 2800);
      await a.sub('Cada bandeja (WhatsApp, Instagram y chat web de cada marca) tiene su propio modo.', 600);
      await a.resaltar(page.locator('.card').filter({ has: page.getByRole('heading', { name: 'Modo por bandeja' }) }), 3000);
      await a.sub('«Automático»: Nova responde sola. «Apagado»: no responde. «Sombra»: redacta la respuesta pero no la envía.', 600);
      const seg = page.locator('[aria-label^="Modo IA de"]').filter({ hasText: 'Sombra' }).nth(3);
      await a.clic(seg.locator('button').filter({ hasText: 'Sombra' }), 2000);
      await a.sub('«Sombra» sirve para probar a Nova en un canal nuevo sin que le escriba a los clientes.', 600);
      await a.clic(seg.locator('button').filter({ hasText: 'Automático' }), 2400);
      await a.sub('');
    },
  },
  {
    id: 'turnos',
    titulo: 'Revisar lo que hizo la IA',
    descripcion: 'Cada respuesta de Nova queda registrada: resultado, herramientas que usó, costo y tiempo.',
    ruta: '/agente',
    async guion(page, a, { marcarInicio }) {
      marcarInicio();
      await a.portada(K, 'Turnos de la IA', 'Qué respondió Nova, con qué datos y cuánto costó');
      await a.quitarPortada();
      await a.sub('Cada vez que Nova responde queda un «turno» en esta tabla.', 600);
      const tabla = page.locator('.card').filter({ has: page.getByRole('heading', { name: /Turnos recientes/ }) });
      await a.resaltar(tabla, 3000);
      await a.sub('Ves si respondió o traspasó a una persona, la vertical, el motivo, los tokens, el costo y la latencia.', 3400);
      await a.sub('Filtra por resultado, por ejemplo solo los traspasos.', 600);
      await a.elegir(page.locator('select[aria-label="Resultado"]'), 'handoff', 1800);
      await a.sub('Haz clic en un turno para ver el detalle.', 600);
      await a.clic(tabla.locator('tbody tr').first(), 1800);
      await a.sub('Aquí está qué herramientas usó: buscar en el catálogo, en la base de conocimiento o en Odoo, y el traspaso.', 600);
      await a.resaltar(page.locator('[aria-label="Detalle del turno"]'), 3400);
      await a.sub('Con «Ver conversación» abres el chat completo en el Inbox para revisar la respuesta.', 600);
      await a.señalar(page.locator('[aria-label="Detalle del turno"]').getByRole('link', { name: /Ver conversación/ }), 2600);
      await a.sub('');
    },
  },
];

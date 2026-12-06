// Tutorials for «Equipo» (module `equipo`). Demo team: estudio/demo.mjs.
export const modulo = 'equipo';
const K = 'KENEX · TUTORIAL';

export const capitulos = [
  {
    id: 'reparto',
    titulo: 'Equipo en vivo y reparto (round robin)',
    descripcion: 'A quién le toca la próxima conversación de cada cola, quién está conectado y cómo repartir lo pendiente.',
    ruta: '/equipo',
    async guion(page, a, { marcarInicio }) {
      marcarInicio();
      await a.portada(K, 'Equipo y reparto', 'Quién atiende, quién sigue y cómo se reparten las conversaciones');
      await a.quitarPortada();
      await a.sub('Cuando la IA traspasa una conversación, Kenex se la asigna a un asesor por turnos: el round robin.', 3000);
      await a.sub('«Le toca» dice, por cada cola, quién recibe la próxima conversación.', 600);
      await a.resaltar(page.getByRole('heading', { name: /Le toca/ }).locator('..'), 3200);
      await a.sub('«Equipo en vivo» muestra quién está conectado, cuántas conversaciones lleva frente a su tope y sus colas.', 600);
      await a.resaltar(page.locator('.card').filter({ has: page.getByRole('heading', { name: 'Equipo en vivo' }) }), 3400);
      await a.sub('Solo recibe quien está activo, conectado, dentro de su turno (si tiene) y por debajo de su tope.', 3000);
      await a.sub('Arriba, el botón «Reparto» abre el control rápido del round robin.', 600);
      await a.clic(page.getByRole('button', { name: 'Reparto de conversaciones' }), 1500);
      await a.sub('Aquí ves el orden y puedes sacar o meter a alguien del reparto con su interruptor.', 600);
      await a.resaltar(page.locator('.rr-list'), 2600);
      const jose = page.getByRole('switch', { name: /José Martínez en el reparto/ });
      await a.clic(jose, 1400);
      await a.clic(jose, 1200);
      await a.sub('«Repartir pendientes» asigna de una vez las conversaciones que esperan asesor y no tienen dueño.', 600);
      await a.clic(page.getByRole('button', { name: /Repartir pendientes/ }), 2200);
      await page.keyboard.press('Escape');
      await a.pausa(600);
      await a.sub('Cada asignación queda registrada en «Asignaciones»: a quién, de qué cola y por qué.', 600);
      await a.resaltar(page.locator('.card').filter({ has: page.getByRole('heading', { name: 'Asignaciones' }) }), 3200);
      await a.sub('');
    },
  },
];

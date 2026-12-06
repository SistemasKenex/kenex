// Tutorials for «Conocimiento» (module `conocimiento`). The studio has the same KB as production
// (migrations 0300+), which is company content, not customer data.
export const modulo = 'conocimiento';
const K = 'KENEX · TUTORIAL';
const doc = (page, t) => page.locator('button.kb-doc').filter({ hasText: t }).first();

export const capitulos = [
  {
    id: 'editar-una-seccion',
    titulo: 'Editar lo que sabe la IA',
    descripcion: 'Documentos y secciones de la base de conocimiento: editar, guardar con nota y ver el historial.',
    ruta: '/conocimiento',
    async guion(page, a, { marcarInicio }) {
      marcarInicio();
      await a.portada(K, 'Base de conocimiento', 'Lo que Nova sabe de envíos, pagos, garantías y productos');
      await a.quitarPortada();
      await a.sub('Nova responde con lo que está aquí: manuales y políticas de Cubitt y Casio, por documento.', 600);
      await a.resaltar(page.locator('[aria-label="Documentos"]'), 2800);
      await a.sub('Puedes buscar por título o filtrar por vertical y estado.', 600);
      await a.escribir(page.getByPlaceholder('Buscar por título…'), 'envíos', 1500);
      await a.clic(doc(page, 'Envíos, tiempos de entrega y rastreo Cubitt en Venezuela'), 1800);
      await a.sub('Cada documento se divide en secciones. Nova busca sección por sección, así que conviene que cada una trate un solo tema.', 600);
      await a.resaltar(page.locator('[aria-label="Secciones"]'), 3200);
      await a.clic(page.locator('.kb-sec').nth(1), 1500);
      await a.sub('El contenido se escribe en Markdown. «Vista previa» muestra cómo queda.', 600);
      await a.clic(page.locator('[aria-label="Vista del editor"] button').filter({ hasText: 'Vista previa' }), 1800);
      await a.clic(page.locator('[aria-label="Vista del editor"] button').filter({ hasText: 'Editar' }), 900);
      await a.sub('Para cambiar algo, edita el texto. Por ejemplo, agregamos una aclaración al final.', 600);
      const md = page.locator('textarea[aria-label="Contenido en Markdown"]');
      await a.clic(md, 300);
      await page.keyboard.press('Control+End');
      await page.keyboard.type('\n\n- En temporada navideña los envíos pueden tardar un día hábil más.', { delay: 32 });
      await a.pausa(600);
      await a.sub('Deja una nota del cambio y pulsa «Guardar». El cambio vale para Nova desde ese momento.', 600);
      await a.escribir(page.getByPlaceholder('Nota del cambio (opcional)'), 'Aviso de temporada navideña', 500);
      await a.clic(page.locator('.kb-foot').getByRole('button', { name: /Guardar/ }), 1800);
      await a.sub('Cada guardado queda en el historial: ves quién cambió qué y puedes restaurar una versión anterior.', 600);
      await a.clic(page.getByRole('button', { name: /Historial/ }).first(), 2600);
      await a.resaltar(page.locator('[aria-label="Historial de la sección"]'), 2600);
      await a.sub('');
    },
  },
  {
    id: 'probar',
    titulo: 'Probar qué encontraría la IA',
    descripcion: 'Escribir una pregunta como la haría un cliente y ver qué secciones usaría Nova para responder.',
    ruta: '/conocimiento',
    async guion(page, a, { marcarInicio }) {
      marcarInicio();
      await a.portada(K, 'Probar la base', '¿Qué encontraría Nova si un cliente pregunta esto?');
      await a.quitarPortada();
      await a.sub('Antes de dar por buena una sección, pruébala: pulsa «Probar».', 600);
      await a.clic(page.locator('.kb-h').getByRole('button', { name: /Probar/ }), 1400);
      await a.sub('Escribe la pregunta tal como la haría un cliente y elige la marca.', 600);
      await a.escribir(page.getByPlaceholder('Escribe la pregunta tal como la haría un cliente…'), '¿cuánto tarda en llegar un pedido a Maracaibo?', 500);
      await a.elegir(page.locator('select[aria-label="Marca"]'), 'cubitt', 500);
      await a.clic(page.locator('[aria-label="Probar la base de conocimiento"]').getByRole('button', { name: /Buscar|Probar/ }).last(), 2400);
      await a.sub('Salen las secciones que Nova usaría, de la más a la menos relevante.', 600);
      await a.resaltar(page.locator('[aria-label="Probar la base de conocimiento"]'), 3400);
      await a.sub('Si no aparece la sección correcta, ajusta su título o agrégale etiquetas con las palabras que usan los clientes.', 3600);
      await a.sub('');
    },
  },
];

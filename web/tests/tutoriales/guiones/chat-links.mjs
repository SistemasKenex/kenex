// Tutorials for «Chat links» (module `chat-links`).
export const modulo = 'chat-links';
const K = 'KENEX · TUTORIAL';

export const capitulos = [
  {
    id: 'crear-un-link',
    titulo: 'Crear un chat link',
    descripcion: 'Enlaces públicos al chat web para campañas, la bio de Instagram o un QR, medidos por origen.',
    ruta: '/chat-links',
    preparar: `delete from public.chat_links where slug = 'navidad-ig';`,
    async guion(page, a, { marcarInicio }) {
      marcarInicio();
      await a.portada(K, 'Chat links', 'Un enlace al chat web para cada campaña');
      await a.quitarPortada();
      await a.sub('Un chat link abre el chat web de la marca. Sirve para la bio de Instagram, un QR en tienda o una campaña.', 600);
      await a.resaltar(page.locator('table').first(), 3000);
      await a.sub('Cada cliente que entra por un link queda como lead en el Inbox, con el origen marcado.', 2800);
      await a.sub('Para crear uno, pulsa «Nuevo link».', 600);
      await a.clic(page.getByRole('button', { name: /Nuevo link/ }), 1200);
      await a.sub('Elige la bandeja (la marca), ponle un nombre interno y el identificador que irá en la dirección.', 600);
      await a.elegir(page.locator('#cl-i'), { label: 'Casio VE · Chat web' }, 600);
      await a.escribir(page.locator('#cl-t'), 'Campaña de Navidad en Instagram', 400);
      await a.escribir(page.locator('#cl-s'), 'navidad-ig', 500);
      await a.sub('Opcional: un saludo propio y el origen con sus UTM, para medir de dónde vienen los clientes.', 600);
      await a.escribir(page.locator('#cl-w'), '¡Hola! Bienvenido a la tienda de Navidad. ¿Qué regalo estás buscando?', 300);
      await a.escribir(page.locator('#cl-o'), 'instagram', 300);
      await a.escribir(page.locator('#cl-uc'), 'navidad-2026', 500);
      await a.clic(page.getByRole('button', { name: 'Crear link' }), 1800);
      await a.sub('Listo. «Copiar» copia la dirección para pegarla donde quieras.', 600);
      const fila = page.locator('tr').filter({ hasText: 'navidad-ig' });
      await a.clic(fila.getByRole('button', { name: /Copiar/ }), 1600);
      await a.sub('Con el interruptor lo desactivas cuando la campaña termine, sin borrar su historial.', 600);
      await a.señalar(fila.locator('.tgl, [role="switch"], label').first(), 2600);
      await a.sub('');
    },
  },
];

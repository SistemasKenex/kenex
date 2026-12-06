// Tutorials for «Catálogo» (module `catalogo`). The studio has a copy of the public store catalog.
export const modulo = 'catalogo';
const K = 'KENEX · TUTORIAL';

export const capitulos = [
  {
    id: 'buscar-productos',
    titulo: 'El catálogo que consulta la IA',
    descripcion: 'El espejo de Shopify en solo lectura: buscar productos, ver precio y disponibilidad, y resincronizar.',
    ruta: '/catalogo',
    async guion(page, a, { marcarInicio }) {
      marcarInicio();
      await a.portada(K, 'Catálogo', 'Lo mismo que ve Nova para dar precios, fotos y disponibilidad');
      await a.quitarPortada();
      await a.sub('Este es el espejo del catálogo de Shopify, en solo lectura. Es exactamente lo que consulta Nova.', 2800);
      await a.sub('Arriba eliges la tienda: Casio o Cubitt.', 600);
      await a.clic(page.locator('[aria-label="Tienda"] button').filter({ hasText: 'Cubitt' }), 2200);
      await a.clic(page.locator('[aria-label="Tienda"] button').filter({ hasText: 'Casio' }), 1600);
      await a.sub('Busca por modelo, código o SKU.', 600);
      await a.escribir(page.getByPlaceholder('Modelo, código (GA-2100), SKU…'), 'GA-2100', 2200);
      await a.sub('Cada producto muestra foto, código, precio y si está disponible o agotado.', 600);
      await a.resaltar(page.locator('.card').filter({ hasText: 'GA-2100' }).first(), 3000);
      await a.sub('«Solo disponibles» oculta lo agotado.', 600);
      await a.clic(page.getByRole('switch', { name: 'Solo disponibles' }).or(page.getByLabel('Solo disponibles')).first(), 2000);
      await a.sub('El espejo se actualiza solo cada 30 minutos. Si acabas de cambiar algo en Shopify, pulsa «Resincronizar».', 600);
      await a.clic(page.getByRole('button', { name: /Resincronizar/ }), 2600);
      await a.sub('Los cambios de precio o de inventario se hacen siempre en Shopify, nunca aquí.', 3000);
      await a.sub('');
    },
  },
];

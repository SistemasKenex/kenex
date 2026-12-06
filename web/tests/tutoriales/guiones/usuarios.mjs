// Tutorials for «Usuarios y roles» (module `usuarios`). Invitations are answered by the studio
// (the admin-users function does not run locally): no email leaves the machine.
export const modulo = 'usuarios';
const K = 'KENEX · TUTORIAL';
const fila = (page, n) => page.locator('tbody tr').filter({ hasText: n }).first();

export const capitulos = [
  {
    id: 'invitar',
    titulo: 'Invitar a un usuario',
    descripcion: 'Dar acceso a una persona nueva: correo, rol, país, tope de conversaciones y colas.',
    ruta: '/usuarios',
    async guion(page, a, { marcarInicio }) {
      marcarInicio();
      await a.portada(K, 'Invitar a un usuario', 'Dar acceso al admin a alguien del equipo');
      await a.quitarPortada();
      await a.sub('Aquí están todas las personas con acceso al admin, con su rol, país, tope y colas.', 600);
      await a.resaltar(page.locator('table').first(), 3000);
      await a.sub('Los roles: Admin ve todo; Supervisor gestiona el equipo y la configuración; Asesor atiende el Inbox.', 3400);
      await a.sub('Para dar acceso a alguien nuevo, pulsa «Invitar usuario».', 600);
      await a.clic(page.getByRole('button', { name: /Invitar usuario/ }), 1300);
      await a.escribir(page.locator('#inv-email'), 'nuevo.asesor@demo.kenex', 300);
      await a.escribir(page.locator('#inv-name'), 'Luis Gómez', 500);
      await a.sub('Elige el rol y el tope: cuántas conversaciones puede llevar a la vez.', 600);
      await a.elegir(page.locator('#inv-role'), 'agent', 700);
      await a.escribir(page.locator('#inv-max'), '12', 600);
      await a.sub('Marca las colas que va a atender. Solo recibe conversaciones de esas colas.', 600);
      const m = page.locator('.modal').last();
      await a.clic(m.getByRole('switch', { name: /Cola VE · Cubitt · Ventas/ }), 500);
      await a.clic(m.getByRole('switch', { name: /Cola VE · Pedidos/ }), 800);
      await a.sub('Pulsa «Enviar invitación». Le llega un correo con un enlace para crear su contraseña; el enlace vence en 1 hora.', 600);
      await a.clic(m.getByRole('button', { name: /Enviar invitación/ }), 2200);
      await a.sub('Si el correo no llega, puedes copiar el enlace y pasárselo por un canal privado.', 3200);
      await a.sub('');
    },
  },
  {
    id: 'editar-rol-y-colas',
    titulo: 'Cambiar rol, tope y colas',
    descripcion: 'Editar el rol de una persona, su tope de conversaciones simultáneas, sus colas o desactivar su cuenta.',
    ruta: '/usuarios',
    async guion(page, a, { marcarInicio }) {
      marcarInicio();
      await a.portada(K, 'Rol, tope y colas', 'Ajustar lo que cada persona puede hacer y atender');
      await a.quitarPortada();
      await a.sub('Para cambiar algo de una persona, pulsa «Editar» en su fila.', 600);
      await a.clic(fila(page, 'Andrea Pérez').getByRole('button', { name: /Editar/ }), 1500);
      const m = page.locator('.modal').last();
      await a.sub('Puedes cambiar su rol y su tope de conversaciones simultáneas.', 600);
      await a.resaltar(m.getByRole('heading', { name: /Rol y tope/ }).locator('..'), 2800);
      await a.sub('Con los interruptores de «Colas» decides qué conversaciones le llegan.', 600);
      await a.clic(m.getByRole('switch', { name: /Cola VE · Garantías/ }), 1400);
      await a.sub('En «Cuenta» puedes mandarle un enlace para cambiar la contraseña o desactivar su acceso.', 600);
      await a.resaltar(m.getByRole('heading', { name: 'Cuenta' }).locator('..'), 2800);
      await a.sub('Pulsa «Guardar» y el cambio aplica de inmediato.', 600);
      await a.clic(m.getByRole('button', { name: /^Guardar/ }), 2200);
      await a.sub('Cada quien cambia su propia contraseña desde su nombre, arriba a la derecha.', 3000);
      await a.sub('');
    },
  },
];

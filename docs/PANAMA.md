# Panamá: estado y plan de conexión

Corte: 28-dic-2026. Pedido de Gabriel: abrir Panamá separada de Venezuela y conectar su WhatsApp el 29-dic. Migración 0616 aplicada.

## Lo que ya está

- País activo en el selector. Solo lo ven los administradores de plataforma; un usuario de Venezuela no ve nada de Panamá (probado con RLS en `0616_panama_seccion_test.sql`).
- Embudos, etapas, colas, etiquetas (sin Cashea), seguimientos y horario propios. Horario provisional: lunes a viernes de 8 a 5 (Manual Regional de Postventa).
- Dos bandejas de WhatsApp en `pending_setup`, con **Nova apagada**:

| Marca | Número | WABA | Phone number ID |
|---|---|---|---|
| Cubitt | +507 6860-5110 | 1401161895390704 | 1148723401648950 |
| Casio | +507 6546-7526 | 2260845124744525 | 1027426783796639 |

- Teléfonos +507 y cédula, RUC o pasaporte en la ficha. Pedidos, Analítica de almacén y Catálogo avisan que falta su conexión (`COMMERCE_COUNTRIES` en `web/lib/nav.ts`).

## Para conectar WhatsApp

1. **Permiso en Meta (bloquea):** «Kenex OS Sync» no está asignado a esas dos cuentas. Un administrador del portafolio Kenex le da control total. No confundir con «Casio Store Panamá (V)» ni «Cubitt Panamá (Ads)», que no tienen número.
2. **Usuarios (bloquea la atención):** crear a los asesores en Usuarios con país Panamá y agregarlos a sus colas en Reparto. Sin eso, los mensajes entran sin asesor.
3. **Mercately:** hoy recibe los dos números. Si queda activo, sus bots y asesores pueden responder a la vez que Kenex. Apagar bots y acordar la hora del cambio. El historial de Mercately no se trae.
4. `python -I -X utf8 scripts/conectar_wa_panama.py` revisa; con `--conectar cubitt` (o `casio`) conecta; `--desconectar` revierte.
5. Escribir desde un teléfono real, responder desde Kenex y confirmar que llega.

## Módulo por módulo

| Módulo | Panamá | Falta |
|---|---|---|
| Inbox, Etapas, Reparto | Listo | Usuarios y colas |
| Usuarios, Roles, Configuración | Listo | Confirmar horario y feriados |
| Plantillas | Listo | Trae las aprobadas de Meta (4 Cubitt, 2 Casio, todas de marketing). Crear las de utilidad: aviso de envío y pedido recibido |
| Campañas | Listo | Plantillas. Tarifa de marketing: igual que Venezuela |
| Respuestas rápidas | Vacío | Textos de Panamá (las de Venezuela hablan de Cashea, MRW y Pago Móvil) |
| Encuestas | Listo | Se envían solas al cerrar un caso. Decidir si se quieren desde el primer día |
| Analítica | Listo | Se llena con el uso |
| Solicitudes, Entrega local | Funcionan a mano | Las automáticas dependen de Odoo |
| Pedidos, Analítica de almacén, TV | Sin datos | Odoo de Panamá |
| Catálogo | Sin datos | Shopify de Panamá (`cubitt.com.pa`, `casiostore.kenex.com.pa`) |
| Conocimiento | Parcial | Hay 3 documentos de Cubitt Panamá; de Casio Panamá, ninguno |
| Agente IA (Nova) | Apagada | Ver abajo |
| Instagram, chat web, chat links | No creados | Página «Cubitt Panamá» y «Casio Store Panama» en Meta |
| Tasa BCV, Cashea | No aplican | Ocultos |

## Odoo de Panamá

- El Odoo conectado (`rower.odoo.com`) es solo de Distribuidora Rower, Venezuela. Panamá está en `kenextrading.odoo.com` según el levantamiento: Odoo 16, seis compañías (Venezuela es Odoo 17). **Sin verificar: no tenemos acceso.**
- Hace falta: usuario de solo lectura con clave de API, nombre de la base, y qué compañía y almacén llevan los pedidos en línea.
- No es solo cambiar credenciales. `odooFromEnv()` es una sola conexión y la sincronización fija `"VE"`; almacén (0114), «Estado en WMS» y `logistics.dispatch` son de Rower. Primero se explora en lectura y después se estima.
- `order_queue` usa la llave `o:<id de Odoo>`: con dos Odoo los ids chocan. La llave y todo cruce por `odoo_id` deben incluir el país **antes** de sincronizar.

## Nova en Panamá (después)

No encender sin adaptarla: el prompt trata de Venezuela (español de Venezuela, Pago Móvil, Cashea, MRW, retiro en Boleíta, «hora de Venezuela») y hay un perfil de IA por país y marca que Panamá no tiene.

// Why WhatsApp did not deliver a message, in words an advisor can act on (Kenex, 10-dic-2026, PEN-15652: «No me deja
// contactarla, ni idea»). Meta returns the reason in the status webhook (meta-webhook stores it in
// messages.payload.delivery_error); the codes are Meta's: https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes/

export interface DeliveryError {
  code?: number | string | null;
  title?: string | null;
}

const MARKETING_LIMIT =
  'WhatsApp no entregó esta plantilla de marketing: limita cuántas recibe cada cliente. Para retomar el caso envía una plantilla de utilidad, o vuelve a intentarlo mañana.';

const REASONS: Record<string, string> = {
  '131049': MARKETING_LIMIT,
  '130472': 'WhatsApp no entregó esta plantilla de marketing: el número del cliente está en una prueba de Meta que las bloquea. Envía una plantilla de utilidad.',
  '131050': 'El cliente pidió no recibir mensajes de marketing de esta marca. Envía una plantilla de utilidad.',
  '131026': 'Este número no puede recibir el mensaje: no tiene WhatsApp, tiene la app desactualizada o no aceptó las condiciones de WhatsApp.',
  '131047': 'Pasaron más de 24 h desde el último mensaje del cliente: solo se puede enviar una plantilla aprobada.',
  '131056': 'Se enviaron demasiados mensajes seguidos a este cliente. Espera unos minutos y vuelve a intentarlo.',
  '131051': 'WhatsApp no admite este tipo de mensaje.',
  '132000': 'A la plantilla le faltan datos o le sobran. Revisa las variables y vuelve a enviarla.',
  '132001': 'La plantilla ya no existe o no está aprobada en WhatsApp.',
  '131053': 'No se pudo enviar el archivo. Revisa el formato y el tamaño.',
};

/** Plain-language reason for a failed delivery; null when there is nothing to explain. */
export function deliveryErrorText(err: DeliveryError | null | undefined): string | null {
  if (!err || (err.code == null && !err.title)) return null;
  const known = err.code != null ? REASONS[String(err.code)] : undefined;
  return known ?? `WhatsApp no entregó el mensaje${err.title ? `: ${err.title}` : ''}.`;
}

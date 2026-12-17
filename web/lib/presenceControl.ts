// PEN-15800 (0585): an administrator connects or disconnects an advisor. The database decides (admin_set_presence,
// permission equipo.presence); this only picks the button and the message.

export type StoredPresence = 'online' | 'away' | 'away_offline' | 'offline' | null | undefined;

/** «Conectar» when the person is away (by themselves or by an administrator), otherwise «Desconectar». */
export function presenceAction(st: StoredPresence): { to: 'online' | 'away'; label: 'Conectar' | 'Desconectar' } {
  return st === 'away' || st === 'away_offline' ? { to: 'online', label: 'Conectar' } : { to: 'away', label: 'Desconectar' };
}

/** Message after the change. `result` is what the database left: connecting someone without Kenex open gives offline. */
export function presenceResultText(name: string, result: 'online' | 'away' | 'offline'): string {
  if (result === 'away') return `Desconectaste a ${name}: no recibe conversaciones nuevas`;
  if (result === 'online') return `Conectaste a ${name}: vuelve a recibir conversaciones`;
  return `${name} no tiene Kenex abierto: quedará en línea cuando lo abra`;
}

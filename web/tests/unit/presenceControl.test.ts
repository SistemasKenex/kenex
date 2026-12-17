// PEN-15800: «Requiero desde el panel administrador poder conectar o desconectar a los asesores.»
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presenceAction, presenceResultText } from '../../lib/presenceControl';

test('an advisor who is online (or whose status is unknown) gets «Desconectar»', () => {
  assert.deepEqual(presenceAction('online'), { to: 'away', label: 'Desconectar' });
  assert.deepEqual(presenceAction('offline'), { to: 'away', label: 'Desconectar' });
  assert.deepEqual(presenceAction(null), { to: 'away', label: 'Desconectar' });
});

test('an advisor who is away (by themselves or by an administrator) gets «Conectar»', () => {
  assert.deepEqual(presenceAction('away'), { to: 'online', label: 'Conectar' });
  assert.deepEqual(presenceAction('away_offline'), { to: 'online', label: 'Conectar' });
});

test('the message says what happened, including someone without Kenex open', () => {
  assert.equal(presenceResultText('Sofía', 'away'), 'Desconectaste a Sofía: no recibe conversaciones nuevas');
  assert.equal(presenceResultText('Sofía', 'online'), 'Conectaste a Sofía: vuelve a recibir conversaciones');
  assert.equal(presenceResultText('Sofía', 'offline'), 'Sofía no tiene Kenex abierto: quedará en línea cuando lo abra');
});

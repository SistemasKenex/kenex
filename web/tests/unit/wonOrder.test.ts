import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closingOptions, needsOrder } from '../../lib/wonOrder';

const st = (vertical: string, key: string, kind: string, position: number) => ({ key, kind, position, pipeline: { vertical } });

test('a case that was not a sale closes in another funnel, never in Ventas nor in an open stage', () => {
  const out = closingOptions([
    st('garantias', 'closed_rejected', 'closed', 8), st('garantias', 'closed_approved', 'closed', 7), st('garantias', 'request', 'open', 1),
    st('ventas', 'won', 'won', 5), st('ventas', 'lost', 'lost', 6),
    st('pedidos', 'answered', 'closed', 4), st('pedidos', 'resolved', 'closed', 5), st('info', 'answered', 'closed', 2),
  ]);
  assert.deepEqual(out.map((s) => `${s.pipeline.vertical}:${s.key}`), ['info:answered', 'pedidos:resolved', 'garantias:closed_approved', 'garantias:closed_rejected']);
});

test('only the database hint opens the dialog', () => {
  assert.equal(needsOrder({ message: 'x', hint: 'order_required' }), true);
  assert.equal(needsOrder({ message: 'order_required' }), false);
  assert.equal(needsOrder(null), false);
});

// PEN-15880: an order still to be confirmed that Odoo cannot serve is shown apart, with what is short.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDraftYuca } from '../../lib/data/orders';

test('only a quotation with something short is an «Atascado por confirmar»', () => {
  assert.equal(isDraftYuca({ stage: 'draft', stock_blocked: false, stock_avail: 'Falta CT-COF9A' }), true);
  assert.equal(isDraftYuca({ stage: 'draft', stock_blocked: false, stock_avail: null }), false);
  assert.equal(isDraftYuca({ stage: 'draft', stock_blocked: false, stock_avail: 'Disponible' }), false);
  assert.equal(isDraftYuca({ stage: 'draft', stock_blocked: true, stock_avail: 'No disponible' }), false);
  assert.equal(isDraftYuca({ stage: 'preparing', stock_blocked: false, stock_avail: 'Falta CT-COF9A' }), false);
});

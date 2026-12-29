// 0616: the lead card of Panama takes its own phones and documents; Venezuela keeps its rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missingSource } from '../../lib/nav';
import { normalizeDoc, normalizePhone } from '../../lib/data/contacts';

test('phones by country', () => {
  for (const x of ['6860-5110', '+507 6860-5110', '50768605110', '00507 6860 5110']) assert.deepEqual(normalizePhone(x, 'PA'), { e164: '+50768605110', error: null });
  assert.equal(normalizePhone('+584141234567', 'PA').error, null); // a Venezuelan customer writing to Panama
  assert.ok(normalizePhone('+507 123', 'PA').error);
  assert.equal(normalizePhone('0414-1234567', 'VE').e164, '+584141234567');
  assert.ok(normalizePhone('0499-1234567', 'VE').error);
});

test('documents by country', () => {
  for (const x of ['8-123-4567', 'E-8-12345', 'PE-1-234']) assert.deepEqual(normalizeDoc(x, 'PA'), { doc: x, error: null });
  assert.ok(normalizeDoc('8/1', 'PA').error);
  assert.equal(normalizeDoc('V-12.345.678', 'VE').doc, 'V12345678');
  assert.ok(normalizeDoc('8-123-4567-XX', 'VE').error);
});

test('screens without their source say so only in Panama', () => {
  assert.equal(missingSource('pedidos', 'PA'), 'Odoo');
  assert.equal(missingSource('catalogo', 'PA'), 'Shopify');
  assert.equal(missingSource('inbox', 'PA'), null);
  assert.equal(missingSource('pedidos', 'VE'), null);
});

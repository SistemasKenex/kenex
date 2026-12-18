// PEN-15808: «Ventas por canal» only offered Hoy, 7 and 30 días, so Ventas could not see yesterday. The card now has
// shortcuts and a calendar; these pin the days each one covers, the title that says what is on screen, the rules for
// picked dates and what is remembered per user.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, periodTitle, rangeError, rangeFor, rangeLabel, todayIn } from '../../lib/period';
import { parsePeriodPref } from '../../lib/periodPref';

const TODAY = '2026-12-18';
const NONE = { from: '', to: '' };

test('today is the date in Caracas, not in UTC', () => {
  // 03:59 UTC on the 18th is still the 17th in Caracas (UTC−4); 04:00 UTC is midnight of the 18th
  assert.equal(todayIn('America/Caracas', new Date('2026-12-18T03:59:59Z')), '2026-12-17');
  assert.equal(todayIn('America/Caracas', new Date('2026-12-18T04:00:00Z')), '2026-12-18');
});

test('each shortcut covers its whole days, ending today', () => {
  assert.deepEqual(rangeFor('hoy', TODAY, NONE), { from: '2026-12-18', to: '2026-12-18' });
  assert.deepEqual(rangeFor('ayer', TODAY, NONE), { from: '2026-12-17', to: '2026-12-17' });
  assert.deepEqual(rangeFor('7', TODAY, NONE), { from: '2026-12-12', to: '2026-12-18' });
  assert.deepEqual(rangeFor('30', TODAY, NONE), { from: '2026-11-19', to: '2026-12-18' });
  assert.deepEqual(rangeFor('mes', TODAY, NONE), { from: '2026-12-01', to: '2026-12-18' });
  assert.deepEqual(rangeFor('mes_ant', TODAY, NONE), { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(rangeFor('custom', TODAY, { from: '2026-12-01', to: '2026-12-05' }), { from: '2026-12-01', to: '2026-12-05' });
});

test('«Ayer» and «Mes pasado» cross month and year boundaries', () => {
  assert.deepEqual(rangeFor('ayer', '2027-01-01', NONE), { from: '2026-12-31', to: '2026-12-31' });
  assert.deepEqual(rangeFor('mes_ant', '2027-01-10', NONE), { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(rangeFor('mes_ant', '2027-03-31', NONE), { from: '2027-02-01', to: '2027-02-28' });
});

test('the title always says which days are on screen', () => {
  assert.equal(periodTitle('ayer', rangeFor('ayer', TODAY, NONE), TODAY), 'Ayer · 17 dic');
  assert.equal(periodTitle('hoy', rangeFor('hoy', TODAY, NONE), TODAY), 'Hoy · 18 dic');
  assert.equal(periodTitle('7', rangeFor('7', TODAY, NONE), TODAY), 'Últimos 7 días · 12 – 18 dic');
  assert.equal(periodTitle('30', rangeFor('30', TODAY, NONE), TODAY), 'Últimos 30 días · 19 nov – 18 dic');
  assert.equal(periodTitle('mes', rangeFor('mes', TODAY, NONE), TODAY), 'Este mes · 1 – 18 dic');
  assert.equal(periodTitle('mes_ant', rangeFor('mes_ant', TODAY, NONE), TODAY), 'Mes pasado · 1 – 30 nov');
  assert.equal(periodTitle('custom', { from: '2026-12-10', to: '2026-12-10' }, TODAY), '10 dic');
  assert.equal(periodTitle('custom', { from: '2026-11-28', to: '2026-12-03' }, TODAY), '28 nov – 3 dic');
  assert.equal(rangeLabel({ from: '2026-12-28', to: '2027-01-03' }, '2027-01-05'), '28 dic 2026 – 3 ene');
});

test('picked dates: both needed, in order, not in the future, within the 90 days kept', () => {
  const oldest = addDays(TODAY, -89);
  assert.equal(oldest, '2026-09-20');
  assert.equal(rangeError({ from: '2026-12-01', to: '2026-12-05' }, TODAY, oldest), null);
  assert.equal(rangeError({ from: oldest, to: TODAY }, TODAY, oldest), null);
  assert.equal(rangeError({ from: '2026-12-01', to: '' }, TODAY, oldest), 'Elige las dos fechas: desde y hasta.');
  assert.equal(rangeError({ from: '2026-12-05', to: '2026-12-01' }, TODAY, oldest), 'La fecha «desde» tiene que ser igual o anterior a «hasta».');
  assert.equal(rangeError({ from: '2026-12-01', to: '2026-12-19' }, TODAY, oldest), 'La fecha «hasta» no puede ser posterior a hoy.');
  assert.equal(rangeError({ from: '2026-09-19', to: TODAY }, TODAY, oldest), 'Solo se pueden ver los últimos 90 días: desde el 20 sep.');
});

test('the remembered period: shortcuts by name, picked dates as they are, anything else falls back', () => {
  const keys = ['hoy', 'ayer', '7', '30', 'mes', 'mes_ant', 'custom'] as const;
  assert.deepEqual(parsePeriodPref(null, keys, 'hoy'), { key: 'hoy', from: '', to: '' });
  assert.deepEqual(parsePeriodPref('{"key":"ayer"}', keys, 'hoy'), { key: 'ayer', from: '', to: '' });
  assert.deepEqual(parsePeriodPref('{"key":"custom","from":"2026-12-01","to":"2026-12-05"}', keys, 'hoy'), {
    key: 'custom',
    from: '2026-12-01',
    to: '2026-12-05',
  });
  assert.deepEqual(parsePeriodPref('{"key":"custom","from":"ayer"}', keys, 'hoy'), { key: 'hoy', from: '', to: '' });
  assert.deepEqual(parsePeriodPref('{"key":"90"}', keys, 'hoy'), { key: 'hoy', from: '', to: '' });
  assert.deepEqual(parsePeriodPref('not json', keys, 'hoy'), { key: 'hoy', from: '', to: '' });
});

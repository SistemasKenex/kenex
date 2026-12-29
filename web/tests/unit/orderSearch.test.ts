// PEN-15802: on the «Atascados» tab, typing in the search box looked in every stage and listed cancelled orders (S77767),
// so the team read them as Atascados still pending. A search now stays in the open tab unless «Todas las etapas» is chosen,
// and the note, the count and the empty state say in plain words what is being shown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isClosedInSearch, searchEmpty, searchNote, searchStage, searchToggleLabel } from '../../lib/orderSearch';

const YUCAS = 'Atascados (sin stock)';

test('a search stays in the open tab by default', () => {
  assert.equal(searchStage('yucas', 'S777', 'tab'), 'yucas');
  assert.equal(searchStage('pending', 'maria', 'tab'), 'pending');
});

test('«Todas las etapas» looks in every stage only while there is a search', () => {
  assert.equal(searchStage('yucas', 'S777', 'all'), 'all');
  assert.equal(searchStage('yucas', '   ', 'all'), 'yucas');
  assert.equal(searchStage('cancelled', '', 'all'), 'cancelled');
});

test('the note says where the search looks and how many orders match', () => {
  assert.equal(searchNote('S777', 'tab', YUCAS, null), 'Buscando «S777» solo en «Atascados (sin stock)»…');
  assert.equal(searchNote('S777', 'tab', YUCAS, 1), '1 pedido de «Atascados (sin stock)» coincide con «S777».');
  assert.equal(searchNote(' S777 ', 'tab', YUCAS, 3), '3 pedidos de «Atascados (sin stock)» coinciden con «S777».');
  assert.equal(
    searchNote('S777', 'all', YUCAS, 2),
    '2 pedidos coinciden con «S777» en todas las etapas, también enviados y cancelados. La columna Etapa dice dónde está cada uno.',
  );
  assert.equal(searchNote('S777', 'all', YUCAS, null), 'Buscando «S777» en todas las etapas…');
});

test('the switch names the place it moves the search to', () => {
  assert.equal(searchToggleLabel('tab', YUCAS), 'Buscar en todas las etapas');
  assert.equal(searchToggleLabel('all', YUCAS), 'Buscar solo en «Atascados (sin stock)»');
});

test('the empty state of a tab search points to the other stages', () => {
  assert.deepEqual(searchEmpty('S777', 'tab', YUCAS), {
    title: 'Ningún pedido de «Atascados (sin stock)» coincide con «S777»',
    body: 'Puede estar en otra etapa, por ejemplo ya enviado o cancelado. Búscalo en todas las etapas.',
  });
  assert.equal(searchEmpty('S777', 'all', YUCAS).title, 'Ningún pedido coincide con «S777» en ninguna etapa');
});

test('cancelled and returned orders are told apart only in an all-stages search', () => {
  assert.equal(isClosedInSearch('cancelled', 'all'), true);
  assert.equal(isClosedInSearch('returned', 'all'), true);
  assert.equal(isClosedInSearch('draft', 'all'), false);
  assert.equal(isClosedInSearch('cancelled', 'tab'), false);
});

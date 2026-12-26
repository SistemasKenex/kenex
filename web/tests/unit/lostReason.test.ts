import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOther, lostReasonReady, otherComment, withComment } from '../../lib/lostReason';

test('a reason has to be chosen', () => {
  assert.equal(lostReasonReady(''), null);
  assert.equal(lostReasonReady('Precio'), 'Precio');
});

test('«Otro» needs a comment', () => {
  assert.equal(lostReasonReady('Otro'), null);
  assert.equal(lostReasonReady('Otro:   '), null);
  assert.equal(lostReasonReady(withComment('se  mudó ')), 'Otro: se mudó');
  assert.equal(isOther('Otro: se mudó'), true);
  assert.equal(otherComment(withComment('con espacio ')), 'con espacio ');
});

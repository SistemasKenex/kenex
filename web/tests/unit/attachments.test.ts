import test from 'node:test';
import assert from 'node:assert/strict';
import { attachmentProblem, fileKindOf, MAX_ATTACHMENTS, planAttachments, readyLabel } from '../../lib/attachments';

const file = (type: string, size = 1000, name = 'f') => ({ type, size, name });
const MB = 1048576;

test('kinds: images, MP4 and office documents', () => {
  assert.equal(fileKindOf(file('image/heic')), 'image');
  assert.equal(fileKindOf(file('video/mp4')), 'video');
  assert.equal(fileKindOf(file('application/pdf')), 'document');
  assert.equal(fileKindOf(file('application/zip')), null);
});

test('documents and videos only by WhatsApp and under its limits', () => {
  assert.equal(attachmentProblem(file('application/pdf', 25 * MB), 'whatsapp'), null);
  assert.match(attachmentProblem(file('application/pdf', 25 * MB + 1), 'whatsapp')!, /25 MB/);
  assert.match(attachmentProblem(file('video/mp4', 17 * MB), 'whatsapp')!, /16 MB/);
  assert.match(attachmentProblem(file('application/pdf'), 'instagram')!, /solo se envían por WhatsApp/);
  assert.equal(attachmentProblem(file('image/png', 90 * MB), 'instagram'), null); // images are compressed first
});

test('several images keep their order; what cannot go is explained once', () => {
  const picked = [file('image/png', 1, 'a'), file('application/zip'), file('image/jpeg', 1, 'b'), file('application/zip')];
  const p = planAttachments(picked, 0, 'webchat');
  assert.deepEqual(p.accepted.map((f) => f.name), ['a', 'b']);
  assert.equal(p.problems.length, 1);
});

test('the limit counts what is already attached', () => {
  const p = planAttachments(Array.from({ length: 5 }, (_, i) => file('image/png', 1, String(i))), MAX_ATTACHMENTS - 2, 'whatsapp');
  assert.deepEqual(p.accepted.map((f) => f.name), ['0', '1']);
  assert.deepEqual(p.problems, ['Puedes enviar hasta 10 archivos a la vez: 3 quedaron por fuera.']);
  assert.match(planAttachments([file('image/png')], MAX_ATTACHMENTS, 'whatsapp').problems[0], /uno quedó por fuera/);
});

test('ready label', () => {
  assert.equal(readyLabel(['image']), 'Imagen lista');
  assert.equal(readyLabel(['image', 'image', 'image']), '3 imágenes listas');
  assert.equal(readyLabel(['image', 'document']), '2 archivos listos');
});

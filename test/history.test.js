const test = require('node:test');
const assert = require('node:assert/strict');
const { ConversionHistory } = require('../out/history');

const before = { text: 'NOP\nLABEL "pick"\nEND', dialect: 'rc5', assumed: true };
const after = { text: 'NOP\nL1\nEND', dialect: 'rc4', useDefault: true };
const edit = { start: 4, end: 16, newText: 'L1' };

test('reverse an untouched conversion while preserving both ends of the job', () => {
  const history = new ConversionHistory();
  history.record(before, after, edit);
  assert.deepEqual(history.reverse(after.text, 'rc4'), { start: 4, end: 6, newText: 'LABEL "pick"' });
  assert.equal(history.reverse(after.text + '\n', 'rc4'), undefined);
  assert.equal(history.reverse(after.text, 'rc5'), undefined);
  assert.equal(history.restore('undo', before.text), before);
  assert.equal(history.restore('redo', after.text), after);
});

test('undo only follows exact conversion transitions across intervening edits', () => {
  const history = new ConversionHistory();
  history.record(before, after, edit);
  history.edited();
  assert.equal(history.restore('undo', before.text), undefined);
  assert.equal(history.restore('undo', after.text), undefined);
  assert.equal(history.restore('undo', before.text), before);
  history.edited();
  assert.equal(history.restore('redo', after.text), undefined);
});

test('consecutive switches undo and redo in order', () => {
  const history = new ConversionHistory();
  history.record(before, after, edit);
  history.record(after, before, history.reverse(after.text, 'rc4'));
  assert.equal(history.restore('undo', after.text), after);
  assert.equal(history.restore('undo', before.text), before);
  assert.equal(history.restore('redo', after.text), after);
  assert.equal(history.restore('redo', before.text), before);
});

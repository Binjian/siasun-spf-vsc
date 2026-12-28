const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const media = file => fs.readFileSync(path.join(__dirname, '../media', file), 'utf8');
const modes = ['general', 'generic', 'template', 'analysis'];

// Run the bundled renderer with the IDs and tab order from its actual markup.
function webview() {
  const messages = [];
  const node = () => ({
    classList: { toggle() {} }, append() {}, replaceChildren() {}, focus() {},
    setAttribute(name, value) { this[name] = value; },
    addEventListener(name, handler) { this['on' + name] = handler; },
    click() { if (!this.disabled) this.onclick(); },
    requestSubmit() { this.onsubmit({ preventDefault() {} }); },
  });
  const elements = {}, tabs = [];
  for (const [tag, id] of media('sidebar.html').matchAll(/<[^>]+\bid="([\w-]+)"[^>]*>/g)) {
    const el = elements[id] = node();
    if (tag.includes('role="tab"')) {
      el.id = id;
      el.dataset = { mode: tag.match(/data-mode="(\w+)"/)[1] };
      tabs.push(el);
    }
  }
  elements.prompt.maxLength = 32000;
  const window = node();
  vm.runInNewContext(media('sidebar.js'), {
    window,
    document: {
      documentElement: {}, getElementById: id => elements[id], createElement: node,
      querySelectorAll: selector => selector === '[role="tab"]' ? tabs : [],
    },
    acquireVsCodeApi: () => ({ postMessage: data => messages.push(structuredClone(data)) }),
  });
  const receive = data => window.onmessage({ data });
  const render = (mode, overrides) => receive({
    type: 'state', trusted: true, personal: true, account: { userId: 'test', limits: {}, capabilities: [] },
    mode, modes: modes.map(id => ({ id })), dialect: 'rc5', turns: [], busy: false, busyModes: [], ...overrides,
  });
  return { elements, tabs, messages, render, receive };
}

test('four tabs allow offline previews and keyboard navigation skips unavailable modes', () => {
  const { elements, tabs, messages, render } = webview();
  render('general', { trusted: false, account: undefined, modes: [], language: 'zh-CN' });
  assert.equal(elements.tabs.hidden, false);
  assert.deepEqual(tabs.map(tab => tab.dataset.mode), modes);
  assert.deepEqual(tabs.map(tab => tab.textContent), ['知识库', '通用编程', '模板编程', '程序解析']);
  tabs[3].click();
  assert.equal(tabs[3]['aria-selected'], 'true');
  assert.ok(elements.controls.hidden && elements.send.disabled);
  assert.deepEqual(messages.map(m => m.action), ['ready']);

  render('general', { modes: [{ id: 'general' }, { id: 'analysis' }] });
  assert.deepEqual(tabs.map(tab => tab.disabled), [false, true, true, false]);
  assert.deepEqual(tabs.map(tab => tab.tabIndex), [0, -1, -1, -1]);
  tabs[0].onkeydown({ key: 'ArrowRight', preventDefault() {} });
  assert.deepEqual(messages.at(-1), { action: 'mode', mode: 'analysis' });
  render('analysis');
  assert.ok(elements.prompt.hidden && !elements.send.disabled);
  assert.equal(elements.sendLabel.textContent, 'Analyze source');
});

test('Ask once stays visible on legacy and pre-connect views, then follows account capabilities', () => {
  const { elements, render } = webview();
  const url = 'https://example.invalid/vscode/v1';
  render('general', { url: 'https://example.invalid', personal: false, account: undefined });
  assert.equal(elements.ask.hidden, false);
  render('general', { url, account: undefined });
  assert.equal(elements.ask.hidden, false);
  render('general', { url });
  assert.equal(elements.ask.hidden, true);
  assert.equal(elements.draft.hidden, false);
  render('general', { url, account: { userId: 'test', limits: {}, capabilities: ['ask'] } });
  assert.equal(elements.ask.hidden, false);
});

test('drafts and controller choices stay in their own tabs until success or account reset', () => {
  const { elements, render, receive, messages, tabs } = webview();
  const { prompt, dialect, compose } = elements;
  render('general');
  prompt.value = 'Question';
  prompt.oninput();
  dialect.value = 'rc4';
  dialect.onchange();
  render('generic');
  assert.equal(prompt.value, '');
  assert.equal(dialect.value, 'rc5');
  prompt.value = 'Draft a loop';
  prompt.oninput();
  render('general');
  assert.equal(prompt.value, 'Question');
  assert.equal(dialect.value, 'rc4');
  const shortcut = { key: 'Enter', ctrlKey: true, preventDefault() {} };
  prompt.onkeydown({ ...shortcut, isComposing: true });
  assert.equal(messages.length, 1);
  prompt.onkeydown(shortcut);
  compose.requestSubmit();
  assert.equal(messages.length, 2); // ready and a single send
  assert.deepEqual(messages.at(-1), { action: 'send', tab: 'general', dialect: 'rc4', prompt: 'Question' });
  render('general', { busy: true });
  assert.ok(tabs.every(tab => tab.disabled));
  receive({ type: 'submitted', mode: 'general', prompt: 'Question', dialect: 'rc4' });
  assert.ok(!tabs[1].disabled && !elements.stop.hidden);
  render('generic', { busyModes: ['general'] });
  assert.equal(tabs[0]['aria-busy'], 'true');
  receive({ type: 'settled', mode: 'general', clearPrompt: true });
  assert.equal(tabs[0]['aria-busy'], 'false');
  assert.equal(prompt.value, 'Draft a loop');
  render('general', { busyModes: ['generic'] });
  assert.equal(prompt.value, '');
  receive({ type: 'settled', mode: 'generic', clearPrompt: false });
  render('generic', { error: 'Request cancelled.' });
  assert.equal(prompt.value, 'Draft a loop');
  render('general', { account: undefined, modes: [] });
  render('generic');
  assert.equal(prompt.value, '');
});

test('a failed background send keeps its draft and a waiting template keeps its category action', () => {
  const { elements, messages, receive, render } = webview();
  const { prompt, dialect, send, sendLabel } = elements;
  render('generic');
  prompt.value = '   ';
  prompt.oninput();
  assert.ok(send.disabled);
  prompt.value = 'Count to three';
  prompt.oninput();
  const shortcut = { key: 'Enter', ctrlKey: true, preventDefault() {} };
  prompt.onkeydown({ ...shortcut, isComposing: true });
  assert.equal(messages.length, 1);
  prompt.onkeydown(shortcut);
  assert.equal(messages.at(-1).action, 'send');
  const pending = {
    dialect: 'rc4', turns: [{ prompt: 'Template', status: 'AwaitingSelection', dialect: 'rc4',
      text: 'Pick one', programs: [], sources: [] }],
  };
  render('template', { ...pending, busyModes: ['generic'] });
  receive({ type: 'settled', mode: 'generic', clearPrompt: false });
  assert.ok(prompt.hidden && dialect.disabled && !send.disabled);
  assert.equal(sendLabel.textContent, 'Choose category');
  render('generic', { error: 'Request cancelled.' });
  assert.equal(prompt.value, 'Count to three');
  assert.equal(elements.error.textContent, 'Request cancelled.');
  render('template', pending);
  assert.ok(elements.error.hidden);
  assert.equal(dialect.value, 'rc4');
  assert.equal(sendLabel.textContent, 'Choose category');
});

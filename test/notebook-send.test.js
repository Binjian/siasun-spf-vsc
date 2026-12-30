const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');

const vscode = {
  commands: {}, window: {}, workspace: {},
  WorkspaceEdit: Map, NotebookCellKind: { Code: 2 },
  NotebookEdit: { insertCells: (index, cells) => ({ index, cells }) },
  NotebookCellData: class {
    constructor(kind, value, languageId) { Object.assign(this, { kind, value, languageId }); }
  },
  NotebookRange: class {
    constructor(start, end) { Object.assign(this, { start, end }); }
  },
};
const load = Module._load;
let registerNotebookSend;
try {
  Module._load = function (id, ...args) {
    return id === 'vscode' ? vscode : load.call(this, id, ...args);
  };
  ({ registerNotebookSend } = require('../out/notebookSend'));
} finally {
  Module._load = load;
}

function setup(dialect = 'rc5', isEmpty = false) {
  const sessions = new Map();
  const state = { sessions, dialect, ran: [], choice: 'Append and run' };
  for (const target of ['rc4', 'rc5', 'rc5']) {
    const book = { uri: target + '-' + sessions.size, cellCount: 1, cellAt: () => state.cell };
    sessions.set(book, { book, dialect: target, run: cells => state.ran.push(...cells) });
  }
  const selection = { isEmpty };
  state.doc = {
    uri: { scheme: 'file' }, version: 1, languageId: 'siasun-spf',
    getText: range => range === selection ? 'I[1] = 2' : 'NOP\nSET I1 3\nEND',
  };
  vscode.commands.registerCommand = (id, cb) => {
    assert.equal(id, 'siasunSpf.sendToNotebook');
    state.send = cb;
  };
  vscode.window.activeTextEditor = { document: state.doc, selection };
  vscode.window.showQuickPick = (items, { title }) => {
    state.title = title;
    state.options = items.map(item => item.label);
    const choice = items.findLast(item => item.description === state.choice);
    state.onPick?.(choice);
    return choice;
  };
  vscode.workspace.isTrusted = true;
  vscode.workspace.asRelativePath = uri => uri;
  vscode.workspace.applyEdit = edit => {
    const [[uri, [{ index, cells: [data] }]]] = edit;
    const book = [...sessions.keys()].find(item => item.uri === uri);
    assert.equal(index, book.cellCount);
    book.cellCount++;
    state.inserted = { uri, ...data };
    state.cell = { index, document: { version: 1, getText: () => data.value } };
    return true;
  };
  vscode.window.showNotebookDocument = book => {
    state.onShow?.(book);
    return { revealRange: range => { state.range = [range.start, range.end]; } };
  };
  registerNotebookSend({ subscriptions: [] }, { sessions }, async () => state.dialect);
  return state;
}

test('send only the selection to the chosen matching notebook and run the new cell', async () => {
  const state = setup();
  await state.send();
  assert.equal(state.title, 'Send selection to RC5');
  assert.deepEqual(state.options, ['rc5-1', 'rc5-1', 'rc5-2', 'rc5-2']);
  assert.deepEqual(state.inserted, { uri: 'rc5-2', kind: 2, languageId: 'spf', value: 'I[1] = 2' });
  assert.deepEqual(state.range, [1, 2]);
  assert.deepEqual(state.ran, [state.cell]);
});

test('empty selection sends a complete RC4 program for review without execution', async () => {
  const state = setup('rc4', true);
  state.choice = 'Append for review';
  await state.send();
  assert.equal(state.title, 'Send source to RC4');
  assert.equal(state.inserted.uri, 'rc4-0');
  assert.equal(state.inserted.value, '%%program\nNOP\nSET I1 3\nEND');
  assert.deepEqual(state.ran, []);
});

test('cancel or change the source, dialect, trust or session in the picker without appending', async () => {
  for (const change of [
    state => { state.choice = undefined; },
    state => { state.onPick = () => state.doc.version++; },
    state => { state.onPick = () => { state.dialect = 'rc4'; }; },
    state => { state.onPick = () => { vscode.workspace.isTrusted = false; }; },
    state => { state.onPick = ({ session }) => state.sessions.set(session.book, { ...session }); },
  ]) {
    const state = setup();
    change(state);
    await state.send();
    assert.equal(state.inserted, undefined);
    assert.deepEqual(state.ran, []);
  }
});

test('a missing RC4 session cannot fall back to RC5', async () => {
  const state = setup('rc4', true);
  state.sessions.delete(state.sessions.keys().next().value);
  await assert.rejects(state.send(), /RC4 kernel/);
  assert.equal(state.inserted, undefined);
});

test('a replaced session after insertion cannot run the appended cell', async () => {
  const state = setup();
  state.onShow = book => state.sessions.set(book, { ...state.sessions.get(book) });
  await state.send();
  assert.ok(state.inserted);
  assert.deepEqual(state.ran, []);
});

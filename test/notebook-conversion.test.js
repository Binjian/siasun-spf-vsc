const assert = require('node:assert/strict');
const test = require('node:test');
const { sourceToCell, notebookToSource, registerNotebookConversion } = require('../out/notebookConversion');
const { savedDialect } = require('../out/notebookKernel');

const native = 'siasun-spf';
const plus = 'siasun-spf-plus';

function editor(target) {
  const commands = new Map();
  const state = {
    books: [], drafts: [], messages: [], confirm: false,
    toNotebook: doc => commands.get('siasunSpf.toNotebook')(doc),
    fromNotebook: book => commands.get('siasunSpf.fromNotebook')(book),
  };
  const vscode = {
    NotebookCellKind: { Markup: 1, Code: 2 },
    NotebookData: class { constructor(cells) { this.cells = cells; } },
    NotebookCellData: class {
      constructor(kind, value, languageId) { Object.assign(this, { kind, value, languageId }); }
    },
    commands: { registerCommand: (id, cb) => commands.set(id, cb) },
    window: {
      showNotebookDocument(book, options) {
        assert.equal(options.preview, false);
        this.activeNotebookEditor = { notebook: book };
      },
      showWarningMessage(message, options, choice) {
        state.messages.push(message);
        state.onWarning?.();
        if (state.confirm && options?.modal) return choice;
      },
    },
    workspace: {
      isTrusted: false, textDocuments: [], notebookDocuments: state.books,
      openNotebookDocument(notebookType, data) {
        const book = {
          notebookType, metadata: data.metadata, version: 1, cells: data.cells, uri: 'untitled:book-' + state.books.length,
          getCells() {
            return this.cells.map(({ kind, value, languageId, tags }, index) => ({
              index, kind, metadata: { metadata: { tags } }, document: document(value, languageId),
            }));
          },
        };
        state.books.push(book);
        return book;
      },
    },
  };
  registerNotebookConversion(vscode, { subscriptions: [] }, () => target, book => savedDialect(book.metadata),
    async (dialect, content, languageId = native) => { state.drafts.push({ dialect, content, languageId }); });
  state.window = vscode.window;
  state.workspace = vscode.workspace;
  return state;
}

function document(source, languageId = native) {
  return { languageId, uri: { scheme: 'file', path: '/private/path' }, getText: () => source };
}
const code = (value, languageId = 'spf', tags) => ({ kind: 2, value, languageId, tags });

for (const target of ['rc4', 'rc5']) {
  const instruction = target === 'rc4' ? 'SET I1 3' : 'I[1] = 3';
  const reg = target === 'rc4' ? 'I1' : 'I[1]';
  const host = [
    'HOST PYTHON twice(x: INT) -> INT', '    return x * 2', 'ENDHOST',
    'HOST RUST twice_rust(x: INT) -> INT', '    x * 2', 'ENDHOST',
    'HOST C twice_c(x: INT) -> INT', '    return x * 2;', 'ENDHOST',
    'HOST CPP twice_cpp(x: INT) -> INT', '    return x * 2;', 'ENDHOST',
    reg + ' = twice(2)',
  ].join('\r\n');
  const sdk = 'IMPORT LIBRARY geometry\r\n' + reg + ' = geometry.twice(3)';
  for (const [name, languageId, content, prefix] of [
    ['fragment', native, '  ' + instruction + '\r\n// 🤖 工位\r\n', ''],
    ['program', native, 'NOP\n' + instruction + '\nEND\n', '%%program\n'],
    ['job', native, '\uFEFF#JOB\r\nCOMMENT = 🤖\r\n#INST\r\nNOP\r\n' + instruction + '\r\nEND\r\n#PARAM\r\n', '%%program\r\n'],
    ['plus', plus, reg + ' = 4', '%%plus\n'],
    ['hosts', plus, host, '%%plus --hosted\r\n'],
    ['libraries', plus, sdk, '%%plus --libraries\r\n'],
    ['combined', plus, sdk + '\r\n' + host, '%%plus --hosted --libraries\r\n'],
  ]) {
    test(target + ' ' + name + ' round-trips without execution, output, grants or file paths', async () => {
      const client = editor(target);
      client.window.activeTextEditor = { document: document(content, languageId) };
      await client.toNotebook();
      const [book] = client.books;
      assert.equal(book.notebookType, 'jupyter-notebook');
      assert.deepEqual(book.metadata, { metadata: { kernelspec: {
        name: 'siasun-spf-' + target, display_name: 'SIASUN SPF ' + target.toUpperCase(), language: 'spf',
      } } });
      assert.deepEqual(book.cells.map(cell => ({ ...cell })), [{ kind: 2, value: prefix + content, languageId: 'spf' }]);
      await client.fromNotebook();
      assert.deepEqual(client.drafts, [{ dialect: target, languageId, content }]);
      assert.deepEqual(client.messages, []);
    });
  }

  for (const link of ['static', 'dynamic']) {
    test(target + ' ' + link + ' does not silently discard scratch registers and linkage', async () => {
      const client = editor(target);
      await client.toNotebook(document(sdk, plus));
      const [book] = client.books;
      book.cells = [code('%%plus --scratch 80,81 --libraries --link ' + link + '\r\n' + sdk)];
      await client.fromNotebook(book);
      assert.match(client.messages[0], /--scratch.*--link/);
      assert.deepEqual(client.drafts, []);
      client.confirm = true;
      await client.fromNotebook(book);
      assert.deepEqual(client.drafts, [{ dialect: target, languageId: plus, content: sdk }]);
    });
  }
}

test('SPF+ flags only reflect declarations outside comments and guest code', () => {
  const source = '// HOST CPP\nHOST C foo(x: INT) -> INT\n    return x\n        % 3;\nENDHOST\n// IMPORT LIBRARY other';
  assert.equal(sourceToCell(source, plus), '%%plus --hosted\n' + source);
  assert.equal(sourceToCell('// NOP\n// END', native), '// NOP\n// END');
  for (const invalid of ['', ' %reset', '\n%%job foo\nSET I1 1', 'IMPORT LIBRARY sdk', 'HOST C f()']) {
    assert.throws(() => sourceToCell(invalid, native));
  }
});

test('multiple fragments require confirmation and open separately in notebook order', async () => {
  const client = editor('rc4');
  await client.toNotebook(document('SET I1 0'));
  const [book] = client.books;
  book.cells = [code('SET I1 0\n'), { kind: 1, languageId: 'markdown', value: 'text' }, code(' '), code('INC I1')];
  await client.fromNotebook();
  assert.match(client.messages[0], /2 separate/);
  assert.deepEqual(client.drafts, []);
  client.confirm = true;
  client.onWarning = () => { book.version++; };
  await client.fromNotebook();
  assert.match(client.messages.at(-1), /changed/);
  assert.deepEqual(client.drafts, []);
  client.onWarning = undefined;
  await client.fromNotebook();
  assert.deepEqual(client.drafts.map(draft => draft.content), ['SET I1 0\n', 'INC I1']);
});

test('menu URIs identify the requested open document without modifying other editors', async () => {
  const client = editor('rc4');
  const doc = document('SET I1 1');
  doc.uri = { scheme: 'file', toString: () => 'file:///one.spf' };
  client.workspace.textDocuments.push(doc);
  client.window.activeTextEditor = { document: document('SET I1 2') };
  await client.toNotebook(doc.uri);
  await client.toNotebook();
  await client.fromNotebook({ toString: () => 'untitled:book-0' });
  assert.deepEqual(client.drafts, [{ dialect: 'rc4', languageId: native, content: 'SET I1 1' }]);
});

test('unsupported or mixed cells reject the entire conversion before opening any drafts', async () => {
  const client = editor('rc5');
  client.confirm = true;
  await client.toNotebook(document('I[1] = 0'));
  const [book] = client.books;
  for (const cell of [
    code('print(1)', 'python'), code('I[1] = 2', 'spf', ['spf-example']),
    code('%%plus\nI[1] = 1'), code('%%compile\nI[1] = 1'), code('%%check\nNOP\nEND'),
    code('%%job test.spf\nI[1] = 2'), code('%reset'), code('%%generate\nmove'), code('%%program\nNOP\n%trace\nEND'),
    code('I[1] = 1\n %assert I[1] == 1'), code('NOP\nEND'), code('%%program'), code('%%program --force\nNOP\nEND'),
  ]) {
    book.cells = [code('I[1] = 0'), cell];
    const count = client.messages.length;
    await client.fromNotebook(book);
    assert.equal(client.messages.length, count + 1, cell.value);
    assert.deepEqual(client.drafts, [], cell.value);
  }
  assert.match(client.messages.at(-1), /Cell 2/);
});

test('unknown, contradictory or incomplete SPF+ directives are never copied', () => {
  for (const source of [
    '%%plus\nIMPORT LIBRARY sdk', '%%plus --hosted\nI1 = 1', '%%plus --libraries\nI1 = 1',
    '%%plus --scratch 1,q\nI1 = 1', '%%plus --link dynamic\nI1 = 1', '%%plus --unknown\nI1 = 1',
    '%%plus --hosted --hosted\nHOST PYTHON foo()', '%%plus\n%trace',
  ]) {
    assert.throws(() => notebookToSource([{ languageId: 'spf', source, index: 2 }]), /Cell 3/);
  }
});

test('missing editors, unsupported language, foreign kernel and empty notebook give actionable warnings', async () => {
  const client = editor('rc4');
  await client.toNotebook();
  await client.fromNotebook();
  await client.toNotebook(document('print(1)', 'python'));
  assert.equal(client.books.length, 0);
  await client.toNotebook(document('SET I1 1'));
  const [book] = client.books;
  book.cells = [];
  await client.fromNotebook(book);
  assert.match(client.messages.at(-1), /No non-empty/);
  book.metadata.metadata.kernelspec.name = 'python3';
  await client.fromNotebook(book);
  assert.match(client.messages.at(-1), /RC4 or RC5/);
  assert.equal(client.messages.length, 5);
  assert.deepEqual(client.drafts, []);
});

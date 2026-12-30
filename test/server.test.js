const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createProtocolConnection, InsertTextFormat, TextDocumentSyncKind } = require('vscode-languageserver/node');
const { TextDocument } = require('vscode-languageserver-textdocument');

function launch(t) {
  if (!process.argv.includes('--standalone')) {
    return spawn(process.execPath, [require.resolve('../out/server'), '--stdio'], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
  }
  // Exercise the exact distribution binary away from node_modules and the WASM files.
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'spf-standalone-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const name = process.platform === 'win32' ? 'siasun-spf-lsp.exe' : 'siasun-spf-lsp';
  const binary = path.join(cwd, name);
  fs.copyFileSync(path.join(__dirname, '../dist', name), binary);
  const options = { cwd, env: { ...process.env, PATH: '', NODE_PATH: '' } };
  const run = flag => execFileSync(binary, [flag], { ...options, encoding: 'utf8', timeout: 5000 });
  assert.equal(run('--version').trim(), 'siasun-spf-lsp ' + require('../package.json').version);
  assert.match(run('--help'), /--stdio/);
  assert.match(run('--licenses'), /web-tree-sitter/);
  return spawn(binary, ['--stdio'], { ...options, stdio: ['pipe', 'pipe', 'inherit'] });
}

test('stdio server keeps settings, incremental edits and diagnostics scoped to each document', { timeout: 10000 }, async t => {
  const server = launch(t);
  const rpc = createProtocolConnection(server.stdout, server.stdin);
  t.after(() => {
    rpc.dispose();
    if (server.exitCode === null) server.kill();
  });
  const modern = 'untitled:counter.spf';
  const legacy = 'file:///jobs/legacy.spf';
  const settings = new Map([
    [modern, { dialect: 'rc5', diagnostics: true }],
    [legacy, { dialect: 'rc4', diagnostics: true }],
  ]);
  let rejectSettings = false;
  rpc.onRequest('workspace/configuration', ({ items }) => {
    if (rejectSettings) {
      rejectSettings = false;
      throw new Error('Settings temporarily unavailable');
    }
    return items.map(({ section, scopeUri }) => section === 'siasunSpf' ? settings.get(scopeUri) : null);
  });
  const published = new EventEmitter();
  rpc.onNotification('textDocument/publishDiagnostics', params => published.emit(params.uri, params));
  async function nextIssues(uri) {
    return (await once(published, uri, { signal: t.signal }))[0];
  }
  rpc.listen();
  const { capabilities } = await rpc.sendRequest('initialize', {
    processId: process.pid, rootUri: null, capabilities: {
      workspace: { configuration: true, workspaceEdit: { documentChanges: true } },
      textDocument: { rename: { prepareSupport: true } },
    },
  });
  assert.equal(capabilities.textDocumentSync.change, TextDocumentSyncKind.Incremental);
  assert.equal(capabilities.referencesProvider, true);
  assert.ok(capabilities.completionProvider.triggerCharacters.includes(' '));
  assert.ok(capabilities.signatureHelpProvider.triggerCharacters.includes('='));
  for (const trigger of ['(', ',']) assert.ok(capabilities.signatureHelpProvider.triggerCharacters.includes(trigger));
  assert.equal(capabilities.renameProvider.prepareProvider, true);
  for (const feature of ['completion', 'hover', 'definition', 'documentSymbol', 'documentFormatting', 'documentRangeFormatting']) {
    assert.ok(capabilities[feature + 'Provider'], feature);
  }
  await rpc.sendNotification('initialized', {});

  function open(uri, text) {
    const result = nextIssues(uri);
    void rpc.sendNotification('textDocument/didOpen', {
      textDocument: { uri, languageId: 'siasun-spf', version: 1, text },
    });
    return result;
  }
  const text = 'NOP\r\n// MOVJ 🤖\r\nI[1]=0\r\nGOTO "a🤖"\r\nEND';
  const [rc5, rc4] = await Promise.all([open(modern, text), open(legacy, 'NOP\nGOTO L10\nEND')]);
  assert.equal(rc5.diagnostics[0].source, 'SIASUN RC5');
  assert.equal(rc4.diagnostics[0].source, 'SIASUN RC4');
  assert.equal(rc5.diagnostics[0].code, 'label');
  assert.deepEqual(rc5.diagnostics[0].range, { start: { line: 3, character: 5 }, end: { line: 3, character: 10 } });

  const request = (method, params) => rpc.sendRequest('textDocument/' + method, {
    textDocument: { uri: modern }, ...params,
  });
  // Plain Eglot installations do not advertise snippet support.
  const items = await request('completion', { position: { line: 2, character: 0 } });
  const loop = items.find(item => item.label === 'FOR');
  assert.equal(loop.insertTextFormat, InsertTextFormat.PlainText);
  assert.match(loop.insertText, /^FOR I\[1\] = 1 I\[1\] <= 3 STEP 1/);
  assert.doesNotMatch(loop.insertText, /\$/);
  assert.equal(await request('hover', { position: { line: 1, character: 4 } }), null);
  const updated = nextIssues(modern);
  const insert = { line: 4, character: 0 };
  await rpc.sendNotification('textDocument/didChange', {
    textDocument: { uri: modern, version: 2 },
    contentChanges: [{ range: { start: insert, end: insert }, text: 'LABEL "a🤖"\r\n' }],
  });
  assert.deepEqual(await updated, { uri: modern, version: 2, diagnostics: [] });
  const locations = await request('definition', { position: { line: 3, character: 7 } });
  assert.equal(locations[0].range.start.line, 4);
  const position = { line: 3, character: 7 };
  const jumps = await request('references', { position, context: { includeDeclaration: false } });
  assert.deepEqual(jumps.map(l => l.range.start.line), [3]);
  assert.equal((await request('prepareRename', { position })).placeholder, 'a🤖');
  const edit = await request('rename', { position, newName: 'loop' });
  assert.deepEqual(edit.documentChanges[0].textDocument, { uri: modern, version: 2 });
  assert.deepEqual(edit.documentChanges[0].edits.map(e => e.newText), ['loop', 'loop']);

  settings.get(legacy).diagnostics = false;
  const cleared = nextIssues(legacy);
  await rpc.sendNotification('workspace/didChangeConfiguration', { settings: null });
  assert.deepEqual((await cleared).diagnostics, []);
  const options = { tabSize: 2, insertSpaces: true };
  const snapshot = { uri: modern, version: 2 };
  const prepare = params => rpc.sendRequest('siasunSpf/prepareDocument', { ...snapshot, ...params });
  assert.deepEqual(await prepare({}), { dialect: 'rc5', edits: [] });
  assert.deepEqual((await prepare({ options })).edits.map(edit => edit.newText), [' ', ' ']);
  assert.equal(await prepare({ version: 1, options }), null);
  const inspect = params => rpc.sendRequest('siasunSpf/guidanceInfo', { ...snapshot, dialect: 'rc5', ...params });
  assert.deepEqual(await inspect({}), { labels: ['a🤖'] });
  assert.match((await inspect({ candidate: 'NOP\nGOTO "missing"\nEND' })).issue, /No matching label/);
  assert.deepEqual(await inspect({}), { labels: ['a🤖'] });
  assert.equal(await inspect({ version: 1 }), null);
  const failed = await rpc.sendRequest('siasunSpf/rewriteDialect', {
    uri: legacy, version: 1, from: 'rc4', options, includeDetails: true,
  });
  assert.match(failed.error, /Line 2.*No matching label/);
  assert.equal(failed.start, 9);
  const edits = await request('formatting', { options });
  const doc = TextDocument.create(modern, 'siasun-spf', 2, text.replace('END', 'LABEL "a🤖"\r\nEND'));
  assert.equal(TextDocument.applyEdits(doc, edits), doc.getText().replace('I[1]=0', 'I[1] = 0'));

  const closed = nextIssues(legacy);
  await rpc.sendNotification('textDocument/didClose', { textDocument: { uri: legacy } });
  assert.deepEqual(await closed, { uri: legacy, diagnostics: [] });
  assert.equal(await rpc.sendRequest('textDocument/documentSymbol', { textDocument: { uri: legacy } }), null);

  // A failed settings request must not poison subsequent requests or guess RC5.
  rejectSettings = true;
  assert.deepEqual((await open(legacy, 'NOP\nMOVJ   P1 VJ=20 ACC=50 CNT=0\nEND')).diagnostics, []);
  const recovered = await rpc.sendRequest('textDocument/formatting', { textDocument: { uri: legacy }, options });
  assert.deepEqual(recovered, [{
    range: { start: { line: 1, character: 4 }, end: { line: 1, character: 7 } }, newText: ' ',
  }]);
  const rewrite = version => rpc.sendRequest('siasunSpf/rewriteDialect', { uri: legacy, version, from: 'rc4', options });
  assert.equal(await rewrite(0), null);
  assert.equal((await rewrite(1))[0].newText, 'NOP\nMOVJ P[1] V = 20 ACC = 50 FINE\nEND');
  const plan = await rpc.sendRequest('siasunSpf/rewriteDialect', {
    uri: legacy, version: 1, from: 'rc4', options, includeDetails: true,
  });
  assert.deepEqual(plan.edits, await rewrite(1));
  assert.match(plan.warnings.join(' '), /FINE/);

  const command = { textDocument: { uri: legacy }, position: { line: 1, character: 7 } };
  const hints = await rpc.sendRequest('textDocument/signatureHelp', command);
  assert.match(hints.signatures[0].label, /VJ=.*ACC=.*CNT=/);
  const points = await rpc.sendRequest('textDocument/completion', command);
  assert.ok(points.some(item => item.label === 'P1'));
  await rpc.sendNotification('textDocument/didChange', {
    textDocument: { uri: modern, version: 3 },
    contentChanges: [{ text: 'NOP\nCALL \nGOTO "lo\nLABEL "loop"\nEND' }],
  });
  const jobs = await request('completion', { position: { line: 1, character: 5 } });
  assert.deepEqual(jobs.map(item => item.label), ['legacy.spf']);
  const labels = await request('completion', { position: { line: 2, character: 8 } });
  assert.deepEqual(labels.map(item => item.label), ['"loop"']);
  assert.equal(labels[0].textEdit.range.end.character, 8);

  const main = 'file:///jobs/main.spf';
  const wrapper = '#JOB\n#INST\nNOP\nMOVJ P[1] V=20 ACC=50 FINE\nCALL legacy.spf\nEND\n#PARAM\nP1=0 1 2';
  assert.deepEqual((await open(main, wrapper)).diagnostics, []);
  const navigate = (uri, line, character) => rpc.sendRequest('textDocument/definition', {
    textDocument: { uri }, position: { line, character },
  });
  assert.equal((await navigate(main, 4, 6))[0].uri, legacy);
  assert.equal((await navigate(main, 3, 6))[0].range.start.line, 7);
  const plus = 'file:///jobs/main.spfplus';
  const ready = nextIssues(plus);
  await rpc.sendNotification('textDocument/didOpen', {
    textDocument: { uri: plus, version: 1, languageId: 'siasun-spf-plus',
      text: 'ALIAS count = I[1]\nREPEAT 2\n count += 1\nENDREPEAT' },
  });
  assert.deepEqual((await ready).diagnostics, []);
  assert.equal((await navigate(plus, 2, 3))[0].range.start.line, 0);
  assert.equal(await rpc.sendRequest('siasunSpf/rewriteDialect', { uri: plus, version: 1, from: 'rc5', options }), null);
  assert.deepEqual(await rpc.sendRequest('textDocument/formatting', { textDocument: { uri: plus }, options }), []);

  for (const dialect of ['rc4', 'rc5']) {
    const uri = 'file:///jobs/hosts-' + dialect + '.spfplus';
    const textDocument = { uri };
    settings.set(uri, { dialect, diagnostics: true });
    const register = dialect === 'rc4' ? 'I1' : 'I[1]';
    const prefix = register + ' = ';
    const guests = [
      ['PYTHON', 'return x + y', 'elif'], ['RUST', 'x + y', 'let'],
      ['C', 'return x + y;', 'sizeof'], ['C++', 'return x + y;', 'constexpr'],
    ];
    const lines = guests.flatMap(([tag, body], i) => [
      'HOST ' + tag + ' sum' + i + '(x: INT, y: INT) -> INT',
      '    ' + body, 'ENDHOST', prefix + 'sum' + i + '(1, 2)',
    ]);
    const opened = nextIssues(uri);
    await rpc.sendNotification('textDocument/didOpen', {
      textDocument: { uri, version: 1, languageId: 'siasun-spf-plus', text: lines.join('\r\n') },
    });
    assert.deepEqual(await opened, { uri, version: 1, diagnostics: [] });
    assert.deepEqual(await rpc.sendRequest('textDocument/formatting', { textDocument, options }), []);
    for (const [i, [, , keyword]] of guests.entries()) {
      const call = { line: 4 * i + 3, character: prefix.length };
      const send = (method, position = call) => rpc.sendRequest('textDocument/' + method, { textDocument, position });
      assert.equal((await send('definition'))[0].range.start.line, 4 * i);
      assert.equal((await send('hover')).contents.value, lines[4 * i]);
      const signature = await send('signatureHelp', { ...call, character: lines[call.line].indexOf('2)') });
      assert.equal(signature.activeParameter, 1);
      assert.equal(signature.signatures[0].label, lines[4 * i]);
      assert.ok((await send('completion')).some(item => item.insertText === 'sum' + i + '(0, 0)'));
      const guest = await send('completion', { line: 4 * i + 1, character: 4 });
      assert.ok(guest.some(item => item.label === keyword));
      assert.ok(!guest.some(item => item.label === 'CALL'));
    }
    const changed = nextIssues(uri);
    await rpc.sendNotification('textDocument/didChange', {
      textDocument: { uri, version: 2 }, contentChanges: [{ text: lines.join('\n').replace('sum0(1, 2)', 'sum0(1)') }],
    });
    const issues = await changed;
    assert.equal(issues.version, 2);
    assert.match(issues.diagnostics[0].message, /Expected 2 arguments for HOST sum0/);
    assert.deepEqual(issues.diagnostics[0].range.start, { line: 3, character: prefix.length });
  }

  // The LSP only sees inert metadata for the reviewed document. No manifest
  // path, Python installation or working SDK is required by this test.
  assert.ok(capabilities.completionProvider.triggerCharacters.includes('.'));
  const libraryUri = 'file:///jobs/library.spfplus';
  const textDocument = { uri: libraryUri };
  const libraryCatalog = { geometry: { link: 'static', language: 'cpp',
    functions: { twice: { parameters: ['x'], input_types: [], result_type: null } } } };
  settings.set(libraryUri, { dialect: 'rc4', libraryCatalog });
  const source = 'IMPORT LIBRARY geometry\nI1 = geometry.twice(1, 2)';
  const issues = nextIssues(libraryUri);
  await rpc.sendNotification('textDocument/didOpen', {
    textDocument: { ...textDocument, version: 1, languageId: 'siasun-spf-plus', text: source },
  });
  assert.match((await issues).diagnostics[0].message, /Expected 1 arguments for geometry.twice/);
  const complete = () => rpc.sendRequest('textDocument/completion', {
    textDocument, position: { line: 1, character: 'I1 = geometry.'.length },
  });
  assert.equal((await complete())[0].label, 'twice');
  const stale = nextIssues(libraryUri);
  settings.delete(libraryUri);
  await rpc.sendNotification('workspace/didChangeConfiguration', { settings: null });
  assert.deepEqual((await stale).diagnostics, []);
  assert.deepEqual(await complete(), []);

  assert.ok(capabilities.completionProvider.triggerCharacters.includes('%'));
  for (const dialect of ['rc4', 'rc5']) {
    const base = 'vscode-notebook-cell:/jobs/' + dialect + '.ipynb#';
    const uri = base + 'ch0000001sfile';
    const target = base + 'ch0000002sfile';
    const textDocument = { uri };
    const name = dialect === 'rc4' ? 'task' : 'task.spf';
    const statement = dialect === 'rc4' ? 'SET I1 4' : 'I[1] = 4';
    const reg = dialect === 'rc4' ? 'I1' : 'I[1]';
    const send = (method, line, character) => rpc.sendRequest('textDocument/' + method, {
      textDocument, position: { line, character },
    });
    async function write(uri, version, text) {
      const published = nextIssues(uri);
      if (version === 1) {
        settings.set(uri, { dialect, diagnostics: true, libraryCatalog, profileNames: ['profileAlias'] });
        await rpc.sendNotification('textDocument/didOpen', {
          textDocument: { uri, languageId: 'spf', version, text },
        });
      } else {
        await rpc.sendNotification('textDocument/didChange', { textDocument: { uri, version }, contentChanges: [{ text }] });
      }
      return (await published).diagnostics;
    }
    assert.deepEqual(await write(target, 1, '%%job ' + name + '\r\n' + statement), []);
    assert.deepEqual(await write(uri, 1, statement + '\nCALL ' + name), []);
    const calls = await send('completion', 1, 5);
    assert.deepEqual(calls.map(item => item.label), [name]);
    assert.deepEqual((await send('definition', 1, 6))[0], {
      uri: target, range: { start: { line: 0, character: 6 }, end: { line: 0, character: 6 + name.length } },
    });
    assert.deepEqual(await rpc.sendRequest('textDocument/formatting', { textDocument, options }), []);
    for (const method of ['prepareDocument', 'guidanceInfo', 'rewriteDialect']) {
      assert.equal(await rpc.sendRequest('siasunSpf/' + method, { uri, version: 1, dialect, from: dialect, options }), null);
    }
    const source = '%%compile --libraries\r\nIMPORT LIBRARY geometry\r\n' + reg + ' = geometry.twice(1, 2)';
    const diagnostics = await write(uri, 2, source);
    assert.match(diagnostics[0].message, /Expected 1 arguments for geometry.twice/);
    const member = (reg + ' = geometry.').length;
    assert.deepEqual(diagnostics[0].range.start, { line: 2, character: member });
    assert.equal((await send('completion', 2, member))[0].label, 'twice');
    assert.match((await send('signatureHelp', 2, member + 6)).signatures[0].label, /geometry.twice/);
    assert.match((await send('hover', 0, 4)).contents.value, /Preview SPF/);
    assert.deepEqual(await write(uri, 3, '%tr'), []);
    assert.deepEqual((await send('completion', 0, 3)).map(item => item.label), ['%trace']);
    assert.deepEqual(await write(uri, 4, statement), []);
    settings.set(uri, { dialect: dialect === 'rc4' ? 'rc5' : 'rc4' });
    const rechecked = nextIssues(uri);
    await rpc.sendNotification('workspace/didChangeConfiguration', { settings: null });
    assert.ok((await rechecked).diagnostics.length);
  }

  await rpc.sendRequest('shutdown');
  const exited = once(server, 'exit');
  await rpc.sendNotification('exit');
  assert.deepEqual(await exited, [0, null]);
});

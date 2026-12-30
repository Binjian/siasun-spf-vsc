const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { reviewAccess, verifyAccess } = require('../out/notebookAccess');

function setup(t, dialect = 'rc5', link = 'dynamic') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spf access-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const files = ['libraries.toml', 'api.h', link === 'static' ? 'geometry.a' : 'geometry.so']
    .map(name => path.join(root, name));
  const [manifest, header, binary] = files;
  const hashes = {};
  for (const file of files) {
    const data = Buffer.from(path.basename(file) + '\0轴');
    fs.writeFileSync(file, data);
    hashes[file] = createHash('sha256').update(data).digest('hex');
  }
  const libraries = Object.fromEntries(['c', 'cpp', 'rust'].map(language => ['sdk_' + language, {
    language, link, functions: { twice: { parameters: ['x'], input_types: [], result_type: null } },
  }]));
  const doc = { fileName: path.join(root, 'source.spfplus'), isClosed: false, languageId: 'siasun-spf-plus' };
  const uri = { scheme: 'file', fsPath: manifest };
  const workspace = { isTrusted: true };
  const state = {
    uri, workspace, valid: true, manifest, header, binary, dialect, link, files, hashes, libraries,
    history: [], requests: [], warnings: [], choice: 1, previous: [], review: { doc, manifest, link },
    hosts: [], grants: [], report: { files, hashes, libraries },
  };
  function answer(stage, value) {
    state.history.push(stage);
    state.during?.(stage);
    return state.cancel === stage ? undefined : value;
  }
  const window = {
    showOpenDialog: async () => answer('manifest', [uri]),
    showQuickPick: async (items, options) => {
      if (typeof items[0] === 'object') {
        assert.ok(items[state.choice]);
        return answer('source', items[state.choice]);
      }
      if (items.includes('static')) {
        assert.deepEqual(items, ['static', 'dynamic']);
        return answer('link', link);
      }
      assert.equal(options.canPickMany, true);
      if (items.includes('python')) {
        assert.deepEqual([...items].sort(), ['c', 'cpp', 'python', 'rust']);
        return answer('hosts', state.hosts);
      }
      assert.deepEqual([...items].sort(), Object.keys(libraries).sort());
      return answer('libraries', state.grants);
    },
    showWarningMessage: async (message, options, action) => {
      assert.equal(options.modal, true);
      state.warnings.push({ message, options, action });
      return answer(action, action);
    },
  };
  const python = path.join(root, 'python');
  const tool = async (executable, payload) => {
    assert.equal(executable, python);
    assert.deepEqual(payload, { mode: 'inspect-sdk', source: '', dialect, manifest, link });
    state.requests.push(payload);
    return answer('inspect', state.report);
  };
  state.run = () => reviewAccess({ workspace, window }, python, dialect, state.previous, () => state.valid, tool);
  return state;
}

const stages = ['source', 'manifest', 'link', 'Inspect Headers', 'inspect', 'libraries', 'hosts', 'Start Fresh Session'];

for (const dialect of ['rc4', 'rc5']) for (const link of ['static', 'dynamic']) {
  test(dialect + ' ' + link + ' reviews SDK headers and grants only the selected libraries and HOST languages', async t => {
    const state = setup(t, dialect, link);
    state.hosts = ['rust', 'python'];
    state.grants = ['sdk_c', 'sdk_rust'];
    const result = await state.run();
    assert.deepEqual(state.history, stages);
    assert.equal(state.requests.length, 1);
    assert.deepEqual(result.permissions, { hosts: state.hosts, libraries: state.grants, manifest: state.manifest, link });
    assert.deepEqual(result.catalog, state.libraries);
    assert.deepEqual(result.hashes, state.hashes);
    const [inspection, approval] = state.warnings;
    assert.ok(inspection.options.detail.includes(state.manifest));
    for (const file of state.files) assert.ok(approval.options.detail.includes(file));
    assert.match(approval.options.detail, /sdk_cpp\.twice\(x: INT\)/);
    assert.match(approval.options.detail, /Libraries allowed to run · sdk_c, sdk_rust\n/);
    assert.match(approval.options.detail, /Inline HOST languages · rust, python\n/);
    await verifyAccess(result);
  });

  test(dialect + ' ' + link + ' re-inspects a previous editor SDK without inheriting execution rights', async t => {
    const state = setup(t, dialect, link);
    state.choice = 2;
    state.previous = [state.review];
    const result = await state.run();
    assert.deepEqual(state.history, stages.filter(stage => !['manifest', 'link'].includes(stage)));
    assert.deepEqual(result.permissions, { hosts: [], libraries: [], manifest: state.manifest, link });
    assert.deepEqual(result.catalog, state.libraries);
    await verifyAccess(result);
  });
}

test('a HOST-only approval never opens a manifest or invokes an inspection tool', async t => {
  const state = setup(t);
  state.choice = 0;
  state.hosts = ['c', 'cpp'];
  const result = await state.run();
  assert.deepEqual(state.history, ['source', 'hosts', 'Start Fresh Session']);
  assert.deepEqual(state.requests, []);
  assert.deepEqual(result.permissions, { hosts: state.hosts });
  assert.equal(result.catalog, undefined);
  assert.equal(result.hashes, undefined);
  await verifyAccess(result);
});

test('selecting no SDK or HOST language clears all grants in the new session', async t => {
  const state = setup(t);
  state.previous = [state.review];
  state.choice = 0;
  const result = await state.run();
  assert.deepEqual(result, { permissions: { hosts: [] } });
  assert.deepEqual(state.requests, []);
});

test('cancelling any dialog stops the review and cannot grant a fresh session', async t => {
  for (const stage of stages.filter(stage => stage !== 'inspect')) {
    const state = setup(t);
    state.cancel = stage;
    assert.equal(await state.run(), undefined, stage);
    assert.deepEqual(state.history, stages.slice(0, stages.indexOf(stage) + 1));
  }
});

test('late dialog answers and inspection responses are discarded after invalidation', async t => {
  for (const stage of stages) {
    const state = setup(t);
    state.during = event => { if (event === stage) state.valid = false; };
    assert.equal(await state.run(), undefined, stage);
    assert.deepEqual(state.history, stages.slice(0, stages.indexOf(stage) + 1));
  }
});

test('an untrusted workspace never inspects a local SDK', async t => {
  const state = setup(t);
  state.workspace.isTrusted = false;
  assert.equal(await state.run(), undefined);
  assert.deepEqual(state.history, []);
  state.workspace.isTrusted = true;
  state.during = event => { if (event === 'Inspect Headers') state.workspace.isTrusted = false; };
  assert.equal(await state.run(), undefined);
  assert.deepEqual(state.requests, []);
});

test('a remote manifest cannot be passed to the local header inspection tool', async t => {
  const state = setup(t);
  state.uri.scheme = 'vscode-remote';
  await assert.rejects(state.run(), /local/i);
  assert.deepEqual(state.requests, []);
});

test('an inspection error cannot be approved even if it returns partial metadata', async t => {
  const state = setup(t);
  state.report.error = 'Header unreadable';
  await assert.rejects(state.run(), /Header unreadable/);
  assert.deepEqual(state.history, stages.slice(0, 5));
});

test('empty, malformed or mismatched SDK reports cannot reach the grant dialog', async t => {
  for (const report of [
    { hashes: {} }, { libraries: {} }, { libraries: { broken: {} } },
    { libraries: { other: { language: 'rust', link: 'static', functions: {} } } },
  ]) {
    const state = setup(t);
    Object.assign(state.report, report);
    await assert.rejects(state.run(), /signatures|hashes/);
    assert.deepEqual(state.history, stages.slice(0, 5));
  }
});

test('unexpected grants outside the offered choices are rejected', async t => {
  for (const key of ['hosts', 'grants']) {
    const state = setup(t);
    state[key] = ['unavailable'];
    assert.equal(await state.run(), undefined);
    assert.ok(!state.history.includes('Start Fresh Session'));
  }
});

test('a binary changed while the approval dialog is open cannot enter a session', async t => {
  const state = setup(t);
  state.grants = ['sdk_c'];
  state.during = event => { if (event === 'Start Fresh Session') fs.appendFileSync(state.binary, 'updated'); };
  await assert.rejects(state.run(), /changed|review/i);
});

test('manifest, header and binary contents are checked independently of name and file size', async t => {
  for (const key of ['manifest', 'header', 'binary']) {
    const state = setup(t);
    const result = await state.run();
    await verifyAccess(result);
    const contents = fs.readFileSync(state[key]);
    contents[0] ^= 1;
    fs.writeFileSync(state[key], contents);
    await assert.rejects(verifyAccess(result), /changed|review/i);
  }
});

test('deleting an approved library also invalidates the session', async t => {
  const state = setup(t);
  const result = await state.run();
  fs.unlinkSync(state.binary);
  await assert.rejects(verifyAccess(result));
  await assert.rejects(verifyAccess({ permissions: result.permissions }), /review/i);
});

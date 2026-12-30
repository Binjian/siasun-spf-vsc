const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Kernel, savedDialect, listKernels } = require('../out/notebookKernel');

const python = process.env.SPF_NOTEBOOK_TEST_PYTHON;
const integration = { skip: python ? false : 'Set SPF_NOTEBOOK_TEST_PYTHON to test the installed Jupyter bridge.' };

test('match only supported SPF kernels and never interpret executable metadata', () => {
  for (const version of ['rc4', 'rc5']) {
    assert.equal(savedDialect({ metadata: { kernelspec: { name: 'siasun-spf-' + version } } }), version);
    assert.equal(savedDialect({ metadata: { language_info: { name: 'spf', version } } }), version);
    assert.equal(savedDialect({ metadata: {
      kernelspec: { name: 'python3' }, language_info: { name: 'spf', version },
    } }), undefined);
  }
  for (const name of ['siasun-spf-rc50', 'siasun-spf-rc4.exe', '../siasun-spf-rc5']) {
    assert.equal(savedDialect({ metadata: { kernelspec: { name } } }), undefined);
  }
  assert.equal(savedDialect({}), undefined);
});

test('missing Python is actionable and disposal is idempotent', async () => {
  const kernel = new Kernel('nonexistent-spf-python-2422');
  await assert.rejects(kernel.request('discover'), /siasunSpf.pythonPath/);
  await kernel.dispose();
  await kernel.dispose();
  await assert.rejects(kernel.request('execute'), /stopped/);
});

test('discover both controllers without requiring registered kernels', integration, async () => {
  const items = await listKernels(python);
  assert.deepEqual(items.map(i => i.name).sort(), ['siasun-spf-rc4', 'siasun-spf-rc5']);
  assert.ok(items.every(i => typeof i.registered === 'boolean'));
});

for (const dialect of ['rc4', 'rc5']) {
  test(dialect + ' · concurrent requests, Unicode, state, rich results and rollback', integration, async t => {
    const kernel = new Kernel(python);
    t.after(() => kernel.dispose());
    await kernel.request('start', { dialect });
    const execute = code => kernel.request('execute', { code });
    const rc4 = dialect === 'rc4';
    const [init, update, invalid, state] = await Promise.all([
      execute(rc4 ? 'SET I1 4' : 'I[1] = 4'), execute(rc4 ? 'INC I1' : 'I[1] = I[1] + 1'),
      execute(rc4 ? 'SET I1 1\nWAIT IN#1=ON T=1' : 'I[1] = 1\nWAIT DI[1] = 1 T = 1'), execute('%registers'),
    ]);
    assert.deepEqual([init.status, update.status, invalid.status, state.status], ['ok', 'ok', 'error', 'ok']);
    assert.ok(invalid.outputs.some(o => o.ename));
    const data = state.outputs.find(o => o.data).data;
    assert.equal(data['application/json'].registers[rc4 ? 'I1' : 'I[1]'], 5);
    assert.match(data['text/html'], /table/);
    assert.ok(data['text/plain']);
    const code = '🤖\n%tr';
    const completion = await kernel.request('complete', { code, cursor: [...code].length });
    assert.ok(completion.matches.includes('%trace'));
    assert.equal(completion.end, [...code].length);
    assert.equal(kernel.busy, false);
  });
}

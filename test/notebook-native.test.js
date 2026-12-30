const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { Kernel } = require('../out/notebookKernel');
const { sourceToCell } = require('../out/notebookConversion');

const python = process.env.SPF_NOTEBOOK_TEST_PYTHON;
const manifest = process.env.SPF_PARAMETER_DEMO_SDK;
const integration = {
  skip: python && manifest ? false : 'Set SPF_NOTEBOOK_TEST_PYTHON and SPF_PARAMETER_DEMO_SDK to run trusted native notebook tests.',
};
const functions = [
  ['python', 'twice', 'return x * 2'],
  ['rust', 'shift', 'x + 10'],
  ['c', 'adjust', 'return x - 1;'],
  ['cpp', 'limit', 'return std::clamp(x, 0, 50);'],
];
const hosts = functions.map(([language]) => language);
const libraries = ['geometry', 'optimization', 'filtering'];
const languages = ['c', 'cpp', 'rust'];

function declaration([language, name, body]) {
  return 'HOST ' + language.toUpperCase() + ' ' + name + '(x: INT) -> INT\n    ' + body + '\nENDHOST';
}

const hosted = sourceToCell([
  ...functions.map(declaration),
  'I[1] = twice(21)', 'I[2] = shift(I[1])', 'I[3] = adjust(I[2])', 'I[4] = limit(I[3])',
].join('\n'), 'siasun-spf-plus');

function adjustment(library, name) {
  return [
    'IMPORT LIBRARY ' + library, 'I[1] = 1', 'I[2] = 2', 'I[3] = 3',
    'I[4] = ' + library + '.' + name + '("arm", [I[1], I[2], I[3]])',
  ].join('\n');
}

function sdkCell(program) {
  const source = readFileSync(path.join(path.dirname(manifest), program + '.spfplus'), 'utf8');
  return sourceToCell(source, 'siasun-spf-plus');
}

async function session(t, dialect, permissions) {
  const kernel = new Kernel(python);
  t.after(() => kernel.dispose());
  await kernel.request('start', { dialect, manifest, ...permissions });
  return async (code, expectedError) => {
    const { status, outputs } = await kernel.request('execute', { code, cellId: 'notebook-native' });
    assert.equal(status, expectedError ? 'error' : 'ok', JSON.stringify(outputs));
    assert.ok(!JSON.stringify(outputs).includes(JSON.stringify(path.dirname(manifest)).slice(1, -1)));
    if (expectedError) {
      const error = outputs.find(o => o.ename);
      assert.equal(error.ename, 'CellError');
      assert.match(error.evalue, expectedError);
      return;
    }
    const data = outputs.find(o => o.data).data;
    assert.ok(data['text/plain']);
    return data['application/json'];
  };
}

for (const dialect of ['rc4', 'rc5']) {
  const regs = Array.from({ length: 6 }, (_, i) => dialect === 'rc4' ? 'I' + (i + 1) : 'I[' + (i + 1) + ']');

  test(dialect + ' · HOST grants run Python, Rust, C and C++ but only permit SDK inspection', integration, async t => {
    const execute = await session(t, dialect, { hosts, link: 'static' });
    const inspection = await execute('%libraries');
    assert.equal(inspection.functions.length, 6);
    assert.ok(inspection.functions.every(fn => !fn.allowed && fn.link === 'static'));
    const preview = await execute(sdkCell('program').replace('%%plus', '%%compile'));
    assert.deepEqual(preview.hosted.calls.map(call => call.arguments[0]), ['arm', '关节', '轴1']);
    for (const [i, name] of ['c_adjust', 'adjust', 'rust_adjust'].entries()) {
      await execute('%%plus --libraries\n' + adjustment(libraries[i], name), /execution disabled/);
    }
    await execute('%%generate_plus --libraries geometry\nUse geometry', /approval/);
    const inline = await execute(hosted.replace('%%plus', '%%compile'));
    assert.deepEqual(inline.hosted.functions.map(fn => fn.language), hosts);
    assert.deepEqual((await execute('%registers')).registers, {});
    const result = await execute(hosted);
    assert.equal(result.dialect, dialect);
    assert.deepEqual(regs.slice(0, 4).map(reg => result.registers[reg]), [42, 52, 51, 50]);
    const trace = await execute('%trace');
    const calls = trace.trace.filter(event => event.op === 'host_call');
    assert.deepEqual(calls.map(call => call.language), hosts);
    assert.deepEqual(calls.map(call => call.result), [42, 52, 51, 50]);
    assert.deepEqual(await execute('%trace'), trace);
  });

  for (const link of ['static', 'dynamic']) {
    test(dialect + ' · ' + link + ' library grants pin linkage and keep guidance inert', integration, async t => {
      const execute = await session(t, dialect, { libraries, link });
      for (const fn of functions) {
        await execute('%%plus --hosted\n' + declaration(fn) + '\nI[1] = ' + fn[1] + '(21)',
          new RegExp(fn[0] + ' host execution disabled'));
      }
      await execute('%%generate --provider ollama\nSet I[1] to 1', /offline/);
      const inspection = await execute('%libraries');
      assert.deepEqual(new Set(inspection.functions.map(fn => fn.language)), new Set(languages));
      assert.ok(inspection.functions.every(fn => fn.allowed && fn.link === link));
      const other = link === 'static' ? 'dynamic' : 'static';
      await execute('%libraries --link ' + other, /pinned/);
      for (const command of ['%%compile', '%%plus']) {
        await execute(sdkCell('program').replace('%%plus', command + ' --link ' + other), /pinned/);
      }
      const source = adjustment('geometry', 'c_adjust');
      const draft = await execute('%%generate_plus --libraries geometry --format source\n' + source);
      assert.equal(draft.provider, 'offline');
      assert.equal(draft.source, '%%plus --libraries\n' + source);
      assert.deepEqual(draft.hosted.calls[0].arguments, ['arm', regs.slice(0, 3)]);
      assert.deepEqual((await execute('%registers')).registers, {});

      for (const [name, parameter, updates, values] of [
        ['program', 'values', [[4, 5, 6], [10, 11, 12], [14, 15, 16]], [15, 33, 45]],
        ['buffers', 'out', [[2, 131, 3], [1, 132, 132], [0, 4, 133]], [0, 1, 0]],
      ]) {
        const result = await execute(sdkCell(name));
        assert.equal(result.dialect, dialect);
        assert.deepEqual(regs.map(reg => result.registers[reg]), [...updates[2], ...values]);
        const trace = await execute('%trace');
        const calls = trace.trace.filter(event => event.op === 'host_call');
        assert.deepEqual(calls.map(call => call.language), languages);
        assert.deepEqual(calls.map(call => call.result), values);
        assert.deepEqual(calls.map(call => call.inout[parameter]), updates);
        assert.deepEqual(calls.map(call => call.line), result.hosted.calls.map(call => call.line));
        assert.ok(calls.every(call => call.link === link));
        await execute(hosted, /host execution disabled/);
        assert.deepEqual(await execute('%trace'), trace);
        assert.deepEqual((await execute('%registers')).registers, result.registers);
      }
    });
  }
}

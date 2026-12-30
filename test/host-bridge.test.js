// Opt in with an isolated Python installation and working C, C++ and Rust toolchains.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { runEditorTool, runHostTool } = require('../out/editorTools');

const python = process.env.SPF_HOST_TEST_PYTHON;
const languages = ['python', 'rust', 'c', 'cpp'];
const program = [
  '// 试验 🤖',
  'HOST PYTHON twice(x: INT) -> INT',
  '    return 2 * x',
  'ENDHOST',
  'HOST RUST offset(x: INT, n: INT) -> INT',
  '    x + n',
  'ENDHOST',
  'HOST C loss(x: INT) -> INT',
  '    return (long long)x - 1;',
  'ENDHOST',
  'HOST C++ limit(x: INT) -> INT',
  '    return std::clamp(x, 0, 45);',
  'ENDHOST',
  'I1 = twice(21)',
  'I2 = offset(I1, 10)',
  'I3 = loss(I2)',
  'I4 = limit(I3)',
  'IF I4 == 45',
  '    OUT DO[1] = ON',
  'ENDIF',
].join('\r\n');

for (const dialect of ['rc4', 'rc5']) {
  const check = (title, fn) => test(dialect + ' HOST ' + title, { skip: !python }, fn);
  const reg = i => dialect === 'rc4' ? 'I' + i : 'I[' + i + ']';
  const inspect = (source, other) => runHostTool(python, { dialect, mode: 'inspect-hosts', source, ...other });
  const run = (source, allow, other) => runHostTool(python, { dialect, mode: 'run-hosts', source, allow, ...other });

  check('the shipped four-language example ends at 51', async () => {
    const example = fs.readFileSync(path.join(__dirname, '../examples/hosts.spfplus'), 'utf8');
    const result = await run(example, languages);
    assert.equal(result.error, undefined);
    assert.deepEqual(result.trace.map(row => row.result), [42, 52, 51, 51]);
    assert.equal(result.registers[reg(5)], 51);
  });

  check('inspection and real workers agree on signatures, locations, values and symbolic output', async () => {
    const view = await inspect(program);
    assert.equal(view.error, undefined);
    assert.deepEqual(view.functions.map(f => f.language), languages);
    assert.deepEqual(view.functions.map(f => f.line), [3, 6, 9, 12]);
    assert.deepEqual(view.functions[1].parameters, ['x', 'n']);
    assert.deepEqual(view.calls[1], {
      name: 'offset', line: 15, job: '', destination: reg(2), arguments: [reg(1), 10],
    });
    assert.deepEqual(view.scratch_used, []);
    assert.equal(view.registers, undefined);
    assert.equal(view.trace, undefined);
    const report = await run(program, languages);
    assert.equal(report.error, undefined);
    assert.deepEqual(report.calls, view.calls);
    assert.deepEqual(report.functions, view.functions);
    assert.deepEqual(report.trace.map(row => row.line), [14, 15, 16, 17]);
    assert.deepEqual(report.trace.map(row => row.language), languages);
    assert.deepEqual(report.trace.map(row => row.destination), [1, 2, 3, 4].map(reg));
    assert.deepEqual(report.trace.map(row => row.arguments), [[21], [42, 10], [52], [51]]);
    assert.deepEqual(report.trace.map(row => row.result), [42, 52, 51, 45]);
    assert.equal(report.registers[reg(4)], 45);
    assert.equal(report.event_count, 1);
    assert.ok(report.steps >= report.trace.length);
    for (const data of [view, report]) {
      assert.doesNotMatch(JSON.stringify(data), /std::clamp|return 2|x \+ n|long long|CALL offset/);
      assert.equal(data.main, undefined);
    }
  });

  check('preview, native export and missing or partial approvals never start an earlier worker', async t => {
    const marker = path.join(os.tmpdir(), 'spf-host-' + randomUUID());
    t.after(() => { if (fs.existsSync(marker)) fs.unlinkSync(marker); });
    const source = program.replace('return 2 * x', 'open(' + JSON.stringify(marker) + ', "x").close()\n    return 2 * x');
    assert.equal((await inspect(source, { allow: languages })).error, undefined);
    assert.match((await runEditorTool(python, { dialect, mode: 'compile', source })).error, /HOST/);
    for (const allow of [undefined, 'python', [], ['python'], [...languages, 'js']]) {
      assert.ok((await run(source, allow)).error);
      assert.ok(!fs.existsSync(marker));
    }
    assert.match((await run('I1 = 1', languages)).error, /HOST/);
  });

  check('computed arguments use explicit scratch and the trace contains only reached calls', async () => {
    const source = [
      'HOST PYTHON bump(x: INT) -> INT',
      '    return x + 1',
      'ENDHOST',
      'PROC tick(dst)',
      '    dst = bump(dst + 1)',
      'ENDPROC',
      'count = 0',
      'REPEAT 2',
      '    CALL tick(count)',
      'ENDREPEAT',
      'IF count == 9 : count = bump(0)',
    ].join('\n');
    const profile = { dialect, aliases: { count: reg(1) }, frames: { TF: [2] } };
    assert.match((await inspect(source, { profile, scratch: [80] })).error, /scratch/);
    const result = await run(source, ['python'], { profile, scratch: [80, 81] });
    assert.equal(result.error, undefined);
    assert.deepEqual(result.scratch_used, [80, 81]);
    assert.equal(result.registers[reg(1)], 4);
    assert.ok(result.calls.some(call => call.line === 11));
    assert.deepEqual(result.trace.map(t => [t.job, t.line, t.arguments, t.result]), [
      ['tick_1', 5, [1], 2], ['tick_1', 5, [3], 4],
    ]);
  });

  check('body diagnostics preserve original lines in all four languages', async () => {
    for (const [tag, body, message] of [
      ['PYTHON', 'raise ValueError("zero input")', /zero input/],
      ['RUST', 'missing_x', /missing_x/],
      ['C', 'return missing_x;', /missing_x/],
      ['CPP', 'return missing_x;', /missing_x/],
    ]) {
      const source = ['// 测试', 'HOST ' + tag + ' failed() -> INT', '', '    ' + body, 'ENDHOST', 'I1 = failed()'].join('\r\n');
      const allow = [tag.toLowerCase()];
      const skipped = await run(source.replace('I1 = failed()', 'I1 = 3\r\nIF I1 == 2 : I1 = failed()'), allow);
      assert.deepEqual(skipped.trace, []);
      const result = await run(source, allow);
      assert.equal(result.line, 4, result.error);
      assert.match(result.error, /SPF line 6/);
      assert.match(result.error, message);
      assert.equal(result.registers, undefined);
    }
  });

  check('typed operands, VM failures and the guest-call budget surface on the original assignment', async () => {
    const source = 'HOST C value(x: INT) -> INT\n    return x;\nENDHOST\n';
    const bad = await inspect(source + 'I1 = value(B1)');
    assert.ok(bad.error);
    assert.equal(bad.line, 4);
    const unset = await run(source + 'I1 = value(I2)', ['c']);
    assert.match(unset.error, /uninitialized/);
    assert.equal(unset.line, 4);
    const loop = await run(source + 'FOR I2 = 1 TO 65\n    I1 = value(I2)\nENDFOR', ['c']);
    assert.match(loop.error, /64 host calls/);
    assert.equal(loop.line, 5);
    assert.equal(loop.registers, undefined);
  });

  check('offline runs stop on missing inputs, runaway control flow and non-INT returns', async () => {
    const source = 'HOST PYTHON invalid() -> INT\n    return 0.5\nENDHOST\n';
    for (const [statement, message, line] of [
      ['WAIT DI[1] = ON T=500', /uninitialized/, 4],
      ['I1 = 1\nWHILE I1 == 1\n    I1 = 1\nENDWHILE', /step limit/, 5],
      ['I1 = invalid()', /must return an INT/, 4],
    ]) {
      const failure = await run(source + statement, ['python']);
      assert.match(failure.error, message);
      assert.equal(failure.line, line);
      assert.equal(failure.registers, undefined);
      assert.doesNotMatch(failure.error, /return 0\.5|Traceback/);
    }
  });
}

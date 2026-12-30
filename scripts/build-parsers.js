// Optional maintainer task. Users and normal builds use the checked-in WASM files.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const grammar = path.resolve(__dirname, '../../treesitter4robotcode/vendors/tree-sitter-siasun');
const output = path.resolve(__dirname, '../parsers');
const headers = fs.mkdtempSync(path.join(os.tmpdir(), 'spf-headers-'));
try {
  fs.mkdirSync(output, { recursive: true });
  // These generated parsers are freestanding. parser.h needs only NULL from stdlib.h.
  fs.writeFileSync(path.join(headers, 'stdlib.h'), '#include <stddef.h>\n');
  for (const [name, folder, symbol] of [
    ['rc4', 'rc4', 'siasun_rc4'], ['rc5', '', 'siasun'],
    ['job', 'job', 'siasun_job'], ['plus', 'plus', 'siasun_plus'],
  ]) {
    const target = path.join(output, name + '.wasm');
    execFileSync(process.env.CLANG || 'clang', [
      '--target=wasm32-unknown-unknown', '-ffreestanding', '-nostdlib', '-fPIC', '-shared',
      '-O2', '-I', headers, '-Wl,--no-entry,--strip-all,--export=tree_sitter_' + symbol,
      path.join(grammar, folder, 'src/parser.c'), '-o', target,
    ], { stdio: 'inherit' });
    fs.chmodSync(target, 0o644);
  }
  fs.copyFileSync(path.join(grammar, 'LICENSE'), path.join(output, 'LICENSE'));
} finally {
  fs.rmSync(headers, { recursive: true, force: true });
}

// Build a single executable using Node's SEA virtual file system. The same
// server and parser paths work inside the VSIX and inside the executable.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 26 || (major === 26 && minor < 9)) {
  throw new Error('Building the standalone language server requires Node.js 26.9 or newer.');
}
const root = path.resolve(__dirname, '..');
process.chdir(root);
fs.mkdirSync('dist', { recursive: true });

const assets = {};
function include(file) {
  assets[file.split(path.sep).join('/')] = file;
}
for (const name of ['analysis', 'catalog', 'formatter', 'inference', 'intellisense', 'labels', 'rewrite',
  'sections', 'server', 'service', 'symbols', 'plus', 'libraryLanguage', 'notebookLanguage']) include('out/' + name + '.js');
for (const file of ['package.json', 'LICENSE.txt', 'parsers/rc4.wasm', 'parsers/rc5.wasm',
  'parsers/job.wasm', 'parsers/plus.wasm',
  'node_modules/web-tree-sitter/package.json', 'node_modules/web-tree-sitter/tree-sitter.cjs',
  'node_modules/web-tree-sitter/tree-sitter.wasm']) include(file);

const notices = [];
function notice(name, file) {
  notices.push(name + '\n\n' + fs.readFileSync(file, 'utf8').trimEnd());
}
const nodeLicense = process.env.NODE_LICENSE_FILE || path.resolve(path.dirname(process.execPath), '../LICENSE');
notice('Node.js ' + process.version, nodeLicense);
notice('SIASUN Tree-sitter grammars', 'parsers/LICENSE');
notice('web-tree-sitter', 'node_modules/web-tree-sitter/LICENSE');

// Include only the LSP server dependency tree, without the VS Code client or AI commands.
for (const name of ['vscode-languageserver', 'vscode-languageserver-protocol',
  'vscode-languageserver-textdocument', 'vscode-languageserver-types', 'vscode-jsonrpc']) {
  const directory = 'node_modules/' + name;
  include(directory + '/package.json');
  for (const file of fs.globSync(directory + '/**/*.js').sort()) include(file);
  notice(name, directory + '/License.txt');
  notice(name + ' third-party notices', directory + '/thirdpartynotices.txt');
}
assets['THIRD-PARTY-NOTICES.txt'] = 'dist/THIRD-PARTY-NOTICES.txt';
fs.writeFileSync(assets['THIRD-PARTY-NOTICES.txt'], notices.join('\n\n') + '\n');

const output = 'dist/siasun-spf-lsp' + (process.platform === 'win32' ? '.exe' : '');
const config = {
  main: 'scripts/lsp-main.cjs', output, assets, useVfs: true,
  disableExperimentalSEAWarning: true, execArgvExtension: 'none',
};
fs.writeFileSync('dist/sea-config.json', JSON.stringify(config, null, 2));
execFileSync(process.execPath, ['--build-sea', 'dist/sea-config.json'], { stdio: 'inherit' });
if (process.platform === 'darwin') execFileSync('codesign', ['--sign', '-', output], { stdio: 'inherit' });

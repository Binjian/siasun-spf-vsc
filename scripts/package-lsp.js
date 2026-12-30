const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { version } = require('../package.json');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
const binary = 'siasun-spf-lsp' + (process.platform === 'win32' ? '.exe' : '');
const archive = `siasun-spf-lsp-${version}-${process.platform}-${process.arch}.tar.gz`;
fs.writeFileSync(path.join(dist, 'README.txt'), `SIASUN SPF language server ${version} for ${process.platform} ${process.arch}

Start with docs/emacs.md or docs/neovim.md. Both editors use the same
${binary} executable. It embeds Node.js and the RC4, RC5, job and SPF+ parsers.
Use language ID siasun-spf-plus for SPF+ authoring sources.
Your editor starts it with --stdio. Use --version to check the installation.

The examples directory includes editor configurations and two counter jobs.
RC5 is the default. Select the dialect in the editor before checking a file.
Syntax and label checks cannot verify a robot installation or physical safety.

For redistribution, include LICENSE.txt and THIRD-PARTY-NOTICES.txt.
`);

// Archive an explicit list so development files and local settings stay private.
execFileSync('tar', [
  ...(process.platform === 'linux' ? ['--owner=0', '--group=0', '--numeric-owner'] : []),
  '-czf', archive, binary, 'README.txt', 'THIRD-PARTY-NOTICES.txt',
  '-C', root, 'LICENSE.txt', 'docs/emacs.md', 'docs/neovim.md',
  'examples/emacs/siasun-spf.el', 'examples/neovim/siasun_spf.lua',
  'examples/counter-rc4.spf', 'examples/counter-rc5.spf',
], { cwd: dist, stdio: 'inherit' });
const digest = createHash('sha256').update(fs.readFileSync(path.join(dist, archive))).digest('hex');
fs.writeFileSync(path.join(dist, archive + '.sha256'), digest + '  ' + archive + '\n');
console.log('Packaged dist/' + archive + ' and SHA-256 checksum');

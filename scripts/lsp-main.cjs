// Entry point at the root of the executable's read-only virtual file system.
const fs = require('node:fs');
const path = require('node:path');
const { version } = require('./package.json');

const args = process.argv.slice(2);
const usage = 'Usage: siasun-spf-lsp [--stdio | --help | --version | --licenses]';
switch (args.length > 1 ? 'invalid' : args[0]) {
  case '--version':
    console.log('siasun-spf-lsp ' + version);
    break;
  case '--help':
    console.log(usage);
    console.log('Run the offline SIASUN RC4/RC5 language server over standard input and output.');
    console.log('Configure siasunSpf.dialect (rc5 or rc4) and siasunSpf.diagnostics in your editor.');
    break;
  case '--licenses':
    for (const file of ['LICENSE.txt', 'THIRD-PARTY-NOTICES.txt']) {
      console.log(fs.readFileSync(path.join(__dirname, file), 'utf8'));
    }
    break;
  case undefined:
  case '--stdio':
    if (!args.length) process.argv.push('--stdio');
    require('./out/server.js');
    break;
  default:
    console.error(usage);
    process.exitCode = 2;
}

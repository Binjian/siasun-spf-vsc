// Run against an installed desktop VS Code without using the developer's profile.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const project = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spf-host-'));
const executable = process.env.CODE_EXECUTABLE ||
  (fs.existsSync('/usr/share/code/code') ? '/usr/share/code/code' : 'code');
try {
  const folder = path.join(tmp, 'jobs');
  fs.mkdirSync(folder);
  const env = { ...process.env, SPF_TEST_ROOT: tmp };
  // Avoid routing the test back to the workbench that launched this terminal.
  delete env.VSCODE_IPC_HOOK_CLI;
  delete env.VSCODE_PORTABLE;
  delete env.ELECTRON_RUN_AS_NODE;
  let extension = project;
  if (process.argv.includes('--vsix')) {
    const { name, version } = require('../package.json');
    const cli = process.env.CODE_CLI || (fs.existsSync('/usr/share/code/bin/code') ? '/usr/share/code/bin/code' : 'code');
    const location = path.join(tmp, 'installed');
    const install = spawnSync(cli, [
      '--user-data-dir=' + path.join(tmp, 'installer-profile'), '--extensions-dir=' + location,
      '--install-extension', path.join(project, name + '-' + version + '.vsix'),
    ], { env, stdio: 'inherit', timeout: 60000 });
    if (install.error) throw install.error;
    if (install.status !== 0) throw new Error('VSIX installation failed.');
    const installed = fs.readdirSync(location, { withFileTypes: true })
      .find(item => item.isDirectory() && item.name.endsWith('.' + name + '-' + version));
    if (!installed) throw new Error('VSIX installation directory not found.');
    extension = path.join(location, installed.name);
  }
  const result = spawnSync(executable, [
    '--disable-extensions', '--disable-updates', '--disable-telemetry',
    '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes',
    '--user-data-dir=' + path.join(tmp, 'profile'),
    '--extensions-dir=' + path.join(tmp, 'extensions'),
    '--extensionDevelopmentPath=' + extension,
    '--extensionTestsPath=' + path.join(project, 'test/host.js'),
    folder,
  ], { env, stdio: 'inherit', timeout: 90000 });
  if (result.error) throw result.error;
  // A CLI wrapper can return success without ever running the extension tests.
  if (result.status !== 0 || !fs.existsSync(path.join(tmp, 'passed'))) {
    throw new Error(`VS Code smoke tests failed or did not run (exit ${result.status}).`);
  }
  console.log('VS Code smoke tests passed.');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}

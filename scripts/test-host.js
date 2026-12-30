// Run against an installed desktop VS Code without using the developer's profile.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const project = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spf-host-'));
const executable = process.env.CODE_EXECUTABLE ||
  (fs.existsSync('/usr/share/code/code') ? '/usr/share/code/code' : 'code');
// Keep installer and editor output together without a child-process buffer limit.
const log = path.join(tmp, 'vscode.log');
const verbose = process.argv.includes('--verbose');
const fd = verbose ? undefined : fs.openSync(log, 'w');
const stdio = verbose ? 'inherit' : ['ignore', fd, fd];
try {
  const folder = path.join(tmp, 'jobs');
  fs.mkdirSync(folder);
  // --disable-extensions still leaves VS Code's built-in agent services active.
  const profile = path.join(tmp, 'profile');
  fs.mkdirSync(path.join(profile, 'User'), { recursive: true });
  fs.writeFileSync(path.join(profile, 'User', 'settings.json'), JSON.stringify({
    'chat.disableAIFeatures': true,
    'chat.remoteAgentHostsEnabled': false,
    'siasunSpf.pythonPath': process.env.SPF_NOTEBOOK_TEST_PYTHON || '',
  }));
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
    // Windows code.cmd runs the editor's bundled cli.js as Node. Invoke it
    // directly when supplied so paths with spaces need no shell quoting.
    const script = cli.endsWith('.js');
    const install = spawnSync(script ? executable : cli, [
      ...(script ? [cli] : []),
      '--user-data-dir=' + path.join(tmp, 'installer-profile'), '--extensions-dir=' + location,
      '--install-extension', path.join(project, name + '-' + version + '.vsix'),
    ], { env: script ? { ...env, ELECTRON_RUN_AS_NODE: '1' } : env, stdio, timeout: 60000 });
    if (install.error) throw install.error;
    if (install.status !== 0) throw new Error('VSIX installation failed.');
    const installed = fs.readdirSync(location, { withFileTypes: true })
      .find(item => item.isDirectory() && item.name.endsWith('.' + name + '-' + version));
    if (!installed) throw new Error('VSIX installation directory not found.');
    extension = path.join(location, installed.name);
  }
  const result = spawnSync(executable, [
    '--disable-extensions', '--disable-updates', '--disable-telemetry', '--disable-experiments',
    '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes',
    '--user-data-dir=' + profile,
    '--extensions-dir=' + path.join(tmp, 'extensions'),
    '--extensionDevelopmentPath=' + extension,
    '--extensionTestsPath=' + path.join(project, 'test/host.js'),
    folder,
  ], { env, stdio, timeout: 180000 });
  if (result.error) throw result.error;
  // A CLI wrapper can return success without ever running the extension tests.
  if (result.status !== 0 || !fs.existsSync(path.join(tmp, 'passed'))) {
    throw new Error(`VS Code smoke tests failed or did not run (exit ${result.status}).`);
  }
  if (!verbose && process.platform === 'linux' &&
      /inotify_init.*Too many open files|EMFILE:.*watch/.test(fs.readFileSync(log, 'utf8'))) {
    console.warn('VS Code could not start some file watchers (EMFILE). Check fs.inotify.max_user_instances. See docs/development.md.');
  }
  console.log('VS Code smoke tests passed.');
} catch (error) {
  if (!verbose) process.stderr.write(fs.readFileSync(log));
  throw error;
} finally {
  if (fd !== undefined) fs.closeSync(fd);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}

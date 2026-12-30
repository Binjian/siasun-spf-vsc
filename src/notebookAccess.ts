import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import * as path from 'node:path';
import type * as VSCode from 'vscode';
import type { Dialect } from './catalog';
import { LibraryCatalog, runLibraryTool } from './editorTools';
import { describe } from './libraryCommands';
import { libraryCatalog } from './libraryLanguage';
import type { Permissions } from './notebookKernel';

export interface Access {
  permissions: Permissions;
  catalog?: LibraryCatalog;
  hashes?: Record<string, string>;
}
type Reviewed = { doc: VSCode.TextDocument; manifest: string; link: 'static' | 'dynamic' };

export async function verifyAccess(access: Access) {
  if (!access.permissions.manifest) return;
  const hashes = Object.entries(access.hashes ?? {});
  const changed = new Error('The SDK changed or is unavailable. Review notebook permissions again.');
  if (!hashes.length) throw changed;
  for (const [file, digest] of hashes) {
    const hash = createHash('sha256');
    try {
      for await (const chunk of createReadStream(file)) hash.update(chunk);
    } catch {
      throw changed;
    }
    if (hash.digest('hex') !== digest) throw changed;
  }
}

// Only the user can supply a manifest. Never treat cell text, notebook metadata,
// a file editor's previous approval or the parent process environment as consent.
export async function reviewAccess(
  vscode: typeof VSCode, python: string, dialect: Dialect, previous: Reviewed[],
  valid: () => boolean, tool = runLibraryTool,
): Promise<Access | undefined> {
  const { window, workspace } = vscode;
  const current = () => workspace.isTrusted && valid();
  if (!current()) return;
  const choice = await window.showQuickPick([
    { label: 'No SDK', review: undefined, browse: false },
    { label: 'Select a local SDK manifest…', review: undefined, browse: true },
    ...previous.map(review => ({
      label: 'Reuse ' + path.basename(review.doc.fileName) + ' · ' + review.link,
      description: review.manifest, review, browse: false,
    })),
  ], { title: 'Choose an SDK for this ' + dialect.toUpperCase() + ' notebook' });
  if (!choice || !current()) return;
  let manifest = choice.review?.manifest;
  let link = choice.review?.link;
  if (choice.browse) {
    const [uri] = await window.showOpenDialog({
      title: 'Select a trusted SPF+ SDK', filters: { 'SPF+ libraries': ['toml'] }, canSelectMany: false,
    }) ?? [];
    if (!uri || !current()) return;
    if (uri.scheme !== 'file') throw new Error('Choose a local TOML manifest.');
    manifest = uri.fsPath;
    const selected = await window.showQuickPick(['static', 'dynamic'], { title: 'Pin SDK linkage for this session' });
    if ((selected !== 'static' && selected !== 'dynamic') || !current()) return;
    link = selected;
  }

  const permissions: Permissions = {};
  const access: Access = { permissions };
  let detail = dialect.toUpperCase();
  if (manifest && link) {
    detail += ' · ' + link + ' · ' + manifest;
    if (await window.showWarningMessage('Inspect this SDK with Clang?', {
      modal: true, detail: detail + '\nRead the manifest, headers and selected binaries using local tools. Only inspect trusted SDKs.',
    }, 'Inspect Headers') !== 'Inspect Headers' || !current()) return;
    const inspection = await tool(python, { mode: 'inspect-sdk', source: '', dialect, manifest, link });
    if (!current()) return;
    if (inspection.error) throw new Error(inspection.error);
    const catalog = libraryCatalog(inspection.libraries);
    const files = Object.keys(inspection.hashes ?? {});
    if (!catalog || !Object.keys(catalog).length || !files.length ||
        Object.values(catalog).some(lib => lib.link !== link)) throw new Error('No matching SDK signatures or file hashes.');
    const libraries = await window.showQuickPick(Object.keys(catalog), {
      canPickMany: true, title: 'Libraries allowed to run · leave empty for inspection only',
    });
    if (!libraries || !current() || libraries.some(name => !Object.hasOwn(catalog, name))) return;
    Object.assign(permissions, { manifest, link, libraries });
    access.catalog = catalog;
    access.hashes = inspection.hashes;
    detail += '\n' + describe(catalog) + '\nSDK files\n' + files.join('\n') +
      '\n\nLibraries allowed to run · ' + (libraries.join(', ') || 'none');
  }

  const choices = ['python', 'rust', 'c', 'cpp'];
  const hosts = await window.showQuickPick(choices, {
    title: 'Inline HOST languages allowed to run · leave empty to disable all', canPickMany: true,
  });
  if (!hosts || !current() || hosts.some(name => !choices.includes(name))) return;
  permissions.hosts = hosts;
  detail += '\nInline HOST languages · ' + (hosts.join(', ') || 'none') +
    '\n\nThis clears registers and jobs. Permissions apply to all cells in this notebook until restart or close. ' +
    'Approved code runs with your account privileges and can access files and the network.';
  if (await window.showWarningMessage('Replace this notebook session?', {
    modal: true, detail,
  }, 'Start Fresh Session') !== 'Start Fresh Session' || !current()) return;
  await verifyAccess(access);
  if (current()) return access;
}

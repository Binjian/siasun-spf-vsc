import type * as VSCode from 'vscode';
import type { Dialect } from './catalog';
import { notebookId, plusOptionError } from './notebookLanguage';
import { plusId } from './plus';

const nativeId = 'siasun-spf';
const notebookType = 'jupyter-notebook';

// Match SPFSession._body. Native job sections and NOP/END need an isolated
// %%program cell. A bare fragment shares the current kernel's registers.
function describeSource(source: string, languageId: string) {
  if (languageId !== nativeId && languageId !== plusId) throw new Error('Open an SPF or SPF+ source editor.');
  if (!source.trim()) throw new Error('Expected non-empty SPF or SPF+ source.');
  let program = false, hosted = false, libraries = false, insideHost = false;
  for (const row of source.split(/\r\n?|\n/)) {
    if (insideHost) {
      if (/^ENDHOST\b/.test(row)) insideHost = false;
      continue;
    }
    const line = row.trimStart();
    if (line.startsWith('%')) throw new Error('Notebook commands cannot be converted as source.');
    if (/^HOST\b/i.test(line)) insideHost = hosted = true;
    if (/^IMPORT\s+LIBRARY\b/i.test(line)) libraries = true;
    if (/^(?:#|(?:NOP|END)\b)/.test(line)) program = true;
  }
  if (languageId === nativeId && (hosted || libraries)) {
    throw new Error('Use SPF+ for HOST and IMPORT LIBRARY declarations.');
  }
  return { program, hosted, libraries };
}

export function sourceToCell(source: string, languageId: string): string {
  const { program, hosted, libraries } = describeSource(source, languageId);
  const eol = source.match(/\r\n?|\n/)?.[0] ?? '\n';
  if (languageId === plusId) {
    // Request the syntax the kernel expects. Local execution grants, SDK
    // paths and environment settings are deliberately absent from the file.
    return '%%plus' + (hosted ? ' --hosted' : '') + (libraries ? ' --libraries' : '') + eol + source;
  }
  return program ? '%%program' + eol + source : source;
}

interface CodeCell {
  index: number;
  languageId: string;
  source: string;
  tags?: readonly string[];
}

function decodeCell(cell: CodeCell) {
  if (cell.languageId !== notebookId) throw new Error('Only SPF code cells can be converted.');
  if (cell.tags?.some(tag => tag.startsWith('spf-') && tag !== 'spf-export' && tag !== 'spf-hide')) {
    throw new Error('This cell has a notebook-specific SPF role.');
  }
  const first = /^[^\r\n]*(?:\r\n?|\n|$)/.exec(cell.source)![0];
  const header = first.trim();
  const body = cell.source.slice(first.length);
  if (/^%%plus(?:[ \t]|$)/.test(header)) {
    const options = header.split(/\s+/).slice(1);
    const error = plusOptionError(options);
    if (error) throw new Error(error);
    const { hosted, libraries } = describeSource(body, plusId);
    if (options.includes('--hosted') !== hosted || options.includes('--libraries') !== libraries) {
      throw new Error('Check --hosted and --libraries against the SPF+ declarations.');
    }
    const settings = options.includes('--scratch') || options.includes('--link');
    return { languageId: plusId, content: body, settings };
  }
  if (header === '%%program') {
    if (!describeSource(body, nativeId).program) throw new Error('Expected a complete job after %%program.');
    return { languageId: nativeId, content: body, settings: false };
  }
  if (describeSource(cell.source, nativeId).program) {
    throw new Error('Use %%program for a complete native job.');
  }
  return { languageId: nativeId, content: cell.source, settings: false };
}

// Copy source into separate drafts. Merging fragments can change labels
// and control flow. The kernel's tagged job exporter handles verification.
export function notebookToSource(cells: readonly CodeCell[]) {
  const drafts = cells.filter(cell => cell.source.trim()).map(cell => {
    try {
      return decodeCell(cell);
    } catch (error) {
      throw new Error('Cell ' + (cell.index + 1) + ' — ' + (error as Error).message);
    }
  });
  if (!drafts.length) throw new Error('No non-empty SPF code cells to convert.');
  if (drafts.some(draft => draft.languageId !== drafts[0].languageId)) {
    throw new Error('Separate native SPF and SPF+ cells before converting this notebook.');
  }
  return drafts;
}

export function registerNotebookConversion(
  vscode: typeof VSCode, context: VSCode.ExtensionContext,
  dialect: (doc: VSCode.TextDocument) => Dialect | Promise<Dialect>,
  notebookDialect: (book: VSCode.NotebookDocument) => Dialect | undefined,
  openProgram: (target: Dialect, content: string, languageId?: string) => Promise<void>,
) {
  const { commands, window, workspace } = vscode;

  async function toNotebook(input?: VSCode.TextDocument | VSCode.Uri) {
    try {
      const doc = !input ? window.activeTextEditor?.document : 'getText' in input ? input :
        workspace.textDocuments.find(item => item.uri.toString() === input.toString());
      if (!doc || doc.isClosed || doc.uri.scheme === 'vscode-notebook-cell') {
        throw new Error('Open an SPF or SPF+ source editor.');
      }
      const target = await dialect(doc);
      if (doc.isClosed) return;
      const source = sourceToCell(doc.getText(), doc.languageId);
      const data = new vscode.NotebookData([
        new vscode.NotebookCellData(vscode.NotebookCellKind.Code, source, notebookId),
      ]);
      data.metadata = { metadata: { kernelspec: {
        name: 'siasun-spf-' + target, display_name: 'SIASUN SPF ' + target.toUpperCase(), language: 'spf',
      } } };
      const book = await workspace.openNotebookDocument(notebookType, data);
      await window.showNotebookDocument(book, { preview: false });
    } catch (error) {
      void window.showWarningMessage('Cannot create SPF notebook. ' + (error as Error).message);
    }
  }

  async function fromNotebook(input?: VSCode.NotebookDocument | VSCode.Uri) {
    try {
      const book = !input ? window.activeNotebookEditor?.notebook : 'getCells' in input ? input :
        workspace.notebookDocuments.find(item => item.uri.toString() === input.toString());
      if (!book || book.isClosed || book.notebookType !== notebookType) throw new Error('Open an SPF Jupyter notebook.');
      const target = notebookDialect(book);
      if (!target) throw new Error('Select the SIASUN SPF RC4 or RC5 kernel first.');
      const version = book.version;
      const drafts = notebookToSource(book.getCells().filter(cell => cell.kind === vscode.NotebookCellKind.Code)
        .map(cell => ({
          index: cell.index, languageId: cell.document.languageId, source: cell.document.getText(),
          tags: cell.metadata.metadata?.tags,
        })));
      const warnings = [];
      if (drafts.length > 1) {
        warnings.push('Open ' + drafts.length + ' separate source editors? Notebook state is not shared.');
      }
      if (drafts.some(draft => draft.settings)) {
        warnings.push('Notebook --scratch and --link settings will be omitted. Review these before running.');
      }
      if (warnings.length) {
        const action = drafts.length > 1 ? 'Open Drafts' : 'Open Draft';
        if (await window.showWarningMessage(warnings.join(' '), { modal: true }, action) !== action) return;
        if (book.isClosed || version !== book.version || target !== notebookDialect(book)) {
          throw new Error('Notebook or kernel changed. Review the cells and try again.');
        }
      }
      for (const draft of drafts) {
        if (draft.languageId === plusId) await openProgram(target, draft.content, plusId);
        else await openProgram(target, draft.content);
      }
    } catch (error) {
      void window.showWarningMessage('Cannot convert SPF notebook. ' + (error as Error).message);
    }
  }

  context.subscriptions.push(
    commands.registerCommand('siasunSpf.toNotebook', toNotebook),
    commands.registerCommand('siasunSpf.fromNotebook', fromNotebook),
  );
}

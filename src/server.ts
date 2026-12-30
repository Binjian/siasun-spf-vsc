import { createConnection, Location, Range, TextDocuments, TextDocumentSyncKind } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { createAnalyzer } from './analysis';
import type { Dialect } from './catalog';
import type { FormatOptions } from './formatter';
import { SpfDocument } from './service';
import { plusId } from './plus';
import { notebookId } from './notebookLanguage';
import { libraryCatalog } from './libraryLanguage';

const connection = createConnection();
const documents = new TextDocuments(TextDocument);
let analyzer: Awaited<ReturnType<typeof createAnalyzer>>;
let canConfigure = false;
let snippets = false;
let versionedEdits = false;
let workspaceJobs = false;
let workspaceDefinitions = false;

connection.onInitialize(async ({ capabilities, initializationOptions }) => {
  workspaceJobs = initializationOptions?.workspaceJobs === true;
  workspaceDefinitions = initializationOptions?.workspaceDefinitions === true;
  canConfigure = capabilities.workspace?.configuration === true;
  versionedEdits = capabilities.workspace?.workspaceEdit?.documentChanges === true;
  snippets = capabilities.textDocument?.completion?.completionItem?.snippetSupport === true;
  analyzer = await createAnalyzer();
  return {
    capabilities: {
      textDocumentSync: { openClose: true, change: TextDocumentSyncKind.Incremental },
      completionProvider: { triggerCharacters: [' ', '[', '#', '=', '"', '.', '%', '-'] },
      signatureHelpProvider: { triggerCharacters: [' ', '=', '(', ','] },
      hoverProvider: true,
      definitionProvider: true,
      referencesProvider: true,
      renameProvider: capabilities.textDocument?.rename?.prepareSupport ? { prepareProvider: true } : true,
      documentSymbolProvider: true,
      documentFormattingProvider: true,
      documentRangeFormattingProvider: true,
    },
  };
});

async function configure(document: TextDocument) {
  const settings = canConfigure
    ? await connection.workspace.getConfiguration({ scopeUri: document.uri, section: 'siasunSpf' })
    : undefined;
  const dialect = settings?.dialect === 'rc4' ? 'rc4' : 'rc5';
  const aliases = new Set<string>(Array.isArray(settings?.profileNames) ? settings.profileNames : []);
  const libraries = document.languageId === plusId || document.languageId === notebookId
    ? libraryCatalog(settings?.libraryCatalog) : undefined;
  return { service: new SpfDocument(document, dialect, analyzer, aliases, libraries),
    diagnostics: settings?.diagnostics !== false };
}

const sessions = new Map<string, ReturnType<typeof configure>>();
const timers = new Map<string, NodeJS.Timeout>();

// Wait for per-file settings without using a stale dialect, offset or document
// if another notification arrives while the client is answering.
async function withDocument<T>(uri: string, run: (service: SpfDocument, diagnostics: boolean) => T | Promise<T>) {
  const document = documents.get(uri);
  if (!document) return null;
  let session = sessions.get(uri);
  if (!session) {
    session = configure(document);
    sessions.set(uri, session);
  }
  const version = document.version;
  const state = await session.catch(() => undefined);
  if (sessions.get(uri) !== session) return null;
  if (!state) {
    // Retry on the next request or edit. Never format with a guessed dialect.
    sessions.delete(uri);
    connection.console.error('Could not load SPF settings. Will retry on the next request.');
    await connection.sendDiagnostics({ uri, diagnostics: [] });
    return null;
  }
  if (document.version !== version) return null;
  const result = await run(state.service, state.diagnostics);
  return sessions.get(uri) === session && document.version === version ? result : null;
}

function cancelCheck(uri: string) {
  clearTimeout(timers.get(uri));
  timers.delete(uri);
}

function check(document: TextDocument) {
  const { uri } = document;
  cancelCheck(uri);
  void withDocument(uri, (service, enabled) => connection.sendDiagnostics({
    uri, version: document.version, diagnostics: enabled ? service.diagnostics() : [],
  })).catch(() => connection.console.error('Could not publish SPF diagnostics.'));
}

function refresh(document: TextDocument) {
  sessions.delete(document.uri);
  check(document);
}

connection.onDidChangeConfiguration(() => documents.all().forEach(refresh));
documents.onDidChangeContent(({ document }) => {
  const { uri } = document;
  // TextDocuments fires this event on initial open as well as on edits.
  if (!sessions.has(uri)) return check(document);
  cancelCheck(uri);
  timers.set(uri, setTimeout(() => check(document), 200));
});
documents.onDidClose(({ document: { uri } }) => {
  cancelCheck(uri);
  sessions.delete(uri);
  void connection.sendDiagnostics({ uri, diagnostics: [] });
});

function openJobs(uri: string) {
  return documents.keys().flatMap(key => {
    if (key === uri || !/\.(spf|txt)$/i.test(key)) return [];
    try {
      return [decodeURIComponent(new URL(key).pathname.split('/').pop()!)];
    } catch {
      return [];
    }
  });
}

// A notebook CALL targets jobs defined with %%job in the same notebook.
// VS Code encodes the cell handle in the fragment of a notebook cell URI.
function notebookJobs(uri: string, service: SpfDocument) {
  if (!uri.startsWith('vscode-notebook-cell:')) return [];
  const parent = uri.split('#', 1)[0];
  return documents.all().flatMap(doc => {
    if (doc.languageId !== notebookId || !doc.uri.startsWith(parent + '#')) return [];
    const header = doc.getText(Range.create(0, 0, 1, 0)).trimEnd();
    const name = service.notebookJob(header);
    if (!name) return [];
    const start = header.lastIndexOf(name);
    return [{ name, location: Location.create(doc.uri, Range.create(0, start, 0, start + name.length)) }];
  });
}

connection.onCompletion(({ textDocument: { uri }, position }, token) =>
  withDocument(uri, async service => {
    if (!service.needsJobs(position)) return service.completions(position, snippets);
    if (service.notebook) return service.completions(position, snippets, notebookJobs(uri, service).map(job => job.name));
    const jobs = workspaceJobs
      ? await connection.sendRequest<string[]>('siasunSpf/jobNames', { uri }, token).catch(() => openJobs(uri))
      : openJobs(uri);
    return token.isCancellationRequested ? [] : service.completions(position, snippets, jobs);
  }));
connection.onSignatureHelp(({ textDocument, position }) =>
  withDocument(textDocument.uri, service => service.signatureHelp(position)));
connection.onHover(({ textDocument, position }) =>
  withDocument(textDocument.uri, service => service.hover(position)));
connection.onDefinition(({ textDocument: { uri }, position }, token) =>
  withDocument(uri, async service => {
    const name = service.jobAt(position);
    if (!name) return service.definitions(position);
    if (service.notebook) return notebookJobs(uri, service).filter(job => job.name === name).map(job => job.location);
    // Resolve only against client-supplied workspace files or open documents.
    // Never interpret a source operand as a file path or a URI.
    const candidates = workspaceDefinitions
      ? await connection.sendRequest<string[]>('siasunSpf/jobLocations', { uri }, token).catch(() => [])
      : [];
    const matches = new Set<string>();
    for (const key of [...documents.keys(), ...candidates]) {
      try {
        const base = decodeURIComponent(new URL(key).pathname.split('/').pop()!);
        if (base === name || (!name.includes('.') && base.replace(/\.(spf|txt)$/i, '') === name)) {
          if (/\.(spf|txt)$/i.test(base)) matches.add(key);
        }
      } catch { /* Ignore non-file document identifiers. */ }
    }
    return token.isCancellationRequested ? [] : [...matches].map(key => Location.create(key, Range.create(0, 0, 0, 0)));
  }));
connection.onReferences(({ textDocument, position, context }) =>
  withDocument(textDocument.uri, service => service.references(position, context.includeDeclaration)));
connection.onPrepareRename(({ textDocument, position }) =>
  withDocument(textDocument.uri, service => service.prepareRename(position)));
connection.onRenameRequest(({ textDocument, position, newName }) =>
  withDocument(textDocument.uri, service => service.rename(position, newName, versionedEdits)));
connection.onDocumentSymbol(({ textDocument }) =>
  withDocument(textDocument.uri, service => service.symbols()));
connection.onDocumentFormatting(({ textDocument, options }) =>
  withDocument(textDocument.uri, service => service.format(options)));
connection.onDocumentRangeFormatting(({ textDocument, options, range }) =>
  withDocument(textDocument.uri, service => service.format(options, range)));

// Opening a file determines its settings. These requests use the synchronized
// snapshot directly, without waiting for workspace/configuration to return.
interface Snapshot { uri: string; version: number }
// Inspect proposed text without changing the live document or its diagnostics.
connection.onRequest('siasunSpf/guidanceInfo', ({ uri, version, dialect, candidate }: Snapshot & {
  dialect: Dialect; candidate?: string;
}) => {
  const doc = documents.get(uri);
  if (!doc || doc.version !== version || doc.languageId === plusId || doc.languageId === notebookId ||
      (dialect !== 'rc4' && dialect !== 'rc5') || (candidate !== undefined && typeof candidate !== 'string')) return null;
  const { labels, issues } = analyzer.analyze(candidate ?? doc.getText(), dialect);
  return { labels: labels.filter(label => label.definition).map(label => label.name), issue: issues[0]?.message };
});
connection.onRequest('siasunSpf/prepareDocument', ({ uri, version, options }: Snapshot & { options?: FormatOptions }) => {
  const doc = documents.get(uri);
  if (!doc || doc.version !== version || doc.languageId === plusId || doc.languageId === notebookId) return null;
  const text = doc.getText();
  const dialect = analyzer.infer(text);
  return { dialect, edits: options ? analyzer.format(text, dialect ?? 'rc5', options) : [] };
});
connection.onRequest('siasunSpf/rewriteDialect', ({ uri, version, from, options, includeDetails }: Snapshot & {
  from: Dialect; options: FormatOptions; includeDetails?: boolean;
}) => {
  const doc = documents.get(uri);
  if (!doc || doc.version !== version || doc.languageId === plusId || doc.languageId === notebookId ||
      (from !== 'rc4' && from !== 'rc5')) return null;
  const plan = analyzer.planRewrite(doc.getText(), from, options);
  // Keep the original edit-array response for existing standalone clients.
  if (includeDetails) return plan;
  return 'edits' in plan ? plan.edits : null;
});

connection.onShutdown(() => {
  timers.forEach(clearTimeout);
  sessions.clear();
  analyzer.dispose();
});
documents.listen(connection);
connection.listen();

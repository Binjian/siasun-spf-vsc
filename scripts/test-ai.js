// Opt in only on an approved, isolated server. Public checks consume eight or ten
// generations. The legacy service may retain one-shot questions.
const { randomUUID } = require('node:crypto');
const { ask, draftInSession, endpoint, getAccount, isPublic } = require('../out/backend');
const { identifier, json, record } = require('../out/transport');
const { WorkspaceClient } = require('../out/workspaces');

const question = 'What do NOP and END mean in SPF?';
const generate = 'Write the minimal SPF program consisting of NOP followed by END. Include no other instructions or comments.';
const deadline = () => AbortSignal.timeout(180000);

function checkProgram(program) {
  if (!program || !/^NOP\r?\nEND$/.test(program.code.trim())) {
    throw new Error('The draft contained unexpected instructions.');
  }
}

async function legacy(base, token, dialect) {
  const reply = await json(base + '/coding/sessions', token, deadline(), 'POST', { user_id: randomUUID() });
  const id = identifier(record(reply).session_id);
  try {
    checkProgram(await draftInSession(base, token, dialect, generate, deadline(), id));
  } finally {
    await json(base + '/coding/sessions/' + id, token, deadline(), 'DELETE');
  }
}

async function workspace(base, token, dialect, mode) {
  const client = new WorkspaceClient(base, token, deadline());
  const input = { dialect, prompt: question };
  if (mode === 'generic') input.prompt = generate;
  if (mode === 'analysis') input.prompt = 'NOP\nEND';
  if (mode === 'template') {
    const labels = await client.categories(dialect);
    input.category = labels.palletizing ? 'palletizing' : Object.keys(labels).find(key => key !== 'NA');
    if (!input.category) throw new Error('No concrete template category available.');
    input.prompt = 'Show one complete documented task program for the selected category and explain the template.';
  }

  const { id } = await client.create(mode, 'Synthetic SPF smoke test');
  try {
    const live = await client.stream(mode, id, input, () => {});
    const [stored] = await client.read(mode, id);
    if (!stored || live.id !== stored.id) throw new Error('Missing saved turn.');
    for (const turn of [live, stored]) {
      if (turn.status !== 'Complete' || turn.dialect !== dialect || !turn.text.trim()) {
        throw new Error('Incomplete response.');
      }
      if (mode === 'generic') checkProgram(turn.programs[0]);
      if (mode === 'template' && !turn.programs.length) throw new Error('No validated template expansion.');
      if (mode === 'analysis' && (turn.original !== input.prompt || !turn.annotated)) {
        throw new Error('Analysis did not match the source.');
      }
    }
  } finally {
    await new WorkspaceClient(base, token, deadline()).remove(mode, id);
  }
}

async function smoke(url, token, log = console.log) {
  if (!url || !token) throw new Error('Set SPF_AI_TEST_URL and SPF_AI_TEST_TOKEN to run the live AI smoke test.');
  const base = endpoint(url);
  const personal = isPublic(base);
  const canAsk = !personal || (await getAccount(base, token, deadline())).capabilities.includes('ask');
  for (const dialect of ['rc4', 'rc5']) {
    if (canAsk) {
      await ask(base, token, dialect, question, deadline());
      log(dialect, 'received a complete answer');
    }
    if (!personal) {
      await legacy(base, token, dialect);
      log(dialect, 'verified a legacy draft');
      continue;
    }
    for (const mode of ['general', 'generic', 'template', 'analysis']) {
      await workspace(base, token, dialect, mode);
      log(dialect, mode, 'verified a saved turn and removed the test session');
    }
  }
}

module.exports = { smoke };
if (require.main === module) {
  smoke(process.env.SPF_AI_TEST_URL, process.env.SPF_AI_TEST_TOKEN).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

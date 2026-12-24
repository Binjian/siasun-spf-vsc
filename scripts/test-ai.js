// Opt-in live test. Creates server records and consumes model quota.
// Run npm run compile first. Use an approved isolated server and test token.
const { ask, draft, endpoint } = require('../out/backend');

async function main() {
  const { SPF_AI_TEST_URL: url, SPF_AI_TEST_TOKEN: token } = process.env;
  if (!url || !token) {
    throw new Error('Set SPF_AI_TEST_URL and SPF_AI_TEST_TOKEN to run the live AI smoke test.');
  }
  const base = endpoint(url);
  for (const dialect of ['rc4', 'rc5']) {
    await ask(base, token, dialect, 'What do NOP and END mean in SPF?', AbortSignal.timeout(180000));
    console.log(dialect, 'received a complete answer');
    const result = await draft(base, token, dialect,
      'Write the minimal SPF program consisting of NOP followed by END. Include no other instructions or comments.',
      AbortSignal.timeout(180000));
    if (!/^NOP\s*\r?\nEND$/.test(result.code.trim())) throw new Error('The draft contained unexpected instructions.');
    console.log(dialect, 'received a validated NOP/END program');
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

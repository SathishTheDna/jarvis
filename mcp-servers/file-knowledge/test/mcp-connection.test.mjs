// Validates: MCP handshake, tool list, `search` result shape, input validation, offline path.
// Run (server must be up): node mcp-servers/file-knowledge/test/mcp-connection.test.mjs
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import assert from 'node:assert/strict';

const ENDPOINT = process.env.FILE_KNOWLEDGE_MCP_URL ?? 'http://localhost:3020/mcp';

async function connect() {
  const client = new Client({ name: 'jarvis-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(ENDPOINT)));
  return client;
}

async function main() {
  const client = await connect();

  // 1. Handshake + tool discovery — exactly one tool, `search`.
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, ['search'], `unexpected tools: ${names}`);
  console.log('✓ handshake + single `search` tool exposed');

  // 2. search returns a well-formed { results: [...] } payload. The corpus may be
  //    empty (or ingestion disabled without an embeddings key), so an empty array
  //    is valid; any present result must carry content/metadata/score.
  const s = await client.callTool({ name: 'search', arguments: { query: 'welcome getting started', top_k: 3 } });
  const body = JSON.parse(s.content[0].text);
  assert(Array.isArray(body.results), 'search must return a results array');
  assert(body.results.length <= 3, 'search must honour top_k');
  for (const r of body.results) {
    assert(typeof r.content === 'string' && r.content.length > 0, 'result missing content');
    assert(r.metadata && typeof r.metadata === 'object', 'result missing metadata object');
    assert(typeof r.metadata.kind === 'string', 'result metadata missing kind');
    assert(typeof r.score === 'number' && Number.isFinite(r.score), 'result missing numeric score');
  }
  console.log(`✓ search returned a well-formed result set (${body.results.length} item(s))`);

  // 3. top_k is bounded — asking for one item returns at most one.
  const one = await client.callTool({ name: 'search', arguments: { query: 'welcome', top_k: 1 } });
  assert(JSON.parse(one.content[0].text).results.length <= 1, 'top_k=1 must return ≤1 result');
  console.log('✓ top_k bound honoured');

  // 4. Input validation: an empty query is rejected (structured error / thrown),
  //    never a crash — the schema requires a non-empty string.
  let rejected = false;
  try {
    const bad = await client.callTool({ name: 'search', arguments: { query: '' } });
    rejected = bad.isError === true;
  } catch {
    rejected = true;
  }
  assert(rejected, 'empty query should be rejected');
  console.log('✓ empty query rejected (input validation)');

  await client.close();

  // 5. Offline path: connecting to a dead endpoint must throw a catchable error
  //    (the HOST converts this into an injected "offline" status — see /api/chat).
  let offlineHandled = false;
  try {
    const dead = new Client({ name: 'jarvis-test', version: '1.0.0' });
    await dead.connect(new StreamableHTTPClientTransport(new URL('http://localhost:3999/mcp')));
  } catch {
    offlineHandled = true;
  }
  assert(offlineHandled, 'offline endpoint should raise a catchable connection error');
  console.log('✓ offline endpoint raises a catchable error (host injects status)');

  console.log('\nALL MCP-CONNECTION ASSERTIONS PASSED');
}

main().catch((e) => { console.error('✗ MCP-CONNECTION FAILED:', e.message); process.exit(1); });

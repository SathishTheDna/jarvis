// File-Knowledge MCP connection test (Phase 3 — folder-as-a-corpus + universal search).
// Validates: single `search` tool; fail-closed corpora scoping via the out-of-band
// `x-jarvis-corpora` header; `GET /internal/corpora` token gate; absence of any write
// endpoint; input validation; offline path.
// Run (server must be up): node mcp-servers/file-knowledge/test/mcp-connection.test.mjs
//   Set INTERNAL_API_TOKEN to also exercise the token-authorized discovery path.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import assert from 'node:assert/strict';

const ENDPOINT = process.env.FILE_KNOWLEDGE_MCP_URL ?? 'http://localhost:3020/mcp';
const BASE = ENDPOINT.replace(/\/mcp\/?$/, '');
const TOKEN = process.env.INTERNAL_API_TOKEN ?? '';

/** Encode a corpora list exactly as the Host does: base64 of JSON(string[]). */
function encodeCorpora(corpora) {
  return Buffer.from(JSON.stringify(corpora)).toString('base64');
}

/** Connect a client, optionally binding an `x-jarvis-corpora` header (as the Host does). */
async function connect(corpora) {
  const client = new Client({ name: 'jarvis-test', version: '1.0.0' });
  const headers = corpora === undefined ? undefined : { 'x-jarvis-corpora': encodeCorpora(corpora) };
  await client.connect(
    new StreamableHTTPClientTransport(new URL(ENDPOINT), headers ? { requestInit: { headers } } : undefined),
  );
  return client;
}

/** Run one `search` call under the given corpora binding and return the parsed body. */
async function searchWith(corpora, query, topK) {
  const client = await connect(corpora);
  try {
    const args = { query };
    if (topK !== undefined) args.top_k = topK;
    const res = await client.callTool({ name: 'search', arguments: args });
    return JSON.parse(res.content[0].text);
  } finally {
    await client.close();
  }
}

async function main() {
  // 1. Handshake + tool discovery — exactly one tool, `search`.
  const client = await connect(['probe']);
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, ['search'], `unexpected tools: ${names}`);
  console.log('✓ handshake + single `search` tool exposed');

  // 2. `search` returns a well-formed { results: [...] } payload; any present result
  //    must carry content/metadata (with corpus + kind)/score.
  const shape = await client.callTool({ name: 'search', arguments: { query: 'getting started', top_k: 3 } });
  const body = JSON.parse(shape.content[0].text);
  assert(Array.isArray(body.results), 'search must return a results array');
  assert(body.results.length <= 3, 'search must honour top_k');
  for (const r of body.results) {
    assert(typeof r.content === 'string' && r.content.length > 0, 'result missing content');
    assert(r.metadata && typeof r.metadata === 'object', 'result missing metadata object');
    assert(typeof r.metadata.corpus === 'string', 'result metadata missing corpus');
    assert(typeof r.metadata.kind === 'string', 'result metadata missing kind');
    assert(typeof r.score === 'number' && Number.isFinite(r.score), 'result missing numeric score');
  }
  console.log(`✓ search returned a well-formed result set (${body.results.length} item(s))`);

  // 3. top_k is bounded — asking for one item returns at most one.
  const one = await client.callTool({ name: 'search', arguments: { query: 'getting started', top_k: 1 } });
  assert(JSON.parse(one.content[0].text).results.length <= 1, 'top_k=1 must return ≤1 result');
  console.log('✓ top_k bound honoured');

  // 4. Input validation: an empty query is rejected (structured error / thrown), never a crash.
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

  // 5. Fail-closed corpora scoping: with NO `x-jarvis-corpora` header, the caller may
  //    search nothing, so the result set is always empty — regardless of ingested data.
  const noHeader = await searchWith(undefined, 'anything at all');
  assert(Array.isArray(noHeader.results) && noHeader.results.length === 0, 'no corpora header must yield empty results');
  console.log('✓ missing corpora header → empty results (fail-closed)');

  // 6. Unknown corpus → empty (the LLM/caller cannot reach data it was not granted).
  const unknown = await searchWith([`__no_such_corpus__${Date.now()}`], 'anything at all');
  assert(Array.isArray(unknown.results) && unknown.results.length === 0, 'unknown corpus must yield empty results');
  console.log('✓ unknown corpus → empty results (fail-closed scoping)');

  // 7. `GET /internal/corpora` is token-gated and READ-ONLY.
  const noTok = await fetch(`${BASE}/internal/corpora`);
  assert.equal(noTok.status, 401, `unauthenticated /internal/corpora must be 401 (got ${noTok.status})`);
  console.log('✓ /internal/corpora requires the internal token (401 without it)');

  let grantedCorpora = null;
  if (TOKEN) {
    const withTok = await fetch(`${BASE}/internal/corpora`, { headers: { 'x-internal-token': TOKEN } });
    assert.equal(withTok.status, 200, `authorized /internal/corpora must be 200 (got ${withTok.status})`);
    const payload = await withTok.json();
    assert(Array.isArray(payload.corpora), '/internal/corpora must return { corpora: string[] }');
    grantedCorpora = payload.corpora;
    console.log(`✓ token-authorized /internal/corpora → ${grantedCorpora.length} corpus folder(s)`);
  } else {
    console.log('… INTERNAL_API_TOKEN not set — token-authorized discovery case skipped');
  }

  // 8. No write surface: /internal/corpora exposes only GET; any mutating method → 404.
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const r = await fetch(`${BASE}/internal/corpora`, { method });
    assert.equal(r.status, 404, `${method} /internal/corpora must be 404 (no write endpoint), got ${r.status}`);
  }
  console.log('✓ no write endpoints — POST/PUT/DELETE/PATCH /internal/corpora → 404');

  // 9. Positive scoping (only when data exists): every hit from a granted corpus must
  //    belong to the granted set. Skipped when no corpus has ingested rows.
  if (grantedCorpora && grantedCorpora.length > 0) {
    const scoped = await searchWith(grantedCorpora, 'system data overview reference', 10);
    for (const r of scoped.results) {
      assert(grantedCorpora.includes(r.metadata.corpus), `hit from ungranted corpus ${r.metadata.corpus}`);
    }
    if (scoped.results.length > 0) {
      console.log(`✓ granted corpora return hits, all within the granted set (${scoped.results.length} hit(s))`);
    } else {
      console.log('… no ingested rows in any corpus — positive-hit check skipped');
    }
  }

  // 10. Offline path: connecting to a dead endpoint must throw a catchable error
  //     (the HOST converts this into an injected "offline" status — see /api/chat).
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

// Validates: MCP handshake, tool list, search_web shape, fetch_page_content markdown, offline path.
// Run (server must be up): node mcp-servers/web-search/test/mcp-connection.test.mjs
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import assert from 'node:assert/strict';

const ENDPOINT = process.env.WEB_SEARCH_MCP_URL ?? 'http://localhost:3010/mcp';

async function connect() {
  const client = new Client({ name: 'jarvis-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(ENDPOINT)));
  return client;
}

async function main() {
  const client = await connect();

  // 1. Handshake + tool discovery.
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, ['fetch_page_content', 'search_web'], `unexpected tools: ${names}`);
  console.log('✓ handshake + two tools exposed');

  // 2. search_web returns compact snippets only (no page bodies).
  const s = await client.callTool({ name: 'search_web', arguments: { query: 'model context protocol', max_results: 3 } });
  const results = JSON.parse(s.content[0].text);
  assert(Array.isArray(results) && results.length > 0, 'search_web returned no results');
  for (const r of results) {
    assert(r.title && r.url && 'snippet' in r, 'result missing title/url/snippet');
    assert(!('markdown' in r), 'search_web must NOT return page bodies');
  }
  console.log(`✓ search_web returned ${results.length} snippet(s)`);

  // 3. fetch_page_content returns clean markdown for a chosen URL.
  const f = await client.callTool({ name: 'fetch_page_content', arguments: { url: results[0].url } });
  const page = JSON.parse(f.content[0].text);
  assert(page.url === results[0].url && typeof page.markdown === 'string' && page.markdown.length > 0,
    'fetch_page_content returned no markdown');
  assert(!/<[a-z][\s\S]*>/i.test(page.markdown), 'markdown should not contain raw HTML tags');
  console.log('✓ fetch_page_content returned clean markdown');

  // 4. SSRF guard: internal URLs must be refused (structured error, not a crash).
  const ssrf = await client.callTool({ name: 'fetch_page_content', arguments: { url: 'http://169.254.169.254/latest/meta-data/' } });
  const ssrfBody = JSON.parse(ssrf.content[0].text);
  assert(ssrfBody.status === 'error' || ssrfBody.error, 'SSRF target should be refused');
  console.log('✓ SSRF target refused');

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

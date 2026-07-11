// CP7 unit test — MCP client infrastructure (fail-closed authorize + resilience).
// Pure and in-isolation: no DB, no network, no Next.js runtime. Verifies:
//   * authorize returns [] / empty for a user with no grants (least privilege),
//   * authorize fails CLOSED on a query error,
//   * authorize returns exactly the granted tools when grants exist,
//   * resilience.wrap() converts a thrown error / timeout into a status object
//     instead of re-throwing, and passes success values straight through.
//
// The MCP modules import `server-only`, whose default export throws outside a
// Server Component; run this test under the `react-server` condition so it
// resolves to the empty marker. Node 24 strips the TypeScript types on import.
//   Run from repo root:
//     node --conditions=react-server tests/mcp-infra.test.mjs
import assert from 'node:assert/strict';

import { authorizedToolIds, authorizeServers } from '../jarvis-app/lib/mcp/authorize.ts';
import { wrap, isUnavailable } from '../jarvis-app/lib/mcp/resilience.ts';

// A minimal fake of the PostgREST query builder: from().select().eq() resolves
// to the canned `{ data, error }` result, recording the filter it was given.
function fakeSupabase(result) {
  const calls = { table: null, userId: null };
  const builder = {
    from(table) {
      calls.table = table;
      return builder;
    },
    select() {
      return builder;
    },
    eq(_column, value) {
      calls.userId = value;
      return Promise.resolve(result);
    },
  };
  return { supabase: builder, calls };
}

const servers = [
  { id: 'tool-a', name: 'web-search', description: null, endpointUrl: 'http://a/mcp', rootFolderPath: '/a' },
  { id: 'tool-b', name: 'eng-docs', description: null, endpointUrl: 'http://b/mcp', rootFolderPath: '/b' },
];

async function testAuthorize() {
  // 1. No grants -> empty set (least privilege) and no servers authorized.
  {
    const { supabase } = fakeSupabase({ data: [], error: null });
    const ids = await authorizedToolIds(supabase, 'user-1');
    assert.equal(ids.size, 0, 'no-grant user must resolve to an empty tool set');

    const allowed = await authorizeServers(fakeSupabase({ data: [], error: null }).supabase, 'user-1', servers);
    assert.deepEqual(allowed, [], 'no-grant user must be authorized for zero servers');
    console.log('✓ authorize returns [] for a user with no grants');
  }

  // 2. Missing user id -> empty set, and the DB is never queried.
  {
    const { supabase, calls } = fakeSupabase({ data: [{ tool_id: 'tool-a' }], error: null });
    const ids = await authorizedToolIds(supabase, '');
    assert.equal(ids.size, 0, 'empty user id must resolve to an empty set');
    assert.equal(calls.table, null, 'no query should run for an empty user id');
    console.log('✓ authorize skips the query and returns [] for an empty user id');
  }

  // 3. Query error -> fail CLOSED (empty), never widen access.
  {
    const { supabase } = fakeSupabase({ data: null, error: { message: 'boom' } });
    const ids = await authorizedToolIds(supabase, 'user-1');
    assert.equal(ids.size, 0, 'a query error must fail closed to an empty set');

    const allowed = await authorizeServers(
      fakeSupabase({ data: null, error: { message: 'boom' } }).supabase,
      'user-1',
      servers,
    );
    assert.deepEqual(allowed, [], 'a query error must authorize zero servers');
    console.log('✓ authorize fails closed on a query error');
  }

  // 4. Real grants -> exactly those tools, filtered against the registry.
  {
    const { supabase, calls } = fakeSupabase({ data: [{ tool_id: 'tool-b' }], error: null });
    const ids = await authorizedToolIds(supabase, 'user-1');
    assert.deepEqual([...ids], ['tool-b'], 'grants must resolve to exactly the granted tool ids');
    assert.equal(calls.table, 'user_tool_access', 'grants must be read from user_tool_access');
    assert.equal(calls.userId, 'user-1', 'grants must be filtered by the requesting user id');

    const allowed = await authorizeServers(
      fakeSupabase({ data: [{ tool_id: 'tool-b' }], error: null }).supabase,
      'user-1',
      servers,
    );
    assert.deepEqual(allowed.map((s) => s.id), ['tool-b'], 'only granted servers pass the RBAC filter');
    console.log('✓ authorize returns exactly the granted servers');
  }
}

async function testResilience() {
  // 5. A thrown error becomes a status object (not a throw).
  {
    const result = await wrap('web-search', async () => {
      throw new Error('kaboom');
    });
    assert(isUnavailable(result), 'a thrown error must degrade to an unavailable status');
    assert.equal(result.status, 'unavailable');
    assert.equal(result.tool, 'web-search');
    assert.equal(result.reason, 'error');
    console.log('✓ wrap() converts a throw into { status: "unavailable", reason: "error" }');
  }

  // 6. A network-style error is classified as "offline".
  {
    const result = await wrap('web-search', async () => {
      const err = new Error('connect ECONNREFUSED 127.0.0.1:3010');
      err.code = 'ECONNREFUSED';
      throw err;
    });
    assert(isUnavailable(result));
    assert.equal(result.reason, 'offline', 'a connection-refused error must be reason "offline"');
    console.log('✓ wrap() classifies a connection failure as "offline"');
  }

  // 7. A call that outlives the timeout becomes reason "timeout" (no re-throw).
  {
    const result = await wrap(
      'web-search',
      () => new Promise(() => {}), // never resolves
      { timeoutMs: 25 },
    );
    assert(isUnavailable(result), 'a timeout must degrade to an unavailable status');
    assert.equal(result.reason, 'timeout');
    console.log('✓ wrap() converts a timeout into { status: "unavailable", reason: "timeout" }');
  }

  // 8. The timeout AbortSignal is surfaced to the wrapped fn.
  {
    let aborted = false;
    const result = await wrap(
      'web-search',
      (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
        }),
      { timeoutMs: 25 },
    );
    assert(aborted, 'the wrapped fn should observe the timeout abort signal');
    assert(isUnavailable(result));
    assert.equal(result.reason, 'timeout');
    console.log('✓ wrap() aborts the wrapped call on timeout');
  }

  // 9. Success passes straight through unchanged.
  {
    const result = await wrap('web-search', async () => ({ ok: true, hits: 3 }));
    assert(!isUnavailable(result), 'a successful call must pass through, not degrade');
    assert.deepEqual(result, { ok: true, hits: 3 });
    console.log('✓ wrap() passes a successful result through unchanged');
  }
}

async function main() {
  await testAuthorize();
  await testResilience();
  console.log('\nALL MCP-INFRA ASSERTIONS PASSED');
}

main().catch((e) => {
  console.error('✗ MCP-INFRA FAILED:', e.message);
  process.exit(1);
});

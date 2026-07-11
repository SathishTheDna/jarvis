// Validates: signup -> TOTP enroll -> aal1 blocked by RLS -> aal2 verified -> RLS allows self-read.
// Run: node tests/auth-flow.test.mjs   (loads jarvis-app/.env.local)
import { createClient } from '@supabase/supabase-js';
import { authenticator } from 'otplib';
import { config } from 'dotenv';
import assert from 'node:assert/strict';

config({ path: 'jarvis-app/.env.local' });

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
assert(url && anon && service, 'Missing Supabase env');

const email = `test_${Date.now()}@jarvis.local`;
const password = 'Test-Passw0rd!';

const admin = createClient(url, service, { auth: { autoRefreshToken: false, persistSession: false } });
const user = createClient(url, anon, { auth: { autoRefreshToken: false, persistSession: false } });

async function main() {
  // 1. Create a confirmed user via the admin API.
  const { data: created, error: cErr } = await admin.auth.admin.createUser({
    email, password, email_confirm: true,
  });
  assert(!cErr, `createUser failed: ${cErr?.message}`);
  console.log('✓ user created', created.user.id);

  // 2. Sign in -> aal1 session.
  const { data: signIn, error: sErr } = await user.auth.signInWithPassword({ email, password });
  assert(!sErr, `signIn failed: ${sErr?.message}`);
  const aal1 = signIn.session;
  console.log('✓ signed in (aal1)');

  // 3. At aal1, a restrictive aal2 RLS policy must block reads of public.users.
  const { data: blocked } = await user.from('users').select('*');
  assert((blocked ?? []).length === 0, 'RLS should block user rows at aal1');
  console.log('✓ RLS blocks data at aal1');

  // 4. Enroll a TOTP factor.
  const { data: enroll, error: eErr } = await user.auth.mfa.enroll({ factorType: 'totp' });
  assert(!eErr, `enroll failed: ${eErr?.message}`);
  const factorId = enroll.id;
  const secret = enroll.totp.secret;
  console.log('✓ TOTP factor enrolled');

  // 5. Challenge + verify with a generated code -> aal2.
  const { data: challenge, error: chErr } = await user.auth.mfa.challenge({ factorId });
  assert(!chErr, `challenge failed: ${chErr?.message}`);
  const code = authenticator.generate(secret);
  const { data: verify, error: vErr } = await user.auth.mfa.verify({
    factorId, challengeId: challenge.id, code,
  });
  assert(!vErr, `verify failed: ${vErr?.message}`);
  console.log('✓ MFA verified (aal2)');

  // 6. Confirm assurance level is aal2.
  const { data: aal } = await user.auth.mfa.getAuthenticatorAssuranceLevel();
  assert(aal.currentLevel === 'aal2', `expected aal2, got ${aal.currentLevel}`);
  console.log('✓ currentLevel = aal2');

  // 7. At aal2, self-read now succeeds under RLS.
  const { data: rows, error: rErr } = await user.from('users').select('id,email,role');
  assert(!rErr, `self-read failed: ${rErr?.message}`);
  assert(rows.length === 1 && rows[0].email === email, 'self-read should return exactly the own row');
  console.log('✓ RLS allows self-read at aal2');

  // Cleanup.
  await admin.auth.admin.deleteUser(created.user.id);
  console.log('\nALL AUTH-FLOW ASSERTIONS PASSED');
}

main().catch((e) => { console.error('✗ AUTH-FLOW FAILED:', e.message); process.exit(1); });

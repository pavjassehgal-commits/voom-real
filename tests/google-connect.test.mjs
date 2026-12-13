import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { importApp } from './helpers/rendered-surface.mjs';
const { verifyGoogleProof, proofHash } = await importApp('lib/auth/google-connect-proof.ts');
const { beginGoogleConnect, finishGoogleConnect } = await importApp('lib/auth/google-connect-service.ts');
const { privateKey, publicKey } = await generateKeyPair('RS256');
const now = new Date('2026-12-06T18:00:00Z'), at = Math.floor(+now / 1000);
const client = 'connect-client.apps.googleusercontent.com', nonce = 'random-bound-google-nonce';
const key = async () => publicKey;
async function token(overrides = {}, header = {}) {
  return new SignJWT({ sub: 'google-subject', email: 'Owner@Example.com', email_verified: true,
    nonce, iat: at, exp: at + 600, iss: 'https://accounts.google.com', aud: client, ...overrides })
    .setProtectedHeader({ alg: 'RS256', ...header }).sign(privateKey);
}
const verify = async (overrides = {}, expectedNonce = proofHash(nonce)) =>
  verifyGoogleProof(await token(overrides), client, expectedNonce, now.toISOString(), key, now);
test('Google proof validates signed identity, normalizes email, and binds nonce', async () => {
  const proof=await verify(); assert.equal(proof.subject,'google-subject'); assert.equal(proof.emailHash,proofHash('owner@example.com')); assert.equal(proof.clientId,client); assert.match(proof.tokenHash,/^[a-f0-9]{64}$/);
});
for (const [name, patch] of Object.entries({
  'wrong audience': { aud: 'another-client' }, 'wrong issuer': { iss: 'https://evil.example' },
  'expired': { exp: at - 60 }, 'old authentication': { iat: at - 30 }, 'future authentication': { iat: at + 30 },
  'unverified email': { email_verified: false }, 'string email verification': { email_verified: 'true' },
  'missing subject': { sub: undefined }, 'missing nonce': { nonce: undefined },
  'nonce replay': { nonce: 'another-attempt' }, 'wrong authorized party': { azp: 'another-client' },
})) test(`Google proof denies ${name}`, async () => assert.rejects(verify(patch)));
test('Google proof rejects a forged signature', async () => {
  const attacker = await generateKeyPair('RS256');
  const forged = await new SignJWT({}).setProtectedHeader({ alg: 'RS256' }).sign(attacker.privateKey);
  await assert.rejects(verifyGoogleProof(forged, client, proofHash(nonce), now.toISOString(), key, now));
});
const ctx = { userId: 'owner', sessionId: 'existing-password-session', email: 'owner@example.com' };
function deps(options = {}) {
  const calls = [];
  return { calls, now: () => +now, rpc: async (args) => { calls.push(args); if (options.limit && args.p_action === 'begin') throw Error('connect_rate_limited');
    return args.p_action === 'read' ? { nonce_hash: proofHash(nonce), created_at: now.toISOString() } : {}; },
    password: async (email) => { calls.push({ passwordEmail: email }); if (options.badPassword) throw Error('bad');
      return { userId: options.wrongUser ? 'other' : 'owner', token: `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: 'owner', session_id: 'fresh-password-session' })).toString('base64url')}.sig` }; },
    google: async () => { if (options.badGoogle) throw Error('google_verification_failed'); return { subject: 'google-subject', emailHash: proofHash(ctx.email), issuedAt: now.toISOString(), tokenHash: 'a'.repeat(64), clientId: client, keyId: 'key' }; },
  };
}
test('password proof is rate limited before Auth; binds existing UUID/session without accepting a body email', async () => {
  const d = deps(), result = await beginGoogleConnect(ctx, 'not-recorded', d);
  assert.equal(d.calls[0].p_action, 'begin'); assert.equal(d.calls[1].passwordEmail, ctx.email);
  assert.equal(d.calls[2].p_password_session, 'fresh-password-session');
  assert.equal(d.calls[2].p_user, ctx.userId); assert.equal(d.calls[2].p_session, ctx.sessionId);
  assert.equal(d.calls[0].p_nonce, proofHash(result.nonce)); assert.equal(d.calls[0].p_binding, proofHash(result.binding));
  assert.ok(!JSON.stringify(d.calls).includes('not-recorded'));
});
test('rate limit does not invoke password authentication', async () => {
  const d = deps({ limit: true }); await assert.rejects(beginGoogleConnect(ctx, 'pass', d)); assert.equal(d.calls.length, 1);
});
for (const option of ['badPassword', 'wrongUser']) test(`${option} fails ticket without approval`, async () => {
  const d = deps({ [option]: true }); await assert.rejects(beginGoogleConnect(ctx, 'pass', d));
  assert.equal(d.calls.at(-1).p_action, 'fail'); assert.ok(!d.calls.some(c => c.p_action === 'approve'));
});
test('only independently verified Google subject reaches UUID-specific approval', async () => {
  const d = deps(); await finishGoogleConnect(ctx, 'request', 'binding', 'jwt-never-recorded', client, d);
  assert.equal(d.calls.at(-1).p_action, 'approve'); assert.equal(d.calls.at(-1).p_google_subject, 'google-subject');
  assert.ok(!JSON.stringify(d.calls).includes('jwt-never-recorded'));
});
test('Google failure marks ticket failed and never approves', async () => {
  const d = deps({ badGoogle: true }); await assert.rejects(finishGoogleConnect(ctx, 'request', 'binding', 'jwt', client, d));
  assert.equal(d.calls.at(-1).p_action, 'fail'); assert.ok(!d.calls.some(c => c.p_action === 'approve'));
});

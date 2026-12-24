import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import test from "node:test";

const { logWorkerFailure, observedDatabaseFetch } = await import("../utils/worker-diagnostics.ts");

/** Everything the function under test wrote to the log. */
async function captured(work) {
  const lines = [], original = console.error;
  // Node's own start-up warnings share this stream; anything else counts.
  console.error = (...args) => { const line = args.map(String).join(" "); if (!/^\(node:\d+\)|^\(Use `node/.test(line)) lines.push(line); };
  try { await work(); await new Promise((resolve) => setTimeout(resolve, 20)); } finally { console.error = original; }
  return lines;
}
const parse = (line) => JSON.parse(line.slice(line.indexOf("{")));

const SECRETS = ["sb_secret_9fK2abcDEF", "po_live_a8f7c6e5d4b3", "sk_live_51HxYz", "Bearer eyJhbGciOi.payload.sig", "customer@example.com",
  "postgres://user:pw@db.example.com/x", "0f8fad5b-d9cb-469f-a165-70867728950e", "Fresh roast on Saturday!", "secret", "AKIAIOSFODNN7EXAMPLE"];

test("a worker failure is logged with our code, the system cause and nothing else", async () => {
  const cause = Object.assign(new Error(`connect to ${SECRETS[5]}`), { code: "ECONNRESET", address: "10.0.0.1" });
  const [line, ...more] = await captured(() => logWorkerFailure("youtube-publish", new Error("youtube_publish_claim_failed", { cause })));
  assert.equal(more.length, 0);
  const { region, instanceAgeMs, ...rest } = parse(line);
  assert.deepEqual(rest, { worker: "youtube-publish", kind: "Error", code: "youtube_publish_claim_failed", systemCode: "ECONNRESET" });
  assert.equal(region, null); assert.ok(Number.isInteger(instanceAgeMs));
});

test("credentials and customer text are never logged, wherever an error carries them", async () => {
  for (const secret of SECRETS) {
    const inner = Object.assign(new Error(secret), { code: secret, details: secret });
    const error = Object.assign(new Error(secret, { cause: inner }), { name: secret, code: secret, hint: secret, stack: secret });
    const lines = await captured(() => { for (const value of [error, secret, { message: secret, code: secret }]) logWorkerFailure("email-flows", value); });
    assert.equal(lines.length, 3);
    for (const line of lines) { assert.ok(!line.includes(secret), line); assert.equal(parse(line).code, "unclassified"); }
  }
  const odd = await captured(() => { for (const value of [undefined, null, 7, Symbol("x")]) logWorkerFailure("email-flows", value); });
  assert.equal(odd.length, 4, "an unusual thrown value never breaks the worker");
});

test("the database client returns the same answer and logs only refused or unreachable service", async (t) => {
  let status = 200, body = "[]", headers = {};
  const seen = [];
  const server = createServer(async (req, res) => {
    let sent = ""; for await (const chunk of req) sent += chunk;
    seen.push({ method: req.method, url: req.url, key: req.headers.apikey, sent });
    if (status === "drop") return req.socket.destroy();
    res.writeHead(status, { "Content-Type": "application/json", ...headers }); res.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, init) => observedDatabaseFetch(base + path, { headers: { apikey: SECRETS[0] }, ...init });

  for (const quiet of [200, 201, 400, 404, 406, 409]) {
    status = quiet; body = JSON.stringify({ code: "23505", message: SECRETS[7] });
    assert.deepEqual(await captured(async () => { const r = await call("/rest/v1/businesses"); assert.equal(r.status, quiet); assert.equal(await r.text(), body); }), []);
  }

  status = 500; body = JSON.stringify({ code: "57014", message: SECRETS[7], details: SECRETS[4] }); headers = { "x-note": "kept" };
  let lines = await captured(async () => {
    const r = await call(`/rest/v1/rpc/claim_due_youtube_upload_jobs?owner=eq.${SECRETS[6]}`, { method: "POST", body: SECRETS[7] });
    assert.equal(r.status, 500); assert.equal(r.headers.get("x-note"), "kept"); assert.deepEqual(await r.json(), JSON.parse(body));
  });
  assert.equal(lines.length, 1); let logged = parse(lines[0]);
  assert.deepEqual([logged.resource, logged.status, logged.systemCode], ["rpc/claim_due_youtube_upload_jobs", 500, "57014"]);
  assert.deepEqual(seen.at(-1), { method: "POST", url: `/rest/v1/rpc/claim_due_youtube_upload_jobs?owner=eq.${SECRETS[6]}`, key: SECRETS[0], sent: SECRETS[7] }, "the request is unchanged");
  for (const secret of SECRETS) assert.ok(!lines[0].includes(secret));

  status = 401; body = JSON.stringify({ code: "PGRST303", message: "JWT expired", details: null });
  logged = parse((await captured(async () => { assert.equal((await call("/rest/v1/youtube_connections?select=id")).status, 401); }))[0]);
  assert.deepEqual([logged.resource, logged.status, logged.systemCode, logged.refusal], ["youtube_connections", 401, "PGRST303", "JWT expired"]);
  body = JSON.stringify({ code: "PGRST301", message: `JWT expired for ${SECRETS[4]}` });
  lines = await captured(async () => { await call("/rest/v1/youtube_connections"); });
  assert.equal(parse(lines[0]).refusal, null); assert.ok(!lines[0].includes(SECRETS[4]), "only the exact fixed sentence is logged");

  status = 503; body = `<html>${SECRETS[4]}</html>`;
  lines = await captured(async () => { assert.equal(await (await call(`/storage/v1/object/mara-media/${SECRETS[6]}/x.png`)).text(), body); });
  logged = parse(lines[0]); assert.deepEqual([logged.resource, logged.status, logged.systemCode], ["storage", 503, null]);
  assert.ok(!lines[0].includes(SECRETS[6]));

  status = "drop"; const before = seen.length;
  lines = await captured(() => assert.rejects(call("/rest/v1/mara_drafts?select=id", { method: "POST", body: "{}" }), TypeError));
  logged = parse(lines[0]); assert.equal(logged.resource, "mara_drafts"); assert.equal(logged.status, null); assert.ok(logged.systemCode, "the network cause is named");
  assert.equal(seen.length, before + 1, "a failed request is never repeated");
});

test("only the database's clock refusal is asked again, briefly, and never anything that may have run", async (t) => {
  const FUTURE = [401, { code: "PGRST303", message: "JWT issued at future" }], OK = [200, [{ id: 1 }]];
  let answers = []; const seen = [];
  const server = createServer(async (req, res) => {
    let sent = ""; for await (const chunk of req) sent += chunk;
    seen.push([req.method, req.url, req.headers.apikey, sent]);
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (answer === "drop") return req.socket.destroy();
    res.writeHead(answer[0], { "Content-Type": "application/json" }); res.end(JSON.stringify(answer[1]));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const run = async (list, { path = "/rest/v1/rpc/claim_due_x", ...init } = {}) => {
    answers = [...list]; seen.length = 0; let result;
    const lines = await captured(async () => { result = await observedDatabaseFetch(base + path, { method: "POST", body: '{"p":1}', headers: { apikey: "k" }, ...init }).then(async (r) => [r.status, await r.json()], (error) => error.name); });
    return { result, tries: seen.length, lines };
  };

  let r = await run([FUTURE, OK]);
  assert.deepEqual(r.result, OK); assert.equal(r.tries, 2); assert.deepEqual(seen[1], seen[0], "exactly the same request");
  assert.equal(parse(r.lines[0]).refusal, "JWT issued at future"); assert.equal(r.lines.length, 1, "a refusal that recovered is still recorded");
  r = await run([FUTURE]); assert.deepEqual(r.result, FUTURE, "a lasting refusal is reported, not hidden"); assert.equal(r.tries, 3); assert.equal(r.lines.length, 3);

  for (const [label, answer] of Object.entries({ expired: [401, { code: "PGRST303", message: "JWT expired" }], badKey: [401, { code: "PGRST301", message: "JWT issued at future" }],
    revoked: [401, { code: "PT401", message: "session_revoked" }], conflict: [409, { code: "23505" }], failed: [500, { code: "57014" }], down: [503, {}], sameWords: [400, { code: "PGRST303", message: "JWT issued at future" }] })) {
    r = await run([answer, OK]); assert.equal(r.tries, 1, label); assert.deepEqual(r.result, answer, label);
  }
  r = await run(["drop", OK]); assert.equal(r.tries, 1, "a lost connection may have done its work"); assert.equal(r.result, "TypeError");
  r = await run([FUTURE, OK], { path: "/auth/v1/user" }); assert.equal(r.tries, 1, "sign-in is left alone");
  r = await run([FUTURE, OK], { body: new Blob(["x"]) }); assert.equal(r.tries, 1, "a body that may be used up is not sent again");
  const stop = new AbortController(); setTimeout(() => stop.abort(), 100);
  r = await run([FUTURE, OK], { signal: stop.signal }); assert.equal(r.tries, 1, "a cancelled request stays cancelled");
});

test("every worker that hides its error now records it, and still answers the same fixed sentence", () => {
  const root = new URL("../app/api/cron/", import.meta.url);
  const catches = readdirSync(root).filter((worker) => {
    const source = readFileSync(new URL(`${worker}/route.ts`, root), "utf8");
    if (!/\bcatch\b/.test(source)) return false;
    assert.match(source, new RegExp(`catch \\(error\\) \\{\\s*logWorkerFailure\\("${worker}", error\\);`), worker);
    assert.doesNotMatch(source, /Response\.json\([^)]*\berror\.(message|stack)/, worker);
    return true;
  });
  assert.equal(catches.length, 15);
  assert.match(readFileSync(new URL("../utils/supabase/admin.ts", import.meta.url), "utf8"), /global: \{ fetch: observedDatabaseFetch \}/);
});

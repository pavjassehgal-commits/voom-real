/**
 * Runs every test file and fails if any test fails OR is skipped, so a missing
 * browser or PostgreSQL can never look like a pass. See docs/testing.md.
 *
 *   VOOM_PG17_PREFIX=<folder> npm run test:all
 *   npm run test:all -- <name part> …      only matching files
 *   VOOM_TEST_LANES=4 npm run test:all     fewer files at once (default 6)
 *   VOOM_TEST_FILE_MINUTES=20              time limit for one file (default 10)
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const only = process.argv.slice(2);
const files = readdirSync(path.join(root, "tests"))
  .filter((name) => name.endsWith(".test.mjs") && (!only.length || only.some((part) => name.includes(part)))).sort();
const prefix = process.env.VOOM_PG17_PREFIX;
if (!prefix || !existsSync(path.join(prefix, "node_modules", "pg"))) {
  console.error("Set VOOM_PG17_PREFIX to a folder with PostgreSQL 17 (docs/testing.md). Without it, 17 tests are skipped.");
  process.exit(2);
}
if (!files.length) { console.error("No test file matches."); process.exit(2); }

const total = { tests: 0, pass: 0, fail: 0, skipped: 0, cancelled: 0, todo: 0 };
const problems = [];
const minutes = Number(process.env.VOOM_TEST_FILE_MINUTES) || 10;
const running = new Set();
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { for (const stop of running) stop("SIGTERM"); process.exit(1); });
const run = (name) => new Promise((resolve) => {
  const child = spawn(process.execPath, ["--test", "--test-reporter=tap", path.join("tests", name)], { cwd: root, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let out = "", stuck = false;
  // Its own process group, so a stuck file is stopped with everything it started.
  const stop = (signal) => { try { process.kill(-child.pid, signal); } catch { /* already gone */ } };
  const limit = setTimeout(() => { stuck = true; stop("SIGTERM"); setTimeout(() => stop("SIGKILL"), 5000).unref(); }, minutes * 60_000);
  running.add(stop);
  child.stdout.on("data", (chunk) => { out += chunk; });
  child.stderr.on("data", (chunk) => { out += chunk; });
  child.on("close", (code) => {
    clearTimeout(limit); running.delete(stop);
    let counted = false;
    for (const [, key, value] of out.matchAll(/^# (tests|pass|fail|skipped|cancelled|todo) (\d+)$/gm)) { total[key] += Number(value); counted = true; }
    const lines = out.split("\n").filter((line) => /^\s*not ok /.test(line) || /# (SKIP|TODO)\b/.test(line));
    if (stuck || code !== 0 || !counted || lines.length) problems.push(`${name} (${stuck ? `stopped after ${minutes} minutes` : `exit ${code}`})\n${lines.map((line) => `    ${line.trim()}`).join("\n")}`);
    resolve();
  });
});
const queue = [...files];
const lanes = Math.max(1, Number(process.env.VOOM_TEST_LANES) || 6);
await Promise.all(Array.from({ length: lanes }, async () => { while (queue.length) await run(queue.shift()); }));

if (problems.length) console.log(problems.join("\n"));
console.log(`${files.length} files: ${Object.entries(total).map(([key, value]) => `${key} ${value}`).join(", ")}`);
process.exit(problems.length || total.pass !== total.tests ? 1 : 0);

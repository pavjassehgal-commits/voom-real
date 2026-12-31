/**
 * Turns the Studio's film engine into plain browser modules for the server's
 * renderer. The same source draws films on a page and on the server, so the two
 * can't drift apart. Runs before every build; tests and `next dev` build it on demand.
 */
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const MODULES = ["aac", "browser", "draw", "footage", "language", "layout", "listen", "movement", "mp4", "pictures", "prepare", "slow", "sound"];

/** The renderer only gets films that were already validated, so the validation library is left out. */
const NO_VALIDATION = "const z = new Proxy(function () {}, { get: (_, key) => (key === Symbol.toPrimitive ? () => '' : z), apply: () => z }); export { z };";

export function buildEngine() {
  const ts = createRequire(path.join(root, "package.json"))("typescript"), out = { "zod.js": NO_VALIDATION };
  for (const name of MODULES) {
    const code = ts.transpileModule(readFileSync(path.join(root, "lib/creative/studio", `${name}.ts`), "utf8"), { compilerOptions: { module: 99, target: 99 } }).outputText;
    out[`${name}.js`] = code.replace(/from "zod"/g, 'from "./zod.js"').replace(/from "\.\/([a-z0-9]+)\.ts"/g, (whole, other) => { if (!MODULES.includes(other)) throw new Error(`The film engine now needs ${other}.ts. Add it to MODULES.`); return `from "./${other}.js"`; });
  }
  // The sound encoder, as published. Only the server's renderer ever receives it.
  const published = (name, file) => readFileSync(path.join(root, "node_modules", name, "dist/bundles", file), "utf8"), local = (code) => code.replace(/(from ?)"mediabunny"/g, '$1"./mediabunny.js"').replace(/(from ?)"@mediabunny\/aac-encoder"/g, '$1"./encoder.js"');
  out["mediabunny.js"] = published("mediabunny", "mediabunny.min.mjs"); out["encoder.js"] = local(published("@mediabunny/aac-encoder", "mediabunny-aac-encoder.min.mjs")); out["aac.js"] = local(out["aac.js"]);
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  mkdirSync(path.join(root, ".studio-engine"), { recursive: true });
  writeFileSync(path.join(root, ".studio-engine/engine.json"), JSON.stringify(buildEngine()));
}

/** Installing Voom and going offline: nothing private is ever stored, and sign-in is never touched. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import "./helpers/server-only-shim.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

function worker({ online = true, preload = "off" } = {}) {
  const stores = new Map([["voom-offline-0", new Map()], ["someone-elses", new Map()]]), on = {}, network = [], preloading = { on: false };
  const caches = {
    open: async (name) => { if (!stores.has(name)) stores.set(name, new Map()); return { add: async (request) => stores.get(name).set(request.url, "OFFLINE PAGE") }; },
    keys: async () => [...stores.keys()], delete: async (name) => stores.delete(name),
    match: async (key) => [...stores.values()].map((store) => store.get(key)).find(Boolean),
  };
  const fetch = async (request) => { network.push(request.url); if (!online) throw new TypeError("offline"); return `live ${request.url}`; };
  vm.runInNewContext(read("public/sw.js"), {
    caches, fetch, URL, Request: class { constructor(url, options) { this.url = url; Object.assign(this, options); } },
    self: { addEventListener: (type, handler) => { on[type] = handler; }, skipWaiting: async () => {}, clients: { claim: async () => {} }, registration: { navigationPreload: { enable: async () => { preloading.on = true; } } } },
  });
  const run = async (type) => { let work; on[type]({ waitUntil: (value) => { work = value; } }); await work; };
  const go = (path, { mode = "navigate", method = "GET" } = {}) => {
    let answer; on.fetch({ request: { url: `https://voom.today${path}`, mode, method }, preloadResponse: preload === "ready" ? Promise.resolve("preloaded") : preload === "failed" ? Promise.reject(new TypeError("offline")) : Promise.resolve(undefined), respondWith: (value) => { answer = value; } }); return answer;
  };
  return { stores, network, run, go, preloading };
}

test("only the offline page is stored, even after using the app", async () => {
  const w = worker(); await w.run("install"); await w.run("activate");
  assert.equal(await w.go("/app/home"), "live https://voom.today/app/home");
  assert.deepEqual([...w.stores].map(([name, store]) => [name, [...store.keys()]]), [["voom-offline-1", ["/offline.html"]]]);
});

test("offline, an app page shows the offline page instead of a browser error", async () => {
  const w = worker({ online: false }); await w.run("install");
  assert.equal(await w.go("/app/plan"), "OFFLINE PAGE");
});

test("a page the browser already asked for is used once, and a failed one still shows the offline page", async () => {
  const w = worker({ preload: "ready" }); await w.run("install"); await w.run("activate");
  assert.equal(w.preloading.on, true); assert.equal(await w.go("/app/home"), "preloaded"); assert.deepEqual(w.network, [], "never requested twice");
  const failed = worker({ preload: "failed" }); await failed.run("install"); assert.equal(await failed.go("/app/home"), "OFFLINE PAGE");
});

test("fetching the install and offline files never touches the sign-in session; every page and API still does", async () => {
  const source = read("proxy.ts").match(/"(\/\(\(\?!.*)",/)[1].replaceAll("\\\\", "\\"), handled = new RegExp(`^${source}$`);
  for (const path of ["/sw.js", "/offline.html", "/manifest.webmanifest", "/brand/voom-icon-e73c1c43-192.png"]) assert.equal(handled.test(path), false, path);
  for (const path of ["/app/home", "/login", "/auth/callback", "/api/voom/workflow", "/app/sw.js", "/offline.html/x", "/sw.jsx", "/app/offline.html"]) assert.equal(handled.test(path), true, path);
});

test("sign-in, provider callbacks, API calls, form posts and page data are left alone", () => {
  const w = worker();
  for (const path of ["/login", "/auth/callback?code=x", "/api/voom/workflow", "/api/integrations/instagram/callback", "/"]) assert.equal(w.go(path), undefined, path);
  assert.equal(w.go("/app/home", { method: "POST" }), undefined);
  assert.equal(w.go("/app/home", { mode: "cors" }), undefined);
  assert.deepEqual(w.network, []);
});

test("the offline page works alone, and the install details point at real files", async () => {
  const page = read("public/offline.html");
  assert.doesNotMatch(page, /src=|href=|https?:/, "nothing to load while offline");
  const { default: manifest } = await import("../app/manifest.ts");
  const details = manifest();
  assert.equal(details.display, "standalone");
  assert.ok(existsSync(new URL(`../app${details.start_url.replace("/app", "/app/(shell)")}`, import.meta.url)), "the start page exists");
  for (const { src, sizes } of details.icons) {
    const png = readFileSync(new URL(`../public${src}`, import.meta.url));
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, sizes, src);
  }
});

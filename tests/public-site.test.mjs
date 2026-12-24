import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { default: robots } = await import("../app/robots.ts");
const { default: sitemap } = await import("../app/sitemap.ts");
const { getPlanConfig } = await import("../lib/billing/plans.ts");
const page = (await readFile(new URL("../app/page.tsx", import.meta.url), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");

test("search engines are told about public pages only, and every one exists", () => {
  const pages = sitemap().map(({ url }) => new URL(url));
  assert.ok(pages.length >= 6);
  for (const url of pages) {
    assert.equal(url.origin, "https://voom.today");
    assert.ok(existsSync(new URL(`../app${url.pathname === "/" ? "" : url.pathname}/page.tsx`, import.meta.url)), url.pathname);
    assert.ok(!robots().rules.disallow.some((prefix) => url.pathname.startsWith(prefix)), url.pathname);
  }
  assert.deepEqual(robots().rules.disallow, ["/app/", "/api/", "/auth/"]);
  assert.doesNotMatch(JSON.stringify(robots()), /admin/, "the console's address isn't advertised");
});

test("the homepage's plan facts come from the plan rules, with no price while plans can't be bought", () => {
  assert.match(page, /PLAN_IDS\.map/); assert.match(page, /plan\.monthlyCredits/); assert.match(page, /creditCostForMedia/);
  assert.doesNotMatch(page, /priceUsd|\$\d/);
  assert.match(page, /no payment is taken today/);
  assert.equal(getPlanConfig("max").allowsAutopilot, true); assert.equal(getPlanConfig("pro").allowsAutopilot, false);
  assert.equal(getPlanConfig("free").priceUsd, 0);
});

test("the homepage makes no claims about results, customers or free credits", () => {
  const words = page.replace(/className="[^"]*"/g, "");
  assert.doesNotMatch(words, /testimonial|trusted by|customers love|guarantee|\d+%|\d+x\b|\bROI\b|followers|go viral|free credits|starter credits/i);
  assert.match(page, /canonical: "\/"/);
  assert.equal((page.match(/<h1\b/g) ?? []).length, 1);
});

test("every icon the homepage names exists", async () => {
  const icons = await readFile(new URL("../components/voom/icons.tsx", import.meta.url), "utf8");
  const names = [...page.matchAll(/(?:Icon name=|icon: )"(\w+)"/g)].map((match) => match[1]);
  assert.ok(names.length >= 6);
  for (const name of names) assert.match(icons, new RegExp(`^  ${name}:`, "m"), `${name} would draw nothing`);
});

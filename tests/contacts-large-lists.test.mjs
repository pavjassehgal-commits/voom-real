import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { importApp } from "./helpers/rendered-surface.mjs";

const { resolveAudienceContacts } = await importApp("lib/contacts/server-data.ts");

/** Behaves like the real service: never more than 1,000 rows, and no word about the rest. */
function database(audience, rows, { failAt = Infinity } = {}) {
  const reads = [];
  return { reads, from(table) {
    let from = 0, to = 1e9, ordered = false;
    const query = { select: () => query, eq: () => query, not: () => query, contains: () => query, order: () => { ordered = true; return query; }, range: (a, b) => { from = a; to = b; return query; }, single: async () => ({ data: audience, error: null }),
      then: (done, fail) => { reads.push([table, from, ordered]); return Promise.resolve(from >= failAt ? { data: null, error: { message: "timeout" } } : { data: rows.slice(from, Math.min(to + 1, from + 1000)), error: null }).then(done, fail); } };
    return query;
  } };
}
const people = (n) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, email: `p${i}@example.com`, email_status: "subscribed" }));

test("an audience of any type holds everyone, not the first thousand", async () => {
  for (const type of ["all_email_subscribers", "all_sms_subscribers", "tag", "manual"]) for (const size of [0, 3, 999, 1000, 1001, 2500]) {
    const rows = type === "manual" ? people(size).map((contacts) => ({ contacts })) : people(size);
    const db = database({ id: "a", type, tag_filter: "vip" }, rows), result = await resolveAudienceContacts(db, "owner", "a");
    assert.equal(result.ok, true); assert.equal(result.data.length, size, `${type} ${size}`); assert.equal(new Set(result.data.map((c) => c.id)).size, size);
    assert.ok(db.reads.every(([, , ordered]) => ordered), "pages need a fixed order, or people could be skipped or doubled");
  }
});

test("if a later page can't be read, nobody is told the audience is smaller", async () => {
  const result = await resolveAudienceContacts(database({ id: "a", type: "all_email_subscribers" }, people(2500), { failAt: 1000 }), "owner", "a");
  assert.deepEqual(result, { ok: false, error: { code: "db_error", message: "timeout" } });
});

test("the Contacts page counts everyone, and a failed read isn't shown as an empty list", async () => {
  const load = await readFile(new URL("../lib/contacts/load.ts", import.meta.url), "utf8"), view = await readFile(new URL("../components/voom/contacts/ContactsWorkspace.tsx", import.meta.url), "utf8");
  assert.match(load, /count: "exact", head: true/); assert.match(load, /throw new Error\("contacts_unavailable"\)/); assert.doesNotMatch(load, /total: contacts\.length/);
  assert.match(view, /Showing your newest/); assert.match(view, /contacts\.length < summary\.total/);
});

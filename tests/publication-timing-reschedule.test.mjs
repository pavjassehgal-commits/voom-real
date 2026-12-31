/** Rescheduling through the real action: the owner is told, the words are not touched, nothing is refused. */
import assert from "node:assert/strict";
import test from "node:test";
import { app, startStressApp } from "./helpers/customer-stress-app.mjs";

const actions = await import("../lib/voom/workflow/actions-server.ts");
const s = await startStressApp();
const owner = await s.customer();
// This runs on the real clock: an occasion months away, whatever today is.
const now = new Date(), far = [7, 8, 9, 10].includes(now.getUTCMonth()) ? "Valentine's Day" : "Halloween";
const day = new Date(now.getTime() + 4 * 86_400_000).toISOString().slice(0, 10);

for (const [words, told] of [[`Happy ${far}, everyone!`, true], ["Come and sit.", false]]) test(`rescheduling "${words}" ${told ? "says the words no longer fit" : "says nothing more"}`, async () => {
  app.user = { id: owner.id }; app.fail = null;
  const id = await s.post(owner);
  await s.q("update mara_drafts set content=$1 where id=$2", [words, id]);
  const result = await actions.reschedulePlanItem(id, day, "10:00", Number((await s.draft(id)).content_version));
  assert.equal(result.ok, true, JSON.stringify(result)); assert.match(result.message, told ? /^Rescheduled\. Check the words against the new date: / : /^Rescheduled\.$/);
  const draft = await s.draft(id); assert.equal(draft.content, words); assert.equal(new Date(draft.proposed_publish_at).toISOString().slice(0, 10), day);
});

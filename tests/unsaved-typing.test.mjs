/** Closing a form never throws typing away without asking. Runs the real components on the editor harness; no network. */
import assert from "node:assert/strict";
import test from "node:test";
import { editor } from "./helpers/editor-harness.mjs";

const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const ASK = /You have unsaved changes\. Close and discard them\?/;

test("New campaign: dates filled in for you don't count, words you typed do", async () => {
  const fetch = async (url) => json(url === "/api/voom/workflow" ? { snapshot: { today: "2035-01-01", timeZone: "Asia/Dubai" } } : { audiences: [] });
  const file = "components/voom/modals/BuildCampaignModal.tsx";
  let ui = editor(file, {}, fetch); await ui.settle(); await ui.settle();
  ui.close(); assert.equal(ui.closes, 1, "an untouched form just closes"); ui.unmount();

  ui = editor(file, {}, fetch); await ui.settle(); await ui.settle();
  const typed = ui.all().find((node) => /Summer Sale/.test(node.props?.placeholder ?? ""));
  assert.ok(typed, "the campaign's name field"); typed.props.onChange({ target: { value: "Winter menu" } }); ui.render();
  ui.close(); ui.render(); assert.equal(ui.closes, 0); assert.match(ui.text(), ASK);
  await ui.click("Keep editing"); assert.doesNotMatch(ui.text(), ASK);
  await ui.click("Cancel"); assert.equal(ui.closes, 0); await ui.click("Discard changes"); assert.equal(ui.closes, 1); ui.unmount();
});

test("an email sequence being edited asks first; leaving it unchanged doesn't", async () => {
  const step = { position: 0, subject: "Welcome", previewText: "", body: "Hello", cta: "", ctaUrl: null, purpose: "Say hello", waitMinutes: 0, contentSource: "voom" };
  const flow = { id: "f", name: "Welcome", status: "draft", statusLabel: "Draft", revision: 1, generationSource: "voom", createdBy: "user", trigger: { label: "New subscriber" },
    steps: [step], counts: {}, activity: [], recentActivity: [], audience: null, reentry: { label: "Once" } };
  const ui = editor("components/voom/modals/EmailFlowModal.tsx", { flowId: "f", initial: flow }, async () => json({}));
  await ui.settle(); const edit = ui.all().find((node) => /^Edit/.test(ui.text(node).trim()) && node.props?.onClick); assert.ok(edit, "the edit button");
  edit.props.onClick(); ui.render(); ui.close(); assert.equal(ui.closes, 1, "nothing changed, nothing to ask");
  ui.all().find((node) => node.props?.["aria-label"] === "Body for email 1").props.onChange({ target: { value: "Hello and welcome" } }); ui.render();
  ui.close(); ui.render(); assert.equal(ui.closes, 1); assert.match(ui.text(), ASK);
  await ui.click("Discard changes"); assert.equal(ui.closes, 2); ui.unmount();
});

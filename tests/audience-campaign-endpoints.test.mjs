import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("the audiences list route is auth-gated and owner-scoped", async () => {
  const route = await read("app/api/voom/audiences/route.ts");
  assert.match(route, /export async function GET/);
  assert.match(route, /getCurrentUser\(\)/);
  assert.match(route, /\{ status: 401 \}/);
  assert.match(route, /listAudiences\(db, \{ owner_id: user\.id/);
  assert.doesNotMatch(route, /export async function (POST|PUT|PATCH|DELETE)/);
});

test("the eligibility preview route is auth-gated, channel-validated and masked", async () => {
  const route = await read("app/api/voom/audiences/[id]/eligibility/route.ts");
  assert.match(route, /getCurrentUser\(\)/);
  assert.match(route, /\{ status: 401 \}/);
  // Channel must be explicitly email — SMS was retired and is not a
  // selectable eligibility channel; the kind is never guessed.
  assert.match(route, /if \(kind !== "email"\)/);
  assert.match(route, /\{ status: 400 \}/);
  // Ownership is validated through the owner-scoped resolution helper.
  assert.match(route, /resolveAudienceChannelEligibility\(db, user\.id, id, kind\)/);
  assert.match(route, /Audience not found/);
  assert.match(route, /\{ status: 404 \}/);
  // Only the masked, browser-safe preview shape is returned.
  assert.match(route, /toAudienceEligibilityPreview\(result\.data\)/);
  assert.doesNotMatch(route, /\beligible\s*[,}]/);
});

test("the browser preview only ever carries masked destinations", async () => {
  const [helper, serverData, contactTypes] = await Promise.all([
    read("lib/voom/campaign-delivery.ts"),
    read("lib/contacts/server-data.ts"),
    read("lib/contacts/types.ts"),
  ]);
  // The preview mapper emits the masked form only.
  assert.match(helper, /export function toAudienceEligibilityPreview/);
  assert.match(helper, /destination: r\.masked/);
  assert.doesNotMatch(helper, /destination: r\.destination/);
  // Server-side resolution builds both forms but documents the raw one as
  // strictly server-only.
  assert.match(serverData, /masked: maskDestination\(destination\)/);
  assert.match(contactTypes, /Server-only — never expose to the browser/);
});

test("campaign POST links an owned audience and validates ownership server-side", async () => {
  const route = await read("app/api/voom/campaigns/route.ts");
  assert.match(route, /audienceId: z\.string\(\)\.trim\(\)\.regex\(UUID_VALUE_RE\)\.nullable\(\)\.optional\(\)/);
  // The schema stays strict: no client-supplied recipient list can slip in.
  assert.match(route, /\}\)\.strict\(\)/);
  assert.doesNotMatch(route, /recipients:|contactIds|contacts: z\./);
  // Ownership check happens before the campaign row is created.
  assert.match(route, /\.from\("audiences"\)[\s\S]+?\.eq\("owner_id", user\.id\)[\s\S]+?\.eq\("id", parsed\.data\.audienceId\)/);
  assert.match(route, /That audience was not found in your workspace/);
  assert.match(route, /audience_id: audienceId/);
});

test("campaign PATCH can link or unlink an audience, always ownership-validated", async () => {
  const route = await read("app/api/voom/campaigns/[id]/route.ts");
  assert.match(route, /audienceId: z\.string\(\)\.trim\(\)\.regex\(UUID_VALUE_RE\)\.nullable\(\)\.optional\(\)/);
  assert.match(route, /parsed\.data\.audienceId !== undefined/);
  assert.match(route, /\.from\("audiences"\)[\s\S]+?\.eq\("owner_id", user\.id\)[\s\S]+?\.eq\("id", parsed\.data\.audienceId\)/);
  assert.match(route, /That audience was not found in your workspace/);
  assert.match(route, /audience_id: audienceId/);
});

test("campaign reads return the linked audience id", async () => {
  const data = await read("lib/mara/internal-data.ts");
  assert.match(data, /audience_id/);
  // One shared column list (which includes audience_id) is used by every
  // campaign select/insert/update, so no read can silently drop it. Campaigns v3
  // (migration 0045) adds channels + creation_method to that same shared list.
  assert.match(data, /const CAMPAIGN_COLUMNS = "id,kind,is_automated,parent_campaign_id,name,objective,audience,audience_id,subject,preview_text,content,cta_url,proposed_send_at,status,goal,start_at,end_at,offer_details,campaign_notes,generated_summary,channels,creation_method,approved_at,content_version,approval_id,approval_provenance,created_at,updated_at";/);
  const selects = data.match(/select\(CAMPAIGN_COLUMNS\)/g) ?? [];
  assert.ok(selects.length >= 2, `expected all campaign reads to use CAMPAIGN_COLUMNS, got ${selects.length}`);
  // No voom_campaigns read may bypass the shared column list.
  assert.doesNotMatch(data, /from\("voom_campaigns"\)\s*\.select\((?!CAMPAIGN_COLUMNS)/);
  // E1: writes go through ordered RPCs and are trimmed to the same list.
  assert.match(data, /const CAMPAIGN_COLUMN_LIST = CAMPAIGN_COLUMNS\.split\(","\)/);
  assert.match(data, /pickCampaign\(data\)/);
});

test("the send route distinguishes single-recipient and audience sends strictly", async () => {
  const route = await read("app/api/voom/campaigns/[id]/delivery/route.ts");
  // The request shapes live in a shared module so they can be tested directly.
  const payload = await read("lib/voom/campaign-delivery-payload.ts");
  assert.match(route, /import \{ deliveryPayload \} from "@\/lib\/voom\/campaign-delivery-payload"/);
  assert.match(route, /deliveryPayload\.safeParse\(body\)/);
  // Explicit confirmation payload: the client can only say "send to the
  // linked audience" — it can never supply the recipient list itself.
  assert.match(payload, /audienceSend: z\.literal\(true\),\n  expectedApprovalId,/);
  // E1 adds one more strict branch: owner Resolve of a single envelope id.
  assert.match(payload, /z\.union\(\[singleRecipientPayload, audienceSendPayload, resolvePayload\]\)/);
  const strictSchemas = payload.match(/\}\)\.strict\(\)/g) ?? [];
  assert.ok(strictSchemas.length >= 3, "every payload branch must be strict");
  assert.doesNotMatch(payload, /recipients: z\.|contacts: z\.|destinations: z\./);
  assert.doesNotMatch(route, /recipients: z\.|contacts: z\.|destinations: z\./);
  // Audience campaigns reject single-recipient bodies and vice versa.
  assert.match(route, /campaign\.audience_id[\s\S]{0,400}?"audienceSend" in parsed\.data/);
  assert.match(route, /This campaign sends to its linked audience/);
  assert.match(route, /No audience is linked to this campaign/);
});

test("explicit approval is still required before any audience send", async () => {
  const route = await read("app/api/voom/campaigns/[id]/delivery/route.ts");
  // E1: the gate is the database's exact-version send eligibility, checked
  // before either send mode branches off (and again inside every claim).
  // E1 remediation: the gate is bound to the approval the owner was shown.
  assert.match(route, /const eligible = await assertSendEligible\(admin, user\.id, campaign\.id, parsed\.data\.expectedApprovalId\)/);
  assert.match(route, /if \(!eligible\.ok\) \{\n      return Response\.json/);
  const gateIndex = route.indexOf("assertSendEligible(admin, user.id, campaign.id, parsed.data.expectedApprovalId)");
  const audienceIndex = route.indexOf("campaign.audience_id)");
  assert.ok(gateIndex > -1 && audienceIndex > -1 && gateIndex < audienceIndex, "approval gate must precede the audience branch");
});

test("the audience is re-resolved server-side at send time", async () => {
  const route = await read("app/api/voom/campaigns/[id]/delivery/route.ts");
  assert.match(route, /resolveAudienceChannelEligibility\(db, ownerId, audienceId, campaign\.kind\)/);
  assert.match(route, /re-resolved server-side at send time/i);
  assert.match(route, /No contacts in .* are eligible for this/);
  assert.match(route, /Nothing was initiated/);
});

test("audience sends reuse ONE per-recipient envelope lifecycle (E1)", async () => {
  const [route, e1] = await Promise.all([
    read("app/api/voom/campaigns/[id]/delivery/route.ts"),
    read("lib/voom/campaign-email-e1.ts"),
  ]);
  // Both send modes go through the same envelope path.
  const occurrences = route.match(/sendCampaignEmailToRecipient\(admin, /g) ?? [];
  assert.ok(occurrences.length >= 2, `both send paths must use the envelope path, saw ${occurrences.length}`);
  for (const rpc of ["claim_campaign_send_v2", "begin_campaign_send_transport", "record_campaign_send_outcome_v2"]) {
    assert.match(e1, new RegExp(`rpc\\("${rpc}"`), rpc);
  }
  assert.doesNotMatch(route, /rpc\("claim_campaign_send"|createCampaignSendAttemptKey/);
  // Accepted / in-flight / unknown recipients are never resent.
  assert.match(e1, /Already accepted by the provider — not sent again/);
  assert.match(e1, /is not retried automatically/);
  assert.match(route, /voom-campaign-audience-send/);
});

test("audience sends over BULK_SEND_CAP are refused entirely — zero recipients are contacted", async () => {
  const [route, helper, planner] = await Promise.all([
    read("app/api/voom/campaigns/[id]/delivery/route.ts"),
    read("lib/voom/campaign-delivery.ts"),
    read("lib/voom/audience-send-plan.ts"),
  ]);
  assert.match(helper, /export const BULK_SEND_CAP = 100;/);
  assert.match(route, /planAudienceSend\(eligible, BULK_SEND_CAP\)/);
  assert.match(route, /if \(!plan\.ok\)/);
  // No slicing to the first N — a partial send is impossible.
  assert.doesNotMatch(route, /\.slice\(0,\s*BULK_SEND_CAP\)/);
  // The planner either refuses with over_cap or yields the complete batch.
  assert.match(planner, /destinations\.length > cap/);
  assert.match(planner, /reason: "over_cap"/);
  // REFUSE path: the response carries a clear over-cap error and zero sends.
  assert.match(route, /The entire send was refused and no recipient was contacted/);
  assert.match(route, /attempted: 0/);
  assert.match(route, /accepted: 0/);
  assert.match(route, /failed: 0/);
  assert.match(route, /recipients: \[\]/);
  // The guard returns BEFORE any recipient write, send claim, admin client
  // creation or Resend/ClickSend call in the audience path.
  const audienceFn = route.slice(route.indexOf("async function sendToLinkedAudience"));
  const guard = audienceFn.indexOf("if (!plan.ok)");
  assert.ok(guard > -1, "the over-cap guard must exist in the audience send path");
  for (const call of [
    "sendCampaignEmailToRecipient(admin, ownerId",
  ]) {
    const callIndex = audienceFn.indexOf(call);
    assert.ok(callIndex > guard, `${call} must only run when NOT over cap — it must come after the over-cap guard that returns`);
  }
  // SMS was removed: no SMS send call exists anywhere in the active path.
  assert.doesNotMatch(route, /sendSmsCampaign/);
  assert.doesNotMatch(route, /clicksend/i);
});

test("audience send results stay truthful and masked within the cap", async () => {
  const route = await read("app/api/voom/campaigns/[id]/delivery/route.ts");
  // Truthful per-recipient outcomes with masked destinations.
  assert.match(route, /status: "accepted"/);
  assert.match(route, /status: "failed"/);
  assert.match(route, /status: "skipped"/);
  assert.match(route, /destination: target\.masked/);
  assert.doesNotMatch(route, /destination: target\.destination/);
  // The summary reports accepted/failed/skipped counters, never a blanket success.
  // E1 keeps unknown outcomes separate from refusals (never a blanket success).
  assert.match(route, /\$\{accepted\} accepted, \$\{failed\} refused or not started, \$\{unknown\} with an unknown outcome/);
  assert.match(route, /\$\{skipped\} skipped/);
});

test("SMS is retired: the delivery path refuses SMS/multi and no SMS provider call exists", async () => {
  const [route, helper] = await Promise.all([
    read("app/api/voom/campaigns/[id]/delivery/route.ts"),
    read("lib/voom/campaign-delivery.ts"),
  ]);
  // Historical SMS rows stay readable, but execution is explicitly refused.
  assert.match(route, /campaign\.kind === "sms" \|\| campaign\.kind === "multi"/);
  assert.match(route, /\{ status: 410 \}/);
  assert.doesNotMatch(route, /sendSmsCampaign/);
  assert.doesNotMatch(route, /@\/lib\/sms/);
  assert.doesNotMatch(helper, /@\/lib\/sms/);
  assert.doesNotMatch(helper, /createClickSendClient/);
  // Resend delivery tracking truthfulness is unchanged: Delivered requires
  // the verified provider callback.
  assert.match(route, /Delivered is only ever set by a verified provider callback/);
  assert.doesNotMatch(helper, /mark.*Delivered.*provider API success/i);
});

test("the editor offers single-recipient or audience mode with a live eligibility preview", async () => {
  const modal = await read("components/voom/modals/CampaignEditorModal.tsx");
  assert.match(modal, /Single recipient/);
  assert.match(modal, />Audience</);
  assert.match(modal, /fetch\("\/api\/voom\/audiences"/);
  assert.match(modal, /\/api\/voom\/audiences\/\$\{encodeURIComponent\(audienceId\)\}\/eligibility\?kind=/);
  assert.match(modal, /eligibleCount/);
  assert.match(modal, /excludedCount/);
  assert.match(modal, /duplicateCount/);
  assert.match(modal, /overLimitCount/);
  assert.match(modal, /re-resolved on the server at send time/);
  // Over-cap audiences are visibly blocked in the UI, not partially sent.
  assert.match(modal, /the send is refused entirely/);
  assert.match(modal, /send blocked until the audience is narrowed/);
  assert.match(modal, /Sending is refused while more than/);
  // The existing single-recipient email flow is preserved.
  assert.match(modal, /Recipient email/);
  assert.match(modal, /One recipient for this MVP/);
  // SMS is retired: no phone field or SMS channel language in the editor.
  assert.doesNotMatch(modal, /Recipient phone number/);
  assert.doesNotMatch(modal, /SMS/);
  assert.match(modal, /Send approved/);
  assert.match(modal, /delivery\?\.canSend/);
});

test("the editor sends only an explicit confirmation — never a recipient list", async () => {
  const modal = await read("components/voom/modals/CampaignEditorModal.tsx");
  // E1 remediation: the confirmation names the approval this editor displays.
  assert.match(modal, /body: JSON\.stringify\(\{ audienceSend: true, expectedApprovalId: approvalId \}\)/);
  assert.match(modal, /audienceId: recipientMode === "audience" \? audienceId : null/);
  // No bulk/recipient-list wording or payload leaks into the editor.
  assert.doesNotMatch(modal, /bulk/i);
  assert.doesNotMatch(modal, /recipients: |contactList|recipientList/i);
});

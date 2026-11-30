"use client";

import { useCallback, useEffect, useState } from "react";
import { useModal } from "@/lib/voom/modal";
import type { AudienceEligibilityPreview, AudienceRecord } from "@/lib/contacts/types";
import type { AudienceSendResults, CampaignDeliveryState, CampaignDeliveryView, CampaignRecord, CampaignStatus } from "@/lib/voom/types";
import { EmailResultsPanel } from "@/components/voom/campaigns/EmailResultsPanel";
import { Icon } from "../icons";
import { ModalBody, ModalFoot, ModalHead, ModalShell } from "../ui/Modal";
import { Btn, Card, Field, Input, Tag, Textarea } from "../ui/primitives";
import { EmailPreview, type PreviewData } from "./EmailPreview";
import { E1SendStatus } from "@/components/voom/campaigns/E1SendStatus";

type RecipientMode = "single" | "audience";

/**
 * Legacy single email draft editor. This editor is email-only (the retired
 * text-message channel is not offered). MARA-built automated campaign emails
 * are reviewed on the campaign timeline instead.
 */
export function CampaignEditorModal({ campaign }: { campaign?: CampaignRecord | null }) {
  const { close } = useModal();
  const [id, setId] = useState<string | null>(campaign?.id ?? null);
  const [name, setName] = useState(campaign?.name ?? "Untitled email");
  const [objective, setObjective] = useState(campaign?.objective ?? "");
  const [audience, setAudience] = useState(campaign?.audience ?? "");
  const [recipientMode, setRecipientMode] = useState<RecipientMode>(campaign?.audience_id ? "audience" : "single");
  const [audienceId, setAudienceId] = useState<string | null>(campaign?.audience_id ?? null);
  const [audienceOptions, setAudienceOptions] = useState<AudienceRecord[]>([]);
  const [audiencePreview, setAudiencePreview] = useState<AudienceEligibilityPreview | null>(null);
  const [lastResults, setLastResults] = useState<AudienceSendResults | null>(null);
  const [subject, setSubject] = useState(campaign?.subject ?? "");
  const [previewText, setPreviewText] = useState(campaign?.preview_text ?? "");
  const [content, setContent] = useState(campaign?.content ?? "");
  const [ctaUrl, setCtaUrl] = useState(campaign?.cta_url ?? "");
  const [previewData, setPreviewData] = useState<PreviewData | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [sendDate, setSendDate] = useState(campaign?.proposed_send_at ? toDateInput(campaign.proposed_send_at) : "");
  const [sendTime, setSendTime] = useState(campaign?.proposed_send_at ? toTimeInput(campaign.proposed_send_at) : "");
  const [status, setStatus] = useState<CampaignStatus>(campaign?.status ?? "draft");
  const [busy, setBusy] = useState(false);
  const [sendBusy, setSendBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [recipientContact, setRecipientContact] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [delivery, setDelivery] = useState<CampaignDeliveryView | null>(null);
  // E1: approval binds the exact saved version shown in the review preview.
  const [provenance, setProvenance] = useState<CampaignRecord["approval_provenance"]>(campaign?.approval_provenance ?? null);
  const [reviewPreview, setReviewPreview] = useState<PreviewData | null>(null);
  const [reviewToken, setReviewToken] = useState<ReviewedToken | null>(null);
  const [reviewSummary, setReviewSummary] = useState<ReviewSummary | null>(null);
  // E1: the exact approval this editor displays. Send names it; a different
  // current approval (e.g. re-approved in another tab) is refused.
  const [approvalId, setApprovalId] = useState<string | null>(campaign?.approval_id ?? null);
  const [reviewError, setReviewError] = useState("");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState<string>(() => campaign ? snapshotOf(campaign) : "");

  const loadDelivery = useCallback(async () => {
    if (!id) return;
    try {
      const response = await fetch(`/api/voom/campaigns/${encodeURIComponent(id)}/delivery`, { cache: "no-store" });
      const data = await response.json() as { delivery?: CampaignDeliveryView; error?: string };
      if (!response.ok || !data.delivery) return;
      setDelivery(data.delivery);
      setRecipientContact(data.delivery.recipient?.contact ?? "");
      setRecipientName(data.delivery.recipient?.contact_name ?? "");
    } catch {
      setDelivery(null);
    }
  }, [id]);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(`/api/voom/campaigns/${encodeURIComponent(id)}/delivery`, { cache: "no-store" });
        const data = await response.json() as { delivery?: CampaignDeliveryView };
        if (cancelled || !response.ok || !data.delivery) return;
        setDelivery(data.delivery);
        setRecipientContact(data.delivery.recipient?.contact ?? "");
        setRecipientName(data.delivery.recipient?.contact_name ?? "");
      } catch {
        if (!cancelled) setDelivery(null);
      }
    })();
    return () => { cancelled = true; };
  }, [id]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/voom/audiences", { cache: "no-store" });
        const data = await response.json() as { audiences?: AudienceRecord[] };
        if (!cancelled && response.ok && data.audiences) setAudienceOptions(data.audiences);
      } catch {
        // The picker stays empty; reopening the modal retries.
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (recipientMode !== "audience" || !audienceId) return;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(`/api/voom/audiences/${encodeURIComponent(audienceId)}/eligibility?kind=email`, { cache: "no-store" });
        const data = await response.json() as { preview?: AudienceEligibilityPreview };
        if (!cancelled) setAudiencePreview(response.ok ? data.preview ?? null : null);
      } catch {
        if (!cancelled) setAudiencePreview(null);
      }
    })();
    return () => { cancelled = true; };
  }, [recipientMode, audienceId]);

  function chooseAudience(nextId: string | null) {
    setAudienceId(nextId);
    setAudiencePreview(null);
    setLastResults(null);
    const chosen = audienceOptions.find((option) => option.id === nextId);
    if (chosen) setAudience(chosen.name);
  }

  function payload() {
    return {
      name: name.trim() || "Untitled email",
      objective: objective.trim(),
      audience: audience.trim(),
      audienceId: recipientMode === "audience" ? audienceId : null,
      subject: subject.trim() || null,
      previewText: previewText.trim() || null,
      content: content.trim(),
      ctaUrl: ctaUrl.trim() || null,
      proposedSendAt: composeSendAt(sendDate, sendTime),
    };
  }

  async function loadPreview() {
    if (!id) return;
    setPreviewOpen(true);
    setPreviewData(null);
    setPreviewError("");
    try {
      const response = await fetch(`/api/voom/campaigns/${encodeURIComponent(id)}/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim() || "Untitled email",
          objective: objective.trim(),
          subject: subject.trim() || null,
          previewText: previewText.trim() || null,
          content: content.trim(),
          ctaUrl: ctaUrl.trim() || null,
        }),
      });
      const body = await response.json() as { preview?: PreviewData; error?: string };
      if (!response.ok || !body.preview) {
        setPreviewError(body.error ?? "Voom couldn't build that preview.");
        return;
      }
      setPreviewData(body.preview);
    } catch {
      setPreviewError("Voom couldn't build that preview. Please retry.");
    }
  }

  async function saveDraft() {
    if (recipientMode === "audience" && !audienceId) {
      setError("Choose an audience (or switch back to a single recipient) before saving this draft.");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      // kind is fixed to email; PATCH only edits draft content.
      const body = id ? payload() : { kind: "email", ...payload() };
      const headers = { "Content-Type": "application/json" };
      const response = id
        ? await fetch(`/api/voom/campaigns/${encodeURIComponent(id)}`, { method: "PATCH", headers, body: JSON.stringify(body) })
        : await fetch("/api/voom/campaigns", { method: "POST", headers, body: JSON.stringify(body) });
      const data = await response.json() as { campaign?: CampaignRecord; error?: string };
      if (!response.ok || !data.campaign) {
        setError(data.error ?? "Voom couldn't save that draft. Please retry.");
        return;
      }
      setId(data.campaign.id);
      setStatus(data.campaign.status);
      setProvenance(data.campaign.approval_provenance ?? null);
      setApprovalId(data.campaign.approval_id ?? null);
      setSavedSnapshot(snapshotOf(data.campaign));
      setReviewToken(null);
      setReviewPreview(null);
      setReviewSummary(null);
      setRecipientMode(data.campaign.audience_id ? "audience" : "single");
      setAudienceId(data.campaign.audience_id ?? null);
      if (data.campaign.status !== "approved") setDelivery(null);
      else await loadDelivery();
      setMessage((data as { message?: string }).message ?? "Draft saved in Voom. Nothing has been sent.");
      window.dispatchEvent(new Event("voom:data-changed"));
    } catch {
      setError("Voom couldn't save that draft. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  const dirty = !id || savedSnapshot !== JSON.stringify(materialOf(payload()));

  async function startReview() {
    if (!id) {
      setError("Save the draft before reviewing it for approval.");
      return;
    }
    if (dirty) {
      setError("Save your changes first. Approval applies to the exact saved version you review.");
      return;
    }
    setReviewBusy(true);
    setReviewError("");
    setReviewPreview(null);
    setReviewToken(null);
    setReviewSummary(null);
    try {
      const response = await fetch(`/api/voom/campaigns/${encodeURIComponent(id)}/preview`, { cache: "no-store" });
      const body = await response.json() as { preview?: PreviewData | null; approval?: ReviewedToken | null; review?: ReviewSummary; approvalError?: string; error?: string };
      if (!body.preview || !body.approval || !body.review) {
        setReviewError(body.approvalError ?? body.error ?? "This email can't be approved yet. Fix the items above and review again.");
        return;
      }
      // Preview, audience and token come from ONE saved snapshot; they are
      // only ever shown and used together.
      setReviewPreview(body.preview);
      setReviewSummary(body.review);
      setReviewToken(body.approval);
    } catch {
      setReviewError("Voom couldn't build the review preview. Please retry.");
    } finally {
      setReviewBusy(false);
    }
  }

  async function markStatus(action: "approve" | "reject") {
    if (!id) {
      setError("Save the draft before approving or rejecting it.");
      return;
    }
    if (action === "approve" && !reviewToken) {
      setError("Review the exact saved version before approving it.");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(`/api/voom/campaigns/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "approve" ? { action, reviewed: reviewToken } : { action }),
      });
      const data = await response.json() as { campaign?: CampaignRecord; message?: string; error?: string; code?: string };
      if (!response.ok || !data.campaign) {
        setError(data.error ?? "Voom couldn't update that campaign. Please retry.");
        if (data.code === "review_stale") { setReviewToken(null); setReviewPreview(null); setReviewSummary(null); }
        return;
      }
      setStatus(data.campaign.status);
      setProvenance(data.campaign.approval_provenance ?? null);
      setApprovalId(data.campaign.approval_id ?? null);
      setReviewToken(null);
      setReviewPreview(null);
      setReviewSummary(null);
      setMessage(data.message ?? (action === "approve" ? "Campaign approved. Nothing has been sent." : "Campaign marked not approved."));
      window.dispatchEvent(new Event("voom:data-changed"));
      await loadDelivery();
    } catch {
      setError("Voom couldn't update that campaign. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  async function sendApprovedCampaign() {
    if (!id) {
      setError("Save and approve the campaign before sending it.");
      return;
    }
    setSendBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(`/api/voom/campaigns/${encodeURIComponent(id)}/delivery`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contact: recipientContact, contactName: recipientName, expectedApprovalId: approvalId }),
      });
      const data = await response.json() as { delivery?: CampaignDeliveryView; message?: string; error?: string };
      if (data.delivery) setDelivery(data.delivery);
      // Only a provider acceptance is success; an unknown outcome (202) is
      // reported as unknown, never as accepted.
      if (!response.ok || data.error) {
        setError(data.error ?? "Voom couldn't send that campaign safely.");
        if (response.ok) window.dispatchEvent(new Event("voom:data-changed"));
        return;
      }
      setMessage(data.message ?? "Accepted by the provider.");
      window.dispatchEvent(new Event("voom:data-changed"));
      await loadDelivery();
    } catch {
      setError("Voom couldn't send that campaign safely. Nothing was simulated.");
    } finally {
      setSendBusy(false);
    }
  }

  async function sendApprovedCampaignToAudience() {
    if (!id) {
      setError("Save and approve the campaign before sending it.");
      return;
    }
    if (!audienceId) {
      setError("Choose an audience before sending.");
      return;
    }
    setSendBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(`/api/voom/campaigns/${encodeURIComponent(id)}/delivery`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audienceSend: true, expectedApprovalId: approvalId }),
      });
      const data = await response.json() as { delivery?: CampaignDeliveryView; results?: AudienceSendResults; message?: string; error?: string };
      if (data.delivery) setDelivery(data.delivery);
      setLastResults(data.results ?? null);
      if (!response.ok || data.error) {
        setError(data.error ?? "Voom couldn't send that campaign safely.");
        if (response.ok) window.dispatchEvent(new Event("voom:data-changed"));
        return;
      }
      setMessage(data.message ?? "The audience send finished.");
      window.dispatchEvent(new Event("voom:data-changed"));
      await loadDelivery();
    } catch {
      setError("Voom couldn't send that campaign safely. Nothing was simulated.");
    } finally {
      setSendBusy(false);
    }
  }

  const deliveryState = delivery?.state ?? (status === "approved" ? "ready" : null);
  // E1: controls follow CURRENT send eligibility, not the stored status alone.
  const e1 = delivery?.e1 ?? null;
  const approvalElsewhere = Boolean(e1 && e1.eligibility === "eligible" && e1.approvalId !== approvalId);
  const sendable = status === "approved" && provenance === "owner_versioned" && Boolean(approvalId)
    && e1?.eligibility === "eligible" && !approvalElsewhere;
  const needsReview = status !== "approved" || provenance === "legacy_unversioned"
    || (e1 !== null && e1.eligibility !== "eligible" && e1.eligibility !== "not_approved");
  const selectClass = "h-[46px] w-full rounded-xl border border-line bg-surface-2 px-3.5 text-[14.5px] text-text outline-none focus:border-brand focus:bg-surface focus:ring-4 focus:ring-[var(--brand-soft)]";

  return (
    <ModalShell wide>
      <ModalHead
        title="Email campaign"
        sub={id ? "Saved in Voom · refresh-safe" : "New draft — saved in Voom"}
        onClose={close}
      />
      <ModalBody>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Tag tone={statusTone(status)}>{statusLabel(status)}</Tag>
          {status === "approved" && deliveryState && (
            <Tag tone={deliveryTone(deliveryState)}>
              <Icon name="send" size={12} /> {deliveryLabel(deliveryState)}
            </Tag>
          )}
        </div>

        {message && <div role="status" className="mb-3.5 rounded-xl border border-green/35 bg-green/10 px-3.5 py-2.5 text-sm text-green">{message}</div>}
        {error && <div role="alert" className="mb-3.5 rounded-xl border border-red/35 bg-red/10 px-3.5 py-2.5 text-sm text-red">{error}</div>}

        <Field label="Campaign name">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={160} placeholder="e.g. Tuesday newsletter" />
        </Field>
        <Field label="Objective" hint="Why Voom prepared this for you.">
          <Textarea rows={2} maxLength={1000} value={objective} onChange={(e) => setObjective(e.target.value)} placeholder="Re-engage cold subscribers before the weekend." />
        </Field>

        <Field label="Send to">
          <div className="flex w-fit gap-1 rounded-[13px] border border-line bg-surface-2 p-1">
            <button
              type="button"
              onClick={() => setRecipientMode("single")}
              className={`rounded-[10px] px-4 py-2 text-[13.5px] font-semibold transition ${recipientMode === "single" ? "bg-surface text-text shadow-[var(--shadow)]" : "text-text-2"}`}
            >Single recipient</button>
            <button
              type="button"
              onClick={() => setRecipientMode("audience")}
              className={`rounded-[10px] px-4 py-2 text-[13.5px] font-semibold transition ${recipientMode === "audience" ? "bg-surface text-text shadow-[var(--shadow)]" : "text-text-2"}`}
            >Audience</button>
          </div>
        </Field>

        {recipientMode === "single" ? (
          <Field label="Audience">
            <Input value={audience} onChange={(e) => setAudience(e.target.value)} maxLength={1000} placeholder="e.g. All subscribers · segment not connected" />
          </Field>
        ) : (
          <>
            <Field label="Audience" hint="Sent only to eligible, subscribed contacts — the audience is re-resolved on the server at send time, never from this browser.">
              <select className={selectClass} value={audienceId ?? ""} onChange={(e) => chooseAudience(e.target.value || null)}>
                <option value="">Choose an audience…</option>
                {audienceOptions.map((option) => (
                  <option key={option.id} value={option.id}>{option.name}</option>
                ))}
              </select>
            </Field>

            {audienceId && (
              <Card className="mb-3.5 border-line-2 bg-surface-2 p-3.5">
                {!audiencePreview ? (
                  <p className="text-[13px] text-text-3">Checking eligibility on the server…</p>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <Tag tone={audiencePreview.eligibleCount > 0 ? "t-green" : "t-amber"}>
                        {audiencePreview.eligibleCount} eligible email destination{audiencePreview.eligibleCount === 1 ? "" : "s"}
                      </Tag>
                      <Tag>{audiencePreview.totalMembers} contacts in audience</Tag>
                    </div>
                    <p className="mt-2 text-[12.5px] leading-[1.55] text-text-2">
                      Excluded: {audiencePreview.excludedCount} unsubscribed, unknown or missing a valid email address
                      {audiencePreview.duplicateCount > 0 ? ` · ${audiencePreview.duplicateCount} duplicate destination${audiencePreview.duplicateCount === 1 ? "" : "s"} removed` : ""}.
                    </p>
                    {audiencePreview.overLimitCount > 0 && (
                      <p className="mt-2 text-[12.5px] font-semibold text-amber">
                        Over the {audiencePreview.sendCap}-recipient limit per send — the send is refused entirely while this audience has more than {audiencePreview.sendCap} eligible destinations ({audiencePreview.overLimitCount} too many). Narrow the audience in Contacts, then try again.
                      </p>
                    )}
                  </>
                )}
              </Card>
            )}
          </>
        )}

        <Field label="Subject line">
          <Input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={300} placeholder="What shows up in the inbox" />
        </Field>
        <Field label="Preview text">
          <Input value={previewText} onChange={(e) => setPreviewText(e.target.value)} maxLength={500} placeholder="The line under the subject" />
        </Field>
        <Field label="Body / content">
          <Textarea rows={7} maxLength={12000} value={content} onChange={(e) => setContent(e.target.value)} placeholder="Write the email content here, or review what MARA prepared." />
        </Field>
        <Field
          label="CTA destination (button link)"
          hint="Only a real destination you control — your website, or an exact page URL. Leave empty and the email shows a reply-oriented call to action instead of a fake link."
        >
          <Input value={ctaUrl} onChange={(e) => setCtaUrl(e.target.value)} maxLength={500} placeholder="https://yourbusiness.com/…" />
        </Field>

        <Card className="mb-3.5 border-line p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[13px] font-semibold">Preview</div>
              <div className="text-[12px] text-text-3">
                The exact email the next send produces — same renderer, sender identity and quality checks as production.
              </div>
            </div>
            <Btn
              variant="outline"
              size="sm"
              disabled={!id}
              title={!id ? "Save the draft first, then preview." : undefined}
              onClick={() => (previewOpen && previewData ? setPreviewOpen(false) : void loadPreview())}
            >
              <Icon name="eye" size={13} /> {previewOpen && previewData ? "Hide preview" : "Preview email"}
            </Btn>
          </div>
          {previewOpen && (
            <div className="mt-3">
              {!id && <p className="text-xs text-text-3">Save the draft first to preview.</p>}
              {previewError && <p role="alert" className="text-xs text-red">{previewError}</p>}
              {!previewError && !previewData && <p className="text-xs text-text-3">Building the preview…</p>}
              {previewData && (
                <EmailPreview
                  data={previewData}
                  recipientNote="Unsaved edits are previewed as-is. Save to make this the campaign's content."
                />
              )}
            </div>
          )}
        </Card>

        <div className="flex flex-wrap gap-2.5">
          <div className="min-w-[180px] flex-1">
            <Field label="Proposed date">
              <Input type="date" value={sendDate} onChange={(e) => setSendDate(e.target.value)} />
            </Field>
          </div>
          <div className="min-w-[150px] flex-1">
            <Field label="Proposed time">
              <Input type="time" value={sendTime} onChange={(e) => setSendTime(e.target.value)} />
            </Field>
          </div>
        </div>

        {status === "approved" && provenance === "legacy_unversioned" && (
          <Card className="mb-3.5 border-amber bg-amber/[.08] p-3.5">
            <p className="text-[13px] leading-[1.55] text-text-2">
              <b>Review needed before the next send.</b> This campaign was approved before Voom tracked the exact email version you approved.
              The earlier approval is kept as history, but sending now requires reviewing and approving the current version.
            </p>
          </Card>
        )}

        {status === "approved" && id && (
          <div className="mb-3.5">
            <E1SendStatus campaignId={id} delivery={delivery} onDelivery={setDelivery} onReview={needsReview ? () => void startReview() : undefined} />
            {approvalElsewhere && (
              <p role="alert" className="mt-2 text-[12.5px] text-amber">
                This email was approved again in another window. Close and reopen it to see the version that is approved now before sending.
              </p>
            )}
          </div>
        )}

        {needsReview && id && (reviewPreview || reviewError || reviewBusy) && (
          <Card className="mb-3.5 border-brand p-3.5">
            <div className="text-[13px] font-semibold">Review this exact version</div>
            <p className="mt-1 text-[12px] text-text-3">
              This is the saved email exactly as recipients will get it — only each recipient&apos;s own unsubscribe link differs.
              Any later edit, or a change to your branding or sender, requires a new review.
            </p>
            {reviewBusy && <p className="mt-2 text-xs text-text-3">Building the review preview…</p>}
            {reviewError && <p role="alert" className="mt-2 text-xs text-red">{reviewError}</p>}
            {reviewSummary && (
              <p className="mt-2 text-[12.5px] text-text-2" data-e1-review-audience>
                Approving saved version {reviewSummary.contentVersion} · sends to {reviewSummary.audience.mode === "audience"
                  ? <>the audience <b>{reviewSummary.audience.name ?? "(unnamed)"}</b></>
                  : <>a single recipient you enter</>}
              </p>
            )}
            {reviewPreview && <div className="mt-3"><EmailPreview data={reviewPreview} recipientNote="Saved version under review." /></div>}
          </Card>
        )}

        {status === "approved" && recipientMode === "single" && (
          <Card className="mb-3.5 border-line-2 bg-surface-2 p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <Tag tone={deliveryState ? deliveryTone(deliveryState) : "t-grey"}>{deliveryState ? deliveryLabel(deliveryState) : "Ready"}</Tag>
              <Tag tone={delivery?.provider.configured ? "t-green" : "t-amber"}>{delivery?.provider.label ?? "Resend"}</Tag>
            </div>
            <p className="mt-2 text-[13px] leading-[1.55] text-text-2">
              {delivery?.note ?? "This approved campaign can send to one real recipient when the provider is configured."}
            </p>
            <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
              <Field label="Recipient email" hint="One recipient for this MVP.">
                <Input value={recipientContact} onChange={(e) => setRecipientContact(e.target.value)} placeholder="customer@example.com" />
              </Field>
              <Field label="Recipient name (optional)">
                <Input value={recipientName} onChange={(e) => setRecipientName(e.target.value)} maxLength={200} placeholder="e.g. Sara" />
              </Field>
            </div>
            {delivery?.send?.provider_message_id ? (
              <p className="mt-2 text-xs text-text-3">Provider message ID: {delivery.send.provider_message_id}</p>
            ) : null}
            {delivery?.send?.last_error_message ? (
              <p className="mt-2 text-xs text-red">Last provider error: {delivery.send.last_error_message}</p>
            ) : null}
          </Card>
        )}

        {status === "approved" && recipientMode === "audience" && (
          <Card className="mb-3.5 border-line-2 bg-surface-2 p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <Tag tone={deliveryState ? deliveryTone(deliveryState) : "t-grey"}>{deliveryState ? deliveryLabel(deliveryState) : "Ready"}</Tag>
              <Tag tone={delivery?.provider.configured ? "t-green" : "t-amber"}>{delivery?.provider.label ?? "Resend"}</Tag>
            </div>
            <p className="mt-2 text-[13px] leading-[1.55] text-text-2">
              {delivery?.note ?? "This approved campaign can send to its linked audience when the provider is configured. The audience is re-resolved on the server at send time."}
            </p>
            {delivery?.audience && (
              <p className="mt-2 text-[12.5px] text-text-2">
                {delivery.audience.audience.name}: {delivery.audience.eligibleCount} eligible of {delivery.audience.totalMembers} contacts
                {delivery.audience.overLimitCount > 0 ? ` · ${delivery.audience.overLimitCount} over the ${delivery.audience.sendCap} per-send limit — send blocked until the audience is narrowed` : ""}.
              </p>
            )}
            {delivery && delivery.sendsSummary.total > 0 && (
              <p className="mt-2 text-[12.5px] text-text-2">
                Recorded sends: {delivery.sendsSummary.accepted} accepted · {delivery.sendsSummary.delivered} delivered · {delivery.sendsSummary.failed} failed
                {delivery.e1
                  ? <> · {delivery.e1.counts.unknown} outcome unknown · {delivery.e1.counts.dispatching} in progress</>
                  : <> · {delivery.sendsSummary.sending} in progress or unknown</>}
                . Recipients with any recorded send are never resent automatically.
              </p>
            )}
            {lastResults && (
              <div className="mt-2.5 rounded-xl border border-line p-2.5">
                <p className="text-[12.5px] font-semibold text-text-2">
                  Last run: {lastResults.accepted} accepted · {lastResults.unknown ?? 0} outcome unknown · {lastResults.failed} refused or not started · {lastResults.skipped} skipped{lastResults.overLimit > 0 ? ` · ${lastResults.overLimit} over the per-send limit of ${lastResults.cap}` : ""}
                </p>
                <ul className="mt-1.5 max-h-40 space-y-1 overflow-y-auto font-mono text-[11.5px] text-text-3">
                  {lastResults.recipients.map((r, index) => (
                    <li key={`${r.destination}-${index}`}>{r.destination} — {r.status}{r.detail ? ` (${r.detail})` : ""}</li>
                  ))}
                </ul>
              </div>
            )}
          </Card>
        )}

        {id && (campaign?.kind ?? "email") === "email" && delivery && delivery.sendsSummary.total > 0 ? (
          <EmailResultsPanel campaignId={id} refreshKey={delivery} />
        ) : null}

        <Card className="border-amber bg-amber/[.08] p-3.5">
          <div className="flex items-start gap-2.5">
            <Icon name="warn" className="mt-0.5 flex-none text-amber" />
            <p className="text-[13px] leading-[1.55] text-text-2">
              Saving and approving stay inside Voom. Only the explicit Send action can contact a real recipient.
              Voom will never mark it <b>Delivered</b> until a verified provider callback confirms real delivery.
            </p>
          </div>
        </Card>
      </ModalBody>
      <ModalFoot className="justify-between">
        <Btn variant="ghost" onClick={close}>
          Cancel
        </Btn>
        <div className="flex flex-wrap gap-2.5">
          {sendable ? (
            recipientMode === "audience" ? (
              <Btn
                variant="outline"
                disabled={busy || sendBusy || !id || !delivery?.canSend}
                onClick={() => void sendApprovedCampaignToAudience()}
                title={
                  delivery?.audience && delivery.audience.overLimitCount > 0
                    ? `Sending is refused while more than ${delivery.audience.sendCap} destinations are eligible — narrow the audience first`
                    : !delivery?.provider.configured
                      ? "Resend is not configured on the server yet"
                      : undefined
                }
              >
                <Icon name="send" size={14} /> {sendBusy ? "Sending…" : "Send approved email to audience"}
              </Btn>
            ) : (
              <Btn
                variant="outline"
                disabled={busy || sendBusy || !id || !recipientContact.trim() || !delivery?.canSend}
                onClick={() => void sendApprovedCampaign()}
                title={!delivery?.provider.configured ? "Resend is not configured on the server yet" : undefined}
              >
                <Icon name="send" size={14} /> {sendBusy ? "Sending…" : "Send approved email"}
              </Btn>
            )
          ) : !needsReview ? null : (
            reviewToken ? (
              <Btn variant="outline" disabled={busy || dirty} onClick={() => void markStatus("approve")}>
                Approve this exact version
              </Btn>
            ) : (
              <Btn variant="outline" disabled={busy || reviewBusy} onClick={() => void startReview()} title={dirty ? "Save your changes first" : undefined}>
                Review for approval
              </Btn>
            )
          )}
          <Btn variant="primary" disabled={busy || sendBusy} onClick={() => void saveDraft()}>
            <Icon name="edit" size={14} /> {busy ? "Saving…" : "Save draft"}
          </Btn>
        </div>
      </ModalFoot>
    </ModalShell>
  );
}

function statusTone(status: CampaignStatus) {
  return status === "approved" ? "t-green" : status === "rejected" ? "t-red" : "t-grey";
}

function statusLabel(status: CampaignStatus) {
  if (status === "approved") return "Approved — ready to send";
  if (status === "rejected") return "Not approved";
  return "Draft";
}

function deliveryTone(status: CampaignDeliveryState) {
  return status === "delivered" ? "t-green" : status === "accepted" ? "t-blue" : status === "failed" ? "t-red" : status === "sending" || status === "unknown" ? "t-amber" : "t-grey";
}

function deliveryLabel(status: CampaignDeliveryState) {
  if (status === "delivered") return "Delivered";
  if (status === "accepted") return "Accepted by provider";
  if (status === "failed") return "Failed";
  if (status === "sending") return "Sending";
  if (status === "unknown") return "Outcome unknown — not confirmed sent";
  return "Ready";
}

function toDateInput(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function toTimeInput(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function composeSendAt(date: string, time: string): string | null {
  if (!date) return null;
  const value = new Date(time ? `${date}T${time}` : `${date}T00:00`);
  if (Number.isNaN(value.getTime())) return null;
  return value.toISOString();
}

interface ReviewedToken {
  contentVersion: number;
  renderEpoch: number;
  renderSha256: string;
  materialSha256: string;
}

interface ReviewSummary {
  contentVersion: number;
  audience: { mode: "audience"; id: string; name: string | null } | { mode: "single" };
  proposedSendAt: string | null;
}

/** Fields whose change requires a new approval (proposed time is informational). */
function materialOf(value: { name?: string | null; objective?: string | null; audienceId?: string | null; subject?: string | null; previewText?: string | null; content?: string | null; ctaUrl?: string | null }) {
  return [value.name ?? "", value.objective ?? "", value.audienceId ?? null, value.subject ?? null, value.previewText ?? null, value.content ?? "", value.ctaUrl ?? null];
}

function snapshotOf(campaign: CampaignRecord) {
  return JSON.stringify(materialOf({
    name: campaign.name,
    objective: campaign.objective ?? "",
    audienceId: campaign.audience_id ?? null,
    subject: campaign.subject ?? null,
    previewText: campaign.preview_text ?? null,
    content: campaign.content ?? "",
    ctaUrl: campaign.cta_url ?? null,
  }));
}

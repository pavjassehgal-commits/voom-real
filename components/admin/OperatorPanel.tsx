"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import type { RecoveryAction } from "@/lib/admin/data/account";
import type { BillingResult, OperationError, RecoveryResult } from "@/lib/admin/operations";

/**
 * Operator forms. They decide nothing: the server re-authorizes, validates,
 * rate-limits and records every request, and the database applies it once.
 */
export type ChangeBilling = (input: { businessId: string; requestKey: string; newPlan: string; expectedPlan: string; credits: number; reason: string; confirmation: string }) => Promise<BillingResult>;
export type RecoverJob = (input: { businessId: string; generationId: string; action: RecoveryAction; expectedUpdatedAt: string | null; evidence: string; confirmation: string }) => Promise<RecoveryResult>;

const ERRORS: Record<OperationError, string> = {
  not_allowed: "Not allowed. Changes need operator access and a code entered within the last hour. Sign out, sign in again and retry.",
  invalid: "Check the fields: something is missing or out of range. Nothing was changed.",
  confirmation: "The business name doesn't match. Nothing was changed.",
  nothing_to_change: "Choose a different plan or enter credits to give.",
  own_account: "You can't change your own account.",
  rate_limited: "Too many changes this hour. Nothing was changed.",
  changed: "This account or job changed since you opened the page. Nothing was changed; reload and look again.",
  already_used: "This request was already used for something else. Reload the page and start again.",
  not_onboarded: "This customer hasn't finished setting up, so their plan can't change yet.",
  email_not_unique: "This account's email couldn't be matched to exactly one account. Nothing was changed.",
  unavailable: "The data couldn't be read. Nothing was changed.",
  uncertain: "No clear answer came back, so the change may or may not have been applied. Reload and check the history below before trying again.",
};

function Confirm({ name, value, onChange }: { name: string; value: string; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <div className="adm-field">
      <label htmlFor={id}>Type <strong>{name}</strong> to confirm</label>
      <input id={id} className="adm-input adm-input--text" value={value} onChange={(event) => onChange(event.target.value)} autoComplete="off" spellCheck={false} />
    </div>
  );
}

function Message({ state }: { state: { ok: boolean; text: string } | null }) {
  return <div aria-live="polite">{state ? <p className={state.ok ? "adm-alert adm-alert--ok" : "adm-alert"}>{state.text}</p> : null}</div>;
}

export function BillingForm({ businessId, name, plan, changeBilling }: { businessId: string; name: string; plan: string; changeBilling: ChangeBilling }) {
  const router = useRouter(), planId = useId(), creditsId = useId(), reasonId = useId();
  // One key per intended change. It is kept until the change succeeds, so sending twice can never apply twice.
  const key = useRef<string | null>(null);
  const [next, setNext] = useState(plan), [credits, setCredits] = useState("0"), [reason, setReason] = useState(""), [confirmation, setConfirmation] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null), [pending, start] = useTransition();
  const amount = /^\d{1,4}$/.test(credits.trim()) ? Number(credits) : NaN;
  const changes = [next !== plan ? `plan ${plan} → ${next}` : null, amount > 0 ? `${amount} bonus credits` : null].filter(Boolean).join(" and ");
  const ready = Boolean(changes) && !Number.isNaN(amount) && reason.trim().length >= 10 && confirmation === name;
  const edit = <T,>(set: (value: T) => void) => (value: T) => { key.current = null; setMessage(null); set(value); };

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || pending) return;
    key.current ??= crypto.randomUUID();
    const requestKey = key.current;
    start(async () => {
      let result: BillingResult;
      try { result = await changeBilling({ businessId, requestKey, newPlan: next, expectedPlan: plan, credits: amount, reason, confirmation }); }
      catch { result = { ok: false, error: "uncertain" }; }
      if (!result.ok) return setMessage({ ok: false, text: ERRORS[result.error] });
      key.current = null; setCredits("0"); setReason(""); setConfirmation("");
      setMessage({ ok: true, text: `Done. Plan is ${result.after}${result.credits ? `; ${result.credits} bonus credits given` : ""}. It is in the history below.` });
      router.refresh();
    });
  }

  return (
    <form onSubmit={submit} noValidate>
      <Message state={message} />
      <div className="adm-field">
        <label htmlFor={planId}>Plan</label>
        <select id={planId} className="adm-input adm-input--text" value={next} onChange={(event) => edit(setNext)(event.target.value)}>
          {["free", "pro", "max"].map((value) => <option key={value} value={value}>{value[0].toUpperCase() + value.slice(1)}{value === plan ? " (current)" : ""}</option>)}
        </select>
      </div>
      <div className="adm-field">
        <label htmlFor={creditsId}>Bonus credits to give (0 to 2,000)</label>
        <input id={creditsId} className="adm-input adm-input--text" inputMode="numeric" value={credits} onChange={(event) => edit(setCredits)(event.target.value)} autoComplete="off" />
      </div>
      <div className="adm-field">
        <label htmlFor={reasonId}>Reason (kept permanently; no private details)</label>
        <input id={reasonId} className="adm-input adm-input--text" value={reason} maxLength={300} onChange={(event) => edit(setReason)(event.target.value)} autoComplete="off" />
      </div>
      <Confirm name={name} value={confirmation} onChange={edit(setConfirmation)} />
      <p className="adm-metric-source">
        {changes ? <>You are about to apply: <strong>{changes}</strong>. </> : null}
        This changes what the account may use. It takes no payment. Credits can&apos;t be taken back here, and a plan change turns automatic paid pictures and videos off.
      </p>
      <button type="submit" className="adm-button" disabled={!ready || pending}>{pending ? "Applying…" : "Apply change"}</button>
    </form>
  );
}

const RECOVERY: Record<RecoveryAction, { button: string; explain: string; evidence: string }> = {
  cancel_video_preparation: { button: "Stop and return credits", explain: "The video never reached the provider. It will be marked failed and its credits returned.", evidence: "What you checked" },
  confirmed_video_rejected: { button: "Mark rejected and return credits", explain: "Only if the provider's own dashboard shows it never accepted this video. If it did accept it, returning credits would give the video away.", evidence: "Where the provider shows it was not accepted" },
  refund_undelivered_image: { button: "Return credits", explain: "The picture never reached the post. It will be marked cancelled and its credits returned; it can't arrive later.", evidence: "What you checked" },
  refund_orphan_reservation: { button: "Return credits", explain: "Credits are held but no job exists for them. The hold will be returned.", evidence: "What you checked" },
};

export function RecoveryForm({ businessId, name, generationId, updatedAt, action, recoverJob, children }: {
  businessId: string; name: string; generationId: string; updatedAt: string | null; action: RecoveryAction; recoverJob: RecoverJob; children?: ReactNode;
}) {
  const router = useRouter(), evidenceId = useId(), copy = RECOVERY[action];
  const [evidence, setEvidence] = useState(""), [confirmation, setConfirmation] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null), [pending, start] = useTransition();
  const ready = evidence.trim().length >= 12 && confirmation === name;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || pending) return;
    start(async () => {
      let result: RecoveryResult;
      try { result = await recoverJob({ businessId, generationId, action, expectedUpdatedAt: updatedAt, evidence, confirmation }); }
      catch { result = { ok: false, error: "uncertain" }; }
      setMessage(result.ok ? { ok: true, text: "Done. The credits were returned once and the action was recorded." } : { ok: false, text: ERRORS[result.error] });
      if (result.ok) router.refresh();
    });
  }
  return (
    <details className="adm-details">
      <summary>{copy.button}</summary>
      {children}
      <form onSubmit={submit} noValidate>
        <Message state={message} />
        <p className="adm-metric-source">{copy.explain}</p>
        <div className="adm-field">
          <label htmlFor={evidenceId}>{copy.evidence} (kept permanently)</label>
          <input id={evidenceId} className="adm-input adm-input--text" value={evidence} maxLength={240} onChange={(event) => setEvidence(event.target.value)} autoComplete="off" />
        </div>
        <Confirm name={name} value={confirmation} onChange={setConfirmation} />
        <button type="submit" className="adm-button" disabled={!ready || pending}>{pending ? "Working…" : copy.button}</button>
      </form>
    </details>
  );
}

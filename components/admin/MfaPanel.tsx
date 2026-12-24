"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import type { AdminMfaStatus } from "@/lib/admin/authorization";
import type { ClaimResult, EnrollResult, VerifyResult } from "@/lib/admin/mfa";

/**
 * Admin-only MFA step. All decisions are made on the server: this component
 * only renders the state it was given and calls the two Server Actions, each
 * of which re-authorizes, rate-limits and audits independently.
 */

type Props = {
  status: Exclude<AdminMfaStatus, "ready">;
  /** The caller's own verified TOTP factor, for verify / reverify. */
  factorId: string | null;
  claimInvitation: (input: { code: string }) => Promise<ClaimResult>;
  startEnrollment: () => Promise<EnrollResult>;
  verifyCode: (input: { factorId: string; code: string }) => Promise<VerifyResult>;
};

const ERRORS: Record<string, string> = {
  invalid_code: "Enter the 6-digit code from your authenticator app.",
  rejected: "That code didn't match. Wait for the next code and try again.",
  rate_limited: "Too many attempts. Wait a few minutes, then try again.",
  not_allowed: "This step isn't available right now. Reload the page and try again.",
  unavailable: "The authentication service couldn't be reached. Try again shortly.",
  binding_failed: "Your authenticator couldn't be linked to your admin access, so it was removed. Reload and start again, or ask the project owner.",
  invalid_invitation_format: "Invitation codes are 64 letters and numbers (0–9, a–f). Paste the full code you were given.",
  invalid_invitation: "That invitation code isn't valid. Check it and try again — repeated wrong codes lock the invitation.",
  invitation_expired: "This invitation has expired. Ask the project owner for a new one.",
  invitation_locked: "This invitation is locked after too many wrong codes. Ask the project owner for a new one.",
  invitation_missing: "There is no active invitation for your account. Ask the project owner for one.",
};

const COPY: Record<Props["status"], { title: string; body: string }> = {
  invite_required: {
    title: "Enter your invitation",
    body: "Admin access starts with a one-time invitation code from the project owner, delivered to you directly. Enter it to set up your authenticator.",
  },
  invite_missing: {
    title: "Invitation needed",
    body: "There is no active admin invitation for your account, or it has expired. Ask the project owner to issue a new one.",
  },
  invite_locked: {
    title: "Invitation locked",
    body: "Your invitation was locked after too many wrong codes. Ask the project owner to issue a new one.",
  },
  recovery_required: {
    title: "Authenticator recovery needed",
    body: "The authenticator linked to your admin access is no longer available. Ask the project owner to revoke and re-grant your access; you will receive a new invitation.",
  },
  enroll: {
    title: "Protect admin access",
    body: "Invitation accepted. Set up an authenticator app now — it will be linked to your admin access and is the only one the console will accept.",
  },
  verify: {
    title: "Confirm it's you",
    body: "Enter the 6-digit code from your authenticator app to open the admin console.",
  },
  reverify: {
    title: "Verify again to continue",
    body: "For your security, admin sessions need a fresh code every 12 hours.",
  },
  unverifiable: {
    title: "MFA can't be confirmed",
    body: "Your session is MFA-verified, but Supabase Auth did not include verification timestamps in the access token. This usually means a custom access-token hook is rewriting the “amr” claim. Ask the project owner to check the Auth hook configuration.",
  },
  unsupported: {
    title: "Authenticator app required",
    body: "Your account uses a second factor this console can't verify. Ask the project owner to re-grant admin access, then enroll an authenticator app here.",
  },
  window_closed: {
    title: "Enrollment window has closed",
    body: "Admin MFA must be set up within 72 hours of access being granted. Ask the project owner to re-grant admin access to open a new window.",
  },
  untrusted: {
    title: "Access paused",
    body: "Your account has a second factor that is not the one linked to your admin access, so admin access is paused. Ask the project owner to review and re-grant access.",
  },
};

function CodeForm({ factorId, verifyCode, submitLabel }: { factorId: string; verifyCode: Props["verifyCode"]; submitLabel: string }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const inputId = useId();
  const errorId = useId();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = code.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(cleaned)) {
      setError(ERRORS.invalid_code);
      return;
    }
    setError(null);
    startTransition(async () => {
      // On success the action redirects to /admin and this never resolves here.
      const result = await verifyCode({ factorId, code: cleaned });
      if (result && !result.ok) {
        setError(ERRORS[result.error] ?? ERRORS.unavailable);
        setCode("");
      }
    });
  }

  return (
    <form onSubmit={submit} noValidate>
      <div aria-live="polite">
        {error ? (
          <p className="adm-alert" id={errorId} role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <div className="adm-field">
        <label htmlFor={inputId}>6-digit code</label>
        <input
          id={inputId}
          className="adm-input"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          maxLength={7}
          value={code}
          onChange={(event) => setCode(event.target.value.replace(/[^\d ]/g, ""))}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          disabled={pending}
          required
        />
      </div>
      <button className="adm-button" type="submit" disabled={pending}>
        {pending ? "Checking…" : submitLabel}
      </button>
    </form>
  );
}

function InvitationForm({ claimInvitation }: Pick<Props, "claimInvitation">) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const inputId = useId();
  const errorId = useId();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      // On success the action redirects back to this page in the enroll state.
      const result = await claimInvitation({ code });
      if (result && !result.ok) setError(ERRORS[result.error] ?? ERRORS.unavailable);
    });
  }

  return (
    <form onSubmit={submit} noValidate>
      <div aria-live="polite">
        {error ? (
          <p className="adm-alert" id={errorId} role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <div className="adm-field">
        <label htmlFor={inputId}>Invitation code</label>
        <input
          id={inputId}
          className="adm-input adm-input--code"
          name="invitation"
          autoComplete="off"
          spellCheck={false}
          maxLength={200}
          value={code}
          onChange={(event) => setCode(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          disabled={pending}
          required
        />
      </div>
      <button className="adm-button" type="submit" disabled={pending || code.trim().length === 0}>
        {pending ? "Checking…" : "Continue"}
      </button>
    </form>
  );
}

function Enrollment({ startEnrollment, verifyCode }: Pick<Props, "startEnrollment" | "verifyCode">) {
  const [enrollment, setEnrollment] = useState<Extract<EnrollResult, { ok: true }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!enrollment) {
    return (
      <>
        <div aria-live="polite">
          {error ? (
            <p className="adm-alert" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <button
          className="adm-button"
          type="button"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              setError(null);
              const result = await startEnrollment();
              if (result.ok) setEnrollment(result);
              else setError(ERRORS[result.error] ?? ERRORS.unavailable);
            })
          }
        >
          {pending ? "Preparing…" : "Set up authenticator app"}
        </button>
      </>
    );
  }

  return (
    <>
      <p>Scan this code with your authenticator app, then enter the 6-digit code it shows.</p>
      {enrollment.qrCode ? (
        // eslint-disable-next-line @next/next/no-img-element -- Supabase returns the QR code as an SVG data URI.
        <img className="adm-qr" src={enrollment.qrCode} alt="QR code to add Voom Admin to your authenticator app" width={184} height={184} />
      ) : null}
      <p style={{ marginBottom: 0 }}>Can&apos;t scan? Enter this setup key instead:</p>
      <code className="adm-secret">{enrollment.secret}</code>
      <CodeForm factorId={enrollment.factorId} verifyCode={verifyCode} submitLabel="Verify and continue" />
    </>
  );
}

const BLOCKED: ReadonlySet<Props["status"]> = new Set([
  "invite_missing",
  "invite_locked",
  "recovery_required",
  "unverifiable",
  "unsupported",
  "window_closed",
  "untrusted",
]);

export function MfaPanel({ status, factorId, claimInvitation, startEnrollment, verifyCode }: Props) {
  const copy = COPY[status];
  const blocked = BLOCKED.has(status);
  return (
    <>
      <h1>{copy.title}</h1>
      {blocked ? (
        <p className="adm-alert adm-alert--note">{copy.body}</p>
      ) : (
        <p>{copy.body}</p>
      )}
      {status === "invite_required" ? <InvitationForm claimInvitation={claimInvitation} /> : null}
      {status === "enroll" ? <Enrollment startEnrollment={startEnrollment} verifyCode={verifyCode} /> : null}
      {(status === "verify" || status === "reverify") && factorId ? (
        <CodeForm factorId={factorId} verifyCode={verifyCode} submitLabel="Verify" />
      ) : null}
    </>
  );
}

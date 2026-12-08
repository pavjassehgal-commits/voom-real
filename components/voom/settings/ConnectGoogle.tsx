"use client";

import Script from "next/script";
import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { createGoogleConnectWindow, googleConnectRequestIsCurrent } from "@/lib/auth/google-connect-window";
import { BTN } from "@/components/voom/redesign/ui";

type GoogleIdentity = {
  initialize: (options: { client_id: string; nonce: string; auto_select: boolean; button_auto_select: boolean;
    ux_mode: string; callback: (result: { credential: string }) => void }) => void;
  renderButton: (element: HTMLElement, options: { theme: string; size: string; text: string }) => void;
};
function googleIdentity() {
  return (window as Window & { google?: { accounts?: { id?: GoogleIdentity } } }).google?.accounts?.id;
}
export function ConnectGoogle() {
  const [clientId, setClientId] = useState<string>();
  const [password, setPassword] = useState("");
  const [ticket, setTicket] = useState<{ id: string; nonce: string; validForMs: number }>();
  const [secondsLeft, setSecondsLeft] = useState(0);
  const verification = useRef<{ id: string; guard: ReturnType<typeof createGoogleConnectWindow>; submitting: boolean } | null>(null);
  const [scriptReady, setScriptReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [done, setDone] = useState(false);
  const button = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    void fetch("/api/auth/connect-google", { cache: "no-store" }).then((r) => r.json()).then((body) => {
      if (active && body.enabled && typeof body.clientId === "string") setClientId(body.clientId);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!ticket) return;
    let active = true;
    const guard = createGoogleConnectWindow(ticket.validForMs, () => {
      if (!active) return;
      // Remove Google's iframe synchronously, including while React is busy.
      button.current?.replaceChildren();
      setTicket(undefined);
      setBusy(false);
      setMessage("Verification expired or your session changed. Start again from your account settings.");
    });
    verification.current = { id: ticket.id, guard, submitting: false };
    async function recheck() {
      if (!guard.check() || verification.current?.submitting) return;
      const valid = await googleConnectRequestIsCurrent(ticket!.id);
      if (active && !valid) guard.invalidate();
    }
    function onReturn() { if (guard.check()) void recheck(); }
    const countdown = window.setInterval(() => setSecondsLeft(Math.ceil(guard.remainingMs() / 1000)), 1000);
    const sessionPoll = window.setInterval(() => { void recheck(); }, 5000);
    setSecondsLeft(Math.ceil(guard.remainingMs() / 1000));
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    // Auth events remove stale UI promptly; refresh alone keeps the same
    // session, so the server-bound status check decides whether it is valid.
    let unsubscribe: (() => void) | undefined;
    void import("@/utils/supabase/client").then(({ createClient }) => {
      if (!active) return;
      const { data } = createClient().auth.onAuthStateChange((event) => {
        if (event === "SIGNED_OUT" || event === "USER_UPDATED" || event === "PASSWORD_RECOVERY") guard.invalidate();
        else if (event !== "INITIAL_SESSION") queueMicrotask(() => { if (active) void recheck(); });
      });
      unsubscribe = () => data.subscription.unsubscribe();
    }).catch(() => { if (active) guard.invalidate(); });
    return () => {
      active = false; guard.dispose(); unsubscribe?.();
      if (verification.current?.id === ticket.id) verification.current = null;
      window.clearInterval(countdown); window.clearInterval(sessionPoll);
      window.removeEventListener("focus", onReturn); document.removeEventListener("visibilitychange", onReturn);
    };
  }, [ticket]);
  useEffect(() => {
    const identity = googleIdentity(), target = button.current;
    if (!ticket || !clientId || !scriptReady || !identity || !target || !verification.current?.guard.check()) return;
    let active = true, submitted = false;
    identity.initialize({ client_id: clientId, nonce: ticket.nonce, auto_select: false, button_auto_select: false, ux_mode: "popup",
      callback: async ({ credential }) => {
        const current = verification.current;
        if (!active || submitted || current?.id !== ticket.id || !current.guard.check()) return;
        submitted = true;
        current.submitting = true;
        setBusy(true);
        setMessage("");
        try {
          // Recheck the bound account/session before sending a Google token.
          if (!await googleConnectRequestIsCurrent(ticket.id) || !current.guard.check()) {
            current.guard.invalidate(); return;
          }
          if (!active) return;
          const response = await fetch("/api/auth/connect-google", { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "finish", id: ticket.id, credential }) });
          const body = await response.json();
          if (!active) return;
          setDone(response.ok && body.approved === true);
          setMessage(response.ok ? body.message : body.error);
          setTicket(undefined);
        } catch {
          if (active) { setMessage("Connection interrupted. Start again; your password login is unchanged."); setTicket(undefined); }
        } finally { if (active) setBusy(false); }
      },
    });
    target.replaceChildren();
    identity.renderButton(target, { theme: "outline", size: "large", text: "continue_with" });
    return () => { active = false; target.replaceChildren(); };
  }, [ticket, clientId, scriptReady]);
  async function start(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setMessage(""); setDone(false); setTicket(undefined);
    const requestStarted = performance.now();
    try {
      const response = await fetch("/api/auth/connect-google", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "begin", password }) });
      const body = await response.json();
      setPassword("");
      if (response.ok && typeof body.remainingMs === "number" && Number.isFinite(body.remainingMs)) {
        // Subtract the full request duration conservatively. A slow network or
        // skewed browser wall clock must never extend server verification.
        const validForMs = body.remainingMs - (performance.now() - requestStarted);
        if (validForMs <= 0) setMessage("Verification expired. Start again from your account settings.");
        else setTicket({ id: body.id, nonce: body.nonce, validForMs });
      } else setMessage(body.error ?? "Verification could not be started. Try again.");
    } catch { setMessage("Connection interrupted. Try again; your password login is unchanged."); }
    finally { setPassword(""); setBusy(false); }
  }
  if (!clientId) return null;
  return <section className="border-t border-line px-5 py-5 sm:px-6" aria-label="Connect Google">
    {ticket && <Script src="https://accounts.google.com/gsi/client" strategy="afterInteractive"
      onReady={() => setScriptReady(true)} onError={() => { setMessage("Google could not load. Allow Google popups, then start again."); setTicket(undefined); }} />}
    <h3 className="text-[14px] font-semibold text-text">Connect Google</h3>
    <p className="mt-1 text-[13px] text-text-2">Keep your existing account and workspace. Verify your current VOOM password, then choose the Google account with the same email address. An existing Google link alone is never enough.</p>
    {!done && !ticket && <form onSubmit={start} className="mt-4 grid max-w-sm gap-3">
      <label className="text-[13px] text-text">Current VOOM password
        <input className={`${BTN.field} mt-1 w-full`} type="password" autoComplete="current-password" required maxLength={1024}
          value={password} onChange={(event) => setPassword(event.target.value)} disabled={busy} />
      </label>
      <button className={BTN.primary} disabled={busy} type="submit">{busy ? "Verifying…" : "Verify password"}</button>
    </form>}
    {ticket && <div className="mt-4 space-y-3">
      <p className="text-[13px] text-text-2">Password verified. {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, "0")} remaining. Allow the Google account popup.</p>
      <div ref={button} aria-label="Verify your Google account" aria-busy={busy} />
      <button type="button" className={BTN.quiet} disabled={busy} onClick={() => { setTicket(undefined); setMessage(""); }}>Cancel / start again</button>
    </div>}
    {message && <p role="status" className="mt-3 text-[13px] text-text">{message}</p>}
    {!done && <p className="mt-3 text-[12.5px] text-text-2"><Link href="/forgot-password" className="underline">Recover your VOOM password</Link>. Different addresses, MFA, SSO or conflicting accounts need individual support; no accounts are merged here.</p>}
  </section>;
}

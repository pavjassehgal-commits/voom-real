"use client";

import { useState } from "react";
import type { CampaignDeliveryView } from "@/lib/voom/types";
import { Btn } from "@/components/voom/ui/primitives";

/**
 * E1 send truth for one campaign email, shared by the editor and the timeline.
 *
 * - Shows why sending is unavailable when the current approval is not
 *   send-eligible (legacy, stale version, stale branding/sender/audience).
 * - Lists recipients whose provider outcome is unknown or refused. Unknown is
 *   never presented as accepted or sent.
 * - Resolve re-submits the SAME stored message with the SAME idempotency key,
 *   only while the provider's replay window is open. The provider will not
 *   create a second copy of a message it already accepted under that key; if
 *   the first attempt never reached it, Resolve delivers that one message now.
 *   It is always an explicit owner click, never automatic.
 */
export function E1SendStatus({
  campaignId,
  delivery,
  onDelivery,
  onReview,
}: {
  campaignId: string;
  delivery: CampaignDeliveryView | null;
  onDelivery: (next: CampaignDeliveryView) => void;
  onReview?: () => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const e1 = delivery?.e1;
  if (!e1) return null;

  async function resolve(envelopeId: string) {
    setBusyId(envelopeId);
    setMessage("");
    setError("");
    try {
      const response = await fetch(`/api/voom/campaigns/${encodeURIComponent(campaignId)}/delivery`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resolveEnvelopeId: envelopeId }),
      });
      const data = await response.json() as { delivery?: CampaignDeliveryView; message?: string; error?: string };
      if (data.delivery) onDelivery(data.delivery);
      if (data.error) setError(data.error);
      else setMessage(data.message ?? "Accepted by the provider.");
    } catch {
      setError("Voom couldn't re-check that send. Its outcome stays unknown; nothing was retried automatically.");
    } finally {
      setBusyId(null);
    }
  }

  const needsReview = e1.eligibility !== "eligible" && e1.eligibility !== "not_approved";
  const { unknown, provider_refused: refused, dispatching } = e1.counts;

  return (
    <div className="space-y-2" data-e1-send-status>
      {needsReview && (
        <div className="rounded-xl border border-amber bg-amber/[.08] p-3 text-[12.5px] leading-[1.55] text-text-2">
          <b>Sending is paused.</b> {e1.eligibilityMessage}
          {onReview && (
            <div className="mt-2">
              <Btn size="sm" variant="outline" onClick={onReview}>Review for approval</Btn>
            </div>
          )}
        </div>
      )}

      {(unknown > 0 || refused > 0 || dispatching > 0 || e1.legacyUnresolved > 0) && (
        <div className="rounded-xl border border-line-2 bg-surface-2 p-3 text-[12.5px] leading-[1.55] text-text-2">
          <p>
            {unknown > 0 && <><b>{unknown}</b> with an unknown provider outcome (not confirmed as accepted). </>}
            {refused > 0 && <><b>{refused}</b> refused by the provider. </>}
            {dispatching > 0 && <><b>{dispatching}</b> still being sent. </>}
            {e1.legacyUnresolved > 0 && <><b>{e1.legacyUnresolved}</b> from before exact-version tracking with an unresolved outcome — never resent automatically. </>}
            Voom never retries these automatically.
          </p>
          {e1.unresolved.length > 0 && (
            <ul className="mt-2 space-y-1.5">
              {e1.unresolved.map((item) => (
                <li key={item.envelopeId} className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[12px]">{item.destination}</span>
                  <span className="text-text-3">
                    {item.state === "unknown" ? "Outcome unknown" : item.state === "provider_refused" ? "Refused by provider" : "Sending"}
                  </span>
                  {item.replayOpen ? (
                    <Btn size="sm" variant="outline" disabled={busyId !== null} onClick={() => void resolve(item.envelopeId)}>
                      {busyId === item.envelopeId ? "Checking…" : "Resolve (same message, no duplicate)"}
                    </Btn>
                  ) : item.state !== "dispatching" ? (
                    <span className="text-[11.5px] text-text-3">The safe re-check window has closed; kept for review.</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-[11.5px] text-text-3">
            Resolve re-submits the identical stored message with the same idempotency key while the provider&apos;s replay window is open. A message the provider already accepted is not sent twice; one that never reached it is sent once now.
          </p>
        </div>
      )}

      {message && <p role="status" className="text-[12px] text-green">{message}</p>}
      {error && <p role="alert" className="text-[12px] text-red">{error}</p>}
    </div>
  );
}

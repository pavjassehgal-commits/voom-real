import { canUseAutomationMode, type PlanId } from "@/lib/billing/plans";
import type { CreditSummary } from "@/lib/billing/ledger";

/** Display only: the server remains responsible for authorizing every action. */
export function BillingModes({ plan, summary }: {
  plan: PlanId;
  summary: Pick<CreditSummary, "plan" | "starterEligible" | "adminCreditEligible"> | null;
}) {
  const starterFree = plan === "free" && summary?.plan === plan && summary.starterEligible === true;
  const modes = (["manual", "assisted", "autopilot"] as const)
    .filter(mode => canUseAutomationMode(plan, mode, starterFree));

  return <>
    <p className="mt-1.5 text-[13px] text-text-2">Modes: {modes.map(mode => mode.charAt(0).toUpperCase() + mode.slice(1)).join(", ")}</p>
    {summary?.adminCreditEligible && <p className="mt-2 text-[12px] leading-relaxed text-text-3">Admin-gifted credits can separately fund images and videos you explicitly request. They do not enable automatic media or Autopilot.</p>}
    {starterFree && <p className="mt-2 text-[12px] leading-relaxed text-text-3">
      Assisted drafts for your approval. Your one-time starter credits cover up to three images in total, requested by you. {summary?.adminCreditEligible ? "Starter credits cover images only. Gifted credits are separate; automatic paid media and Autopilot remain unavailable on Free." : "No monthly credits, AI video, automatic paid media or Autopilot."}
    </p>}
  </>;
}

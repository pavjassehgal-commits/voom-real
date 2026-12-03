// Pure presentation/mode calculation. Trusted eligibility must still be read
// and enforced by the server before any work or spending is authorized.
import { canUseAutomationMode, normalizePlan } from '@/lib/billing/plans';
import { confirmedAutomationMode, type AutomationModeValue } from './automation';

/**
 * The mode automation may actually run with for a stored value and plan: only
 * a confirmed canonical mode, capped at what the plan includes (Autopilot on
 * Pro runs as Assisted; anything unentitled on Free runs as Manual). A forged
 * or stale value can therefore never act above the account's entitlement.
 */
export function effectiveAutomationMode(value: string | null | undefined, plan: string | null | undefined, starterEligible = false): AutomationModeValue {
  const mode = confirmedAutomationMode(value);
  const planId = normalizePlan(plan);
  if (canUseAutomationMode(planId, mode, starterEligible)) return mode;
  if (mode === "autopilot" && canUseAutomationMode(planId, "assisted", starterEligible)) return "assisted";
  return "manual";
}

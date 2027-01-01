/**
 * Money at the AI provider: when a refusal is worth waiting for, and when it isn't.
 * Neither kind is charged.
 */
import { saysHeld } from "@/lib/ai/held-credits";
import { AiError } from "@/lib/ai/types";
import { MediaError } from "@/lib/media/types";

const MOST_HELD = 12, FIRST_REST = 20, LONGEST_REST = 300, MOST_ASKED = 30 * 60;

/** Refused for money, whichever kind. */
export const refusedForMoney = (reason: unknown): reason is MediaError | AiError => (reason instanceof MediaError && reason.code === "insufficient_credits") || (reason instanceof AiError && Boolean(reason.credits));
export function heldByOthers(reason: unknown): boolean {
  if (reason instanceof AiError) return reason.credits === "held";
  return reason instanceof MediaError && refusedForMoney(reason) && saysHeld({ source: reason.diagnostic?.provider_details?.limit_source, reason: reason.diagnostic?.provider_details?.reason, message: reason.diagnostic?.provider_message });
}
/** How long the provider asked to wait, in seconds. */
export function askedToWait(reason: unknown): number | null {
  if (reason instanceof AiError) return reason.retryAfterSeconds ?? null; if (!(reason instanceof MediaError)) return null;
  const said = Number(reason.diagnostic?.provider_details?.retry_after); return reason.retryAfterMs !== null ? reason.retryAfterMs / 1000 : said > 0 ? said : null;
}

interface Asked { at: string; seconds: number; held?: { wait: number | null } }
const heldInARow = (requests: readonly Asked[]) => { let count = 0; for (let index = requests.length - 1; index >= 0 && requests[index].held; index -= 1) count += 1; return count; };
/** Whether one more refusal may still be waited out. */
export const mayWait = (requests: readonly Asked[]) => heldInARow(requests) < MOST_HELD;
/** When the next request may be sent after such a refusal: never before the provider said, and a little later each time. */
export function restsUntil(requests: readonly Asked[]): number {
  const last = requests.at(-1), times = heldInARow(requests); if (!last?.held) return 0;
  return Date.parse(last.at) + (last.seconds + Math.max(Math.min(last.held.wait ?? 0, MOST_ASKED), Math.min(FIRST_REST * 2 ** (times - 1), LONGEST_REST))) * 1000;
}

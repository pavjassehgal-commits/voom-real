import "server-only";
import { AiError, type AiProvider } from "@/lib/ai";
import { getAiConfig } from "@/lib/ai/config";
import { OpenAiCompatibleProvider } from "@/lib/ai/openai-compatible";
import type { ProviderUsageAttempt } from "@/lib/ai/usage";
import { askedToWait, heldByOthers } from "../studio/funds.ts";

/**
 * What each paid request was, how long it took and what it cost. Kept with the
 * Lab run only: nothing here reaches customer usage or credit records.
 *
 * Pictures and videos carry the amount the provider stated. The writing
 * provider may state only tokens; that cost is then worked out from its
 * published price and marked as such. An unknown cost is null, never zero.
 */
export interface LabRequest {
  step: string;
  at: string;
  seconds: number;
  /** Set when something outside the provider lengthened this time. Shown, never compared. */
  timing?: "unreliable";
  usd: number | null;
  /** not_charged: refused before anything ran, which is certainly free. */
  costBasis: "stated_by_provider" | "from_published_price" | "not_charged" | "unknown";
  /** The amount set aside for it. The unused part goes back when the cost is known. */
  hold?: string;
  ok: boolean;
  /** Refused because running requests held the money, with the wait the provider asked for in seconds. */
  held?: { wait: number | null };
  /** What the provider said when it refused. For the owner's records, never shown to a customer. */
  refused?: string;
  /** The Voom version that sent it, when the deployment states one. */
  build?: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  /** Requests the client sent for this one step, retries included. */
  attempts?: number;
  /** The writing provider's answer, so a refusal by our own checks can be explained later. */
  answer?: unknown;
  sent: { system: string; user: string } | { prompt: string };
}

export type LabRecorder = (request: LabRequest) => void;

const sum = (values: (number | null | undefined)[]) => (values.length && values.every((value) => typeof value === "number") ? (values as number[]).reduce((a, b) => a + b, 0) : null);

/** Records every writing request, refused ones included. Only refusals for speed or money are certainly free. */
export function recordedAi(record: LabRecorder, now: () => number, make = (onAttempt: (attempt: ProviderUsageAttempt) => Promise<void>): Pick<AiProvider, "structured"> => new OpenAiCompatibleProvider(getAiConfig(), onAttempt)): Pick<AiProvider, "structured"> {
  let attempts: ProviderUsageAttempt[] = [];
  const ai = make(async (attempt) => { attempts.push(attempt); });
  return {
    async structured(request) {
      attempts = [];
      const started = now(), step = request.jsonSchema?.name ?? request.usage?.operationType ?? "text";
      const text = (role: string) => { const content = request.messages.find((message) => message.role === role)?.content; return typeof content === "string" ? content : ""; };
      const done = (ok: boolean, answer?: unknown, held?: LabRequest["held"]) => {
        const charged = attempts.filter((attempt) => attempt.errorCode !== "rate_limited" && attempt.httpStatus !== 402);
        const stated = charged.length ? sum(charged.map((attempt) => attempt.observedCostUsd)) : null;
        const usd = stated !== null ? stated : charged.length ? sum(charged.map((attempt) => attempt.estimatedCostUsd)) : attempts.length ? 0 : null;
        record({
          step, at: new Date(started).toISOString(), seconds: (now() - started) / 1000, usd, costBasis: usd === null ? "unknown" : !charged.length ? "not_charged" : stated !== null ? "stated_by_provider" : "from_published_price", ok, ...(held ? { held } : {}), attempts: attempts.length, ...(ok ? { answer } : {}),
          inputTokens: sum(charged.map((attempt) => attempt.inputTokens)), outputTokens: sum(charged.map((attempt) => attempt.outputTokens)), sent: { system: text("system"), user: text("user") },
        });
      };
      try {
        const answer = await ai.structured({ ...request, usage: { ownerId: "creative-lab", operationKey: "creative-lab", operationType: step, category: "text" } });
        done(true, answer);
        return answer;
      } catch (reason) {
        done(false, undefined, heldByOthers(reason) ? { wait: askedToWait(reason) } : undefined);
        throw reason;
      }
    },
  };
}

/**
 * The text provider allows a set number of words a minute and refuses the rest
 * without running them. Waiting is free; restarting the post would pay twice.
 */
export function patient(ai: Pick<AiProvider, "structured">, wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))): Pick<AiProvider, "structured"> {
  return {
    async structured(request) {
      for (let attempt = 1; ; attempt += 1) {
        try { return await ai.structured(request); }
        catch (reason) {
          if (!(reason instanceof AiError) || reason.code !== "rate_limited" || attempt >= 4) throw reason;
          await wait(attempt * 15_000);
        }
      }
    },
  };
}

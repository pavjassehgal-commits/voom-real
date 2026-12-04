/**
 * Wave 2.3 — Meeting point 2: the change box (blueprint section 5).
 *
 * "The editor (Track A) sends 'this post, this sentence' to the engine
 * (Track B) and gets back a new version."
 *
 * This file is ONLY the integration boundary. It does not implement, call or
 * replace the Creative Director engine (owned by Track B under lib/creative/).
 * Until Track B provides a port, the editor uses UNAVAILABLE_CHANGE_PORT and
 * the change box is not shown, so today's customer experience is unchanged.
 *
 * Rules the boundary enforces on Track A's side:
 * - A request always names the SAVED content version it applies to. Unsaved
 *   edits are never sent; the owner saves first. A stale version is refused
 *   by the server, exactly like approval.
 * - Layer changes (hide/move text and logo) are free and instant; picture
 *   changes are priced by the engine and enforced by the existing credit
 *   ledger on the server. The browser never decides a price.
 * - The result is a new picture version. Applying it to an approved post
 *   withdraws that approval (database content-version trigger), so the owner
 *   reviews again.
 */

export const CHANGE_INSTRUCTION_MAX = 500;

/** Free, instant layer edits Voom draws on top of the picture. */
export const LAYER_CHANGES = [
  { id: "hide_brand_name", label: "Hide brand name" },
  { id: "hide_offer_text", label: "Hide offer text" },
  { id: "move_text_top", label: "Move text to top" },
] as const;

export type LayerChangeId = (typeof LAYER_CHANGES)[number]["id"];

export interface ChangeRequest {
  draftId: string;
  /** The saved content version the owner is looking at. */
  contentVersion: number;
  /** The picture version the change starts from (a version-strip id). */
  baseVersionId: string | null;
  /** "This sentence". Empty when only layer changes are requested. */
  instruction: string;
  layers: LayerChangeId[];
  /** One key per click so a retried request is never charged twice. */
  idempotencyKey: string;
}

export type ChangeRequestResult =
  | { ok: true; versionId: string; contentVersion: number; message: string }
  | { ok: false; code: "unavailable" | "stale_version" | "insufficient_credits" | "invalid" | "failed"; message: string };

export interface ChangeRequestPort {
  /** False until Track B's engine is switched on for this account. */
  available: boolean;
  /** Credits a picture change costs, as reported by the server. Null = unknown. */
  pictureChangeCredits: number | null;
  submit(request: ChangeRequest): Promise<ChangeRequestResult>;
}

export const UNAVAILABLE_CHANGE_PORT: ChangeRequestPort = Object.freeze({
  available: false,
  pictureChangeCredits: null,
  async submit(): Promise<ChangeRequestResult> {
    return { ok: false, code: "unavailable", message: "Picture changes are not switched on for this account yet. Nothing was changed or charged." };
  },
});

const LAYER_IDS = new Set<string>(LAYER_CHANGES.map((layer) => layer.id));

/**
 * Builds a request only from saved, authoritative state. Returns an error
 * message instead when the request must not be sent.
 */
export function buildChangeRequest(input: {
  draftId: string;
  savedContentVersion: number | null | undefined;
  dirty: boolean;
  baseVersionId: string | null;
  instruction: string;
  layers: readonly string[];
  idempotencyKey: string;
}): { ok: true; request: ChangeRequest } | { ok: false; error: string } {
  if (input.dirty) return { ok: false, error: "Save your caption and schedule first, so the change applies to the version you reviewed." };
  const version = input.savedContentVersion;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    return { ok: false, error: "Refresh this post before asking for a change." };
  }
  const instruction = input.instruction.replace(/\s+/g, " ").trim();
  if (instruction.length > CHANGE_INSTRUCTION_MAX) return { ok: false, error: `Keep the change to ${CHANGE_INSTRUCTION_MAX} characters.` };
  const layers = [...new Set(input.layers)].filter((layer): layer is LayerChangeId => LAYER_IDS.has(layer));
  if (layers.length !== new Set(input.layers).size) return { ok: false, error: "That layer change is not available." };
  if (!instruction && !layers.length) return { ok: false, error: "Say what should change, or pick a quick change." };
  if (!/^[A-Za-z0-9-]{16,200}$/.test(input.idempotencyKey)) return { ok: false, error: "Refresh this post before asking for a change." };
  return {
    ok: true,
    request: { draftId: input.draftId, contentVersion: version, baseVersionId: input.baseVersionId, instruction, layers, idempotencyKey: input.idempotencyKey },
  };
}

/** Layer-only requests never spend credits; picture changes use the server price. */
export function changeCostLabel(input: { instruction: string; layers: readonly string[]; pictureChangeCredits: number | null }): string {
  if (!input.instruction.trim()) return input.layers.length ? "Free" : "";
  return input.pictureChangeCredits === null ? "Credits shown before charging" : `${input.pictureChangeCredits} credits`;
}

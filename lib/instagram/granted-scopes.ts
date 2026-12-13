import { INSTAGRAM_SCOPES } from "./scopes.ts";

/**
 * What Meta itself confirmed about the permissions granted at consent.
 *
 * - `confirmed`: Meta returned the granted list and it contains every scope Voom requested.
 * - `partial`: Meta returned the granted list and at least one requested scope is missing.
 * - `unverified`: Meta returned no recognisable list, so nothing is known beyond the request.
 *
 * This is evidence only. It does not change what is stored or how publishing readiness is decided:
 * stricter enforcement waits until Meta's real response format has been validated in Production.
 */
export type InstagramScopeProvenance = "confirmed" | "partial" | "unverified";

const KNOWN = new Set<string>(INSTAGRAM_SCOPES);

/**
 * Reads the `permissions` value of Meta's code-exchange response. Meta documents it as a
 * comma-separated string; an array is accepted too. Only scopes Voom requests are kept.
 * Returns null when the value is absent, malformed or contains nothing recognisable, so an
 * unexpected format can never be mistaken for a confirmed (or refused) grant.
 */
export function parseGrantedPermissions(value: unknown): string[] | null {
  const raw = typeof value === "string" ? value.split(",") : Array.isArray(value) ? value : null;
  if (!raw) return null;
  const granted = [...new Set(raw
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => KNOWN.has(entry)))];
  return granted.length ? granted : null;
}

export function grantedScopeProvenance(granted: readonly string[] | null): InstagramScopeProvenance {
  if (!granted) return "unverified";
  return INSTAGRAM_SCOPES.every((scope) => granted.includes(scope)) ? "confirmed" : "partial";
}

/** Requested scopes Meta reported as not granted (empty unless provenance is `partial`). */
export function missingGrantedScopes(granted: readonly string[] | null): string[] {
  if (!granted) return [];
  return INSTAGRAM_SCOPES.filter((scope) => !granted.includes(scope));
}

/**
 * The single log line the OAuth callback may write about permissions: fixed keys, counts and
 * yes/no flags only. Never a token, account id, username or raw provider body.
 */
export function scopeEvidenceLogLine(granted: readonly string[] | null): string {
  const provenance = grantedScopeProvenance(granted);
  const publish = granted ? (granted.includes("instagram_business_content_publish") ? "yes" : "no") : "unknown";
  return `instagram_scope_evidence source=${granted ? "meta" : "requested_only"} provenance=${provenance} granted=${granted?.length ?? 0} publish=${publish}`;
}

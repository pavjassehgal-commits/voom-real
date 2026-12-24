import "server-only";

import { notFound, redirect } from "next/navigation";
import {
  AdminAccessDeniedError,
  MFA_RESOLVABLE_DENIALS,
  defaultAdminAuthDeps,
  evaluateAdminAccess,
  evaluateAdminEnrollmentAccess,
  type AdminAccessRequest,
  type AdminAuthDeps,
  type AdminEnrollmentContext,
  type AdminSession,
} from "./authorization";

/**
 * Entry-point guards. Each admin page, route handler and server action calls
 * exactly one of these at its top, before any data access.
 *
 * Every denial — anonymous, ordinary user, inactive admin, missing MFA or an
 * internal failure — looks identical from outside (a plain 404), so the admin
 * surface does not reveal whether it exists or why access was refused. The
 * specific reason is kept server-side in the audit log.
 *
 * The single exception is deliberate: a caller who IS an active administrator
 * (confirmed server-side by `evaluateAdminEnrollmentAccess`) but whose MFA is
 * missing, stale or untrusted is redirected to /admin/mfa to resolve it.
 */

export const ADMIN_MFA_PATH = "/admin/mfa";
export const ADMIN_HOME_PATH = "/admin";

const NO_STORE = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" } as const;

/** Server Component / page guard: renders the 404 page on any denial. */
export async function requireAdminPage(
  request: AdminAccessRequest,
  deps: AdminAuthDeps = defaultAdminAuthDeps(),
): Promise<AdminSession> {
  const decision = await evaluateAdminAccess(request, deps);
  if (!decision.ok) notFound();
  return decision.session;
}

/**
 * Console page/layout guard. Like `requireAdminPage`, but an administrator
 * who only lacks usable MFA is sent to /admin/mfa instead of a 404. The
 * membership check behind that redirect runs only for MFA-type denials, and a
 * non-administrator still receives the identical 404.
 */
export async function requireAdminConsole(
  request: AdminAccessRequest,
  deps: AdminAuthDeps = defaultAdminAuthDeps(),
): Promise<AdminSession> {
  const decision = await evaluateAdminAccess(request, deps);
  if (decision.ok) return decision.session;
  if (MFA_RESOLVABLE_DENIALS.has(decision.reason)) {
    const enrollment = await evaluateAdminEnrollmentAccess({ action: "admin.mfa.prompt" }, deps);
    if (enrollment.ok) redirect(ADMIN_MFA_PATH);
  }
  notFound();
}

/** /admin/mfa page guard: administrators only, MFA not yet required. */
export async function requireAdminEnrollmentPage(
  request: AdminAccessRequest,
  deps: AdminAuthDeps = defaultAdminAuthDeps(),
): Promise<AdminEnrollmentContext> {
  const decision = await evaluateAdminEnrollmentAccess(request, deps);
  if (!decision.ok) notFound();
  return decision.context;
}

/** /admin/mfa Server Action guard: throws a generic error on any denial. */
export async function requireAdminEnrollmentAction(
  request: AdminAccessRequest,
  deps: AdminAuthDeps = defaultAdminAuthDeps(),
): Promise<AdminEnrollmentContext> {
  const decision = await evaluateAdminEnrollmentAccess(request, deps);
  if (!decision.ok) throw new AdminAccessDeniedError(decision.reason, decision.requestId);
  return decision.context;
}

/** Server Action guard: throws a generic error on any denial. */
export async function requireAdminAction(
  request: AdminAccessRequest,
  deps: AdminAuthDeps = defaultAdminAuthDeps(),
): Promise<AdminSession> {
  const decision = await evaluateAdminAccess(request, deps);
  if (!decision.ok) throw new AdminAccessDeniedError(decision.reason, decision.requestId);
  return decision.session;
}

/** Uniform response for any denied admin API request. */
export function adminDeniedResponse(): Response {
  return Response.json({ error: "Not found." }, { status: 404, headers: NO_STORE });
}

/**
 * Route Handler wrapper. The handler only runs after authorization succeeds;
 * its response always carries no-store headers. A thrown handler error becomes
 * a generic 500 so raw database or provider errors never leave the server.
 */
export function withAdminRoute<Ctx = unknown>(
  request: AdminAccessRequest,
  handler: (req: Request, admin: AdminSession, ctx: Ctx) => Promise<Response>,
  depsFactory: () => AdminAuthDeps = defaultAdminAuthDeps,
): (req: Request, ctx: Ctx) => Promise<Response> {
  return async (req, ctx) => {
    const decision = await evaluateAdminAccess(request, depsFactory());
    if (!decision.ok) return adminDeniedResponse();
    let response: Response;
    try {
      response = await handler(req, decision.session, ctx);
    } catch {
      return Response.json({ error: "Something went wrong." }, { status: 500, headers: NO_STORE });
    }
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(NO_STORE)) headers.set(key, value);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };
}

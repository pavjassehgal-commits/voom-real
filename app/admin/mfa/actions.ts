"use server";

import { redirect } from "next/navigation";
import { requireAdminEnrollmentAction } from "@/lib/admin/guards";
import {
  claimAdminInvitation,
  defaultAdminMfaDeps,
  startAdminTotpEnrollment,
  verifyAdminTotp,
  type ClaimResult,
  type EnrollResult,
  type VerifyResult,
} from "@/lib/admin/mfa";

/*
 * Server Actions for /admin/mfa. Each one re-authorizes from scratch (session,
 * Auth server, active admin membership) before doing anything — a page-level
 * check is never relied upon. Every denial returns the same generic result.
 */

export async function claimAdminMfaInvitation(input: { code: string }): Promise<ClaimResult> {
  let context;
  try {
    context = await requireAdminEnrollmentAction({ action: "admin.mfa.invite" });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  const result = await claimAdminInvitation(context, { code: input?.code }, defaultAdminMfaDeps());
  if (result.ok) redirect("/admin/mfa");
  return result;
}

export async function startAdminMfaEnrollment(): Promise<EnrollResult> {
  let context;
  try {
    context = await requireAdminEnrollmentAction({ action: "admin.mfa.enroll" });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  return startAdminTotpEnrollment(context, defaultAdminMfaDeps());
}

export async function verifyAdminMfaCode(input: { factorId: string; code: string }): Promise<VerifyResult> {
  let context;
  try {
    context = await requireAdminEnrollmentAction({ action: "admin.mfa.verify" });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  const result = await verifyAdminTotp(context, { factorId: input?.factorId, code: input?.code }, defaultAdminMfaDeps());
  if (result.ok) redirect("/admin");
  return result;
}

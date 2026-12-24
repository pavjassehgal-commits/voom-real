"use server";

import { revalidatePath } from "next/cache";
import { requireAdminAction } from "@/lib/admin/guards";
import { isUuid } from "@/lib/admin/audit";
import { changeBilling, defaultOperationDeps, recoverJob, type BillingResult, type RecoveryResult } from "@/lib/admin/operations";

/*
 * Operator changes to one account. Each action re-authorizes from scratch as an
 * OPERATOR with a second factor from the last hour before anything else, and
 * every refusal looks the same.
 */

const record = (input: unknown): Record<string, unknown> => (typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {});
const targetOf = (value: unknown) => (isUuid(value) ? { targetType: "business", targetId: value } : {});

export async function changeAccountBilling(raw: unknown): Promise<BillingResult> {
  const input = record(raw);
  let session;
  try {
    session = await requireAdminAction({ action: "admin.account.billing", operator: true, ...targetOf(input.businessId), metadata: { stage: "requested" } });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  const result = await changeBilling(session, input, defaultOperationDeps());
  if (result.ok) revalidatePath("/admin/users/[businessId]", "page");
  return result;
}

export async function recoverAccountJob(raw: unknown): Promise<RecoveryResult> {
  const input = record(raw);
  let session;
  try {
    session = await requireAdminAction({ action: "admin.account.recover", operator: true, ...targetOf(input.businessId), metadata: { stage: "requested" } });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  const result = await recoverJob(session, input, defaultOperationDeps());
  if (result.ok) revalidatePath("/admin/users/[businessId]", "page");
  return result;
}

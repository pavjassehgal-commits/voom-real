import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/voom/shell/AppShell";
import { getBusinessRecord } from "@/lib/voom/server-data";
import { getDiscoveryUsage } from "@/lib/voom/discovery-usage";

export default async function ShellLayout({ children }: { children: ReactNode }) {
  const business = await getBusinessRecord();
  if (!business || !business.onboarding_completed) {
    redirect("/app/onboarding");
  }

  // Booleans only: whether this owner already uses Campaigns/Contacts.
  const discovery = await getDiscoveryUsage();
  return <AppShell discovery={discovery}>{children}</AppShell>;
}

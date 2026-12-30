import { redirect } from "next/navigation";
import { createClient } from "@/utils/supabase/server";
import { getBusinessRecord, getProfileRecord } from "@/lib/voom/server-data";
import { OfflinePage } from "@/components/voom/shell/OfflinePage";
import { makesFilms } from "@/lib/creative/studio/customer-request";
import { Providers } from "./Providers";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims) {
    redirect("/login");
  }

  const claims = data.claims as { sub: string; email?: string };
  const [profile, business, films] = await Promise.all([getProfileRecord(), getBusinessRecord(), makesFilms(claims.sub)]);

  return (
    <Providers
      initialOwnerId={claims.sub}
      initialDisplayName={profile?.display_name ?? null}
      initialEmail={claims.email ?? null}
      initialBusiness={business}
      films={films}
    >
      <OfflinePage />
      {children}
    </Providers>
  );
}

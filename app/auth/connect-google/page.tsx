import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/utils/supabase/server";
import { AuthFrame } from "@/components/voom/auth/AuthFrame";
import { ConnectGoogle } from "@/components/voom/settings/ConnectGoogle";

export const dynamic = "force-dynamic";
export const metadata = { title: "Connect Google | Voom", robots: { index: false, follow: false }, referrer: "no-referrer" as const };
export default async function ConnectGooglePage() {
  const client = await createClient();
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) redirect("/login");
  return <AuthFrame title="Connect Google" subtitle="Verify Google for your existing VOOM account.">
    {process.env.VOOM_APPROVAL_STAGING === "true" && <p role="note" className="mt-4 rounded-xl border border-line p-3 text-[13px] text-text-2">
      Private test environment. Use only the separate sandbox account. Do not enter your Google password or your live VOOM password here.
    </p>}
    {process.env.VOOM_GOOGLE_CONNECT_ENABLED === "true" ? <ConnectGoogle /> :
      <p className="mt-4 text-[14px] text-text-2">Self-service Google connection is currently unavailable. Your existing sign-in methods are unchanged.</p>}
    <p className="mt-4 text-[13px] text-text-2"><Link href="/app/settings#account" className="underline">Return to account settings</Link></p>
  </AuthFrame>;
}

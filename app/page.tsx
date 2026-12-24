import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Icon } from "@/components/voom/icons";
import { VoomLogo } from "@/components/voom/shell/VoomLogo";
import { creditCostForMedia } from "@/lib/billing/credits";
import { getPlanConfig, PLAN_IDS, type PlanId } from "@/lib/billing/plans";

const DESCRIPTION = "Plan posts with MARA, review them before they go out, schedule them to your connected social accounts and send email campaigns. Free to start.";

export const metadata: Metadata = {
  title: "Voom: plan, review and schedule your marketing with MARA",
  description: DESCRIPTION,
  alternates: { canonical: "/" },
};

const STEPS = [
  { icon: "chat", title: "Tell MARA about your business", body: "What you sell, who it's for and how you like to sound. You can change it at any time." },
  { icon: "cal", title: "Get a plan you can edit", body: "MARA suggests posts and times for the days ahead. Rewrite anything, use your own photos and videos, or start from scratch." },
  { icon: "check", title: "Review, then schedule", body: "Look over each post, choose when it goes out, and see it on your calendar." },
] as const;

const PLAN_POINTS: Record<PlanId, string[]> = {
  free: ["Plan and draft posts with your own media", "Content calendar, approvals and email campaigns"],
  pro: ["MARA prepares drafts and suggests times", "You review posts before they are scheduled"],
  max: ["Everything in Pro", "Autopilot, if you turn it on, within the limits you set"],
};

/* Every answer restates a rule the product enforces. Nothing here is a promise about results. */
const QUESTIONS = [
  ["Will Voom post without asking me?", "Not unless you choose that. In the Manual and Assisted modes you approve each post. Autopilot is a separate choice on Max: it can approve complete Instagram posts that pass its safety checks, and holds the rest for you."],
  ["What does it cost?", "Free costs nothing and needs no card. Pro and Max aren't on sale yet, so no payment is taken today."],
  ["What are credits?", `They pay for pictures and videos made by AI: ${creditCostForMedia({ mediaType: "image" })} for a picture and ${creditCostForMedia({ mediaType: "video" })} for a short video. Planning, writing and scheduling use none.`],
  ["Can Voom spend money on ads?", "No. Paid advertising isn't connected, so Voom can't spend an ad budget."],
  ["Can I disconnect or delete my account?", "Yes. You can disconnect a social account in Voom whenever you like, and the Data Deletion page explains how to have your data removed."],
] as const;

/**
 * Public homepage.
 *
 * Hero photograph: the reference's own artwork, served as the ORIGINAL bytes
 * exported from the Figma file (public/redesign/landing-hero.jpg, 1536×1024,
 * the highest resolution that exists). `unoptimized` keeps Next from
 * re-encoding it, and it is framed in a card no wider than 980px (≥1.5 source
 * pixels per CSS pixel) instead of being stretched across the page. The empty
 * pastel top of the photo is cropped away by the card's aspect ratio.
 *
 * Motion is CSS-only (`.voom-home` in app/globals.css): the page is fully
 * visible without JavaScript, nothing changes layout, and every animation is
 * removed under prefers-reduced-motion.
 *
 * The copy names only the channels Voom publishes to today, and every button
 * leads to a real route. Plans come from lib/billing/plans.ts; there are no
 * prices here because Pro and Max can't be bought yet.
 */
export default function Home() {
  return (
    <div className="voom-public voom-home relative flex min-h-dvh flex-col overflow-x-clip">
      <div className="voom-home-wash pointer-events-none absolute inset-x-0 top-0 h-[880px]" aria-hidden="true" />

      <header className="voom-home-in voom-home-header sticky top-0 z-30 border-b border-[var(--line)]/70 bg-white/72 backdrop-blur-[14px]">
        <div className="mx-auto flex h-16 w-full max-w-[1200px] items-center justify-between gap-3 px-4 sm:px-6">
          <Link href="/" aria-label="Voom home" className="voom-home-focus rounded-[10px]">
            <VoomLogo size={32} />
          </Link>
          <nav className="flex shrink-0 items-center gap-2 sm:gap-3" aria-label="Account">
            <Link href="/login" className="voom-home-btn voom-home-focus inline-flex h-10 items-center whitespace-nowrap rounded-full border border-[var(--line)] bg-white/90 px-3.5 text-[14px] min-[360px]:px-4 font-medium text-text hover:border-[var(--line-2)] hover:bg-white">
              Log in
            </Link>
            <Link href="/signup" className="voom-home-btn voom-home-focus group inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-full bg-[#161a2e] px-3.5 text-[14px] min-[360px]:px-4 font-semibold text-white hover:bg-[#232843]">
              <span className="sm:hidden">Get started</span>
              <span className="hidden sm:inline">Get started for free</span>
              <Icon name="arrow" size={14} className="voom-home-arrow hidden min-[360px]:block" />
            </Link>
          </nav>
        </div>
      </header>

      <main className="relative z-10 flex flex-1 flex-col">
        <section className="mx-auto flex w-full max-w-[880px] flex-col items-center px-5 pb-10 pt-14 text-center sm:pt-20 md:pt-24" aria-labelledby="home-title">
          <h1 id="home-title" className="text-[clamp(2.5rem,7.2vw,4.6rem)] font-bold leading-[1.02] tracking-[-0.045em] text-text">
            <span className="voom-home-in voom-home-title inline-block">Your marketing,</span>{" "}
            <span className="voom-home-in voom-home-gradient voom-brand-text inline-block">all in one place.</span>
          </h1>
          <p className="voom-home-in voom-home-sub mt-5 max-w-[620px] text-[17px] leading-[1.5] text-text-2 sm:text-[20px]">
            Plan content with MARA, review posts for your connected social accounts and send email campaigns.
          </p>
          <div className="voom-home-in voom-home-cta mt-8">
            <Link
              href="/signup"
              className="voom-home-btn voom-home-focus voom-create-btn group inline-flex h-[52px] items-center gap-3 rounded-full px-7 text-[15.5px] font-semibold text-white shadow-[0_12px_28px_-14px_rgba(134,69,250,.85)] hover:shadow-[0_18px_34px_-14px_rgba(134,69,250,.95)]"
            >
              Get started for free <Icon name="arrow" size={16} className="voom-home-arrow" />
            </Link>
          </div>
        </section>

        <div className="mx-auto w-full max-w-[1012px] px-4 pb-14 sm:px-6 sm:pb-20">
          <figure className="voom-home-in voom-home-hero relative aspect-[16/10] overflow-hidden rounded-[22px] bg-[#eceaf8] shadow-[0_40px_80px_-48px_rgba(44,38,92,.55),0_0_0_1px_rgba(44,38,92,.06)] sm:aspect-[2.35/1] sm:rounded-[28px]">
            <Image
              src="/redesign/landing-hero.jpg"
              alt=""
              fill
              priority
              unoptimized
              sizes="(min-width: 1012px) 980px, 100vw"
              className="voom-home-hero-img object-cover object-[60%_100%] sm:object-bottom"
            />
          </figure>
        </div>

        <section className="mx-auto w-full max-w-[1012px] px-5 pb-16 sm:px-6 sm:pb-20" aria-labelledby="how-title">
          <h2 id="how-title" className="text-[28px] font-bold leading-tight tracking-[-0.035em] text-text sm:text-[36px]">How it works</h2>
          <ol className="mt-7 grid gap-8 md:grid-cols-3">
            {STEPS.map((step) => (
              <li key={step.title}>
                <Icon name={step.icon} size={22} className="text-[var(--brand-ink)]" />
                <h3 className="mt-3 text-[18px] font-semibold tracking-[-0.02em] text-text">{step.title}</h3>
                <p className="mt-1.5 text-[15.5px] leading-[1.55] text-text-2">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="mx-auto w-full max-w-[1012px] px-5 pb-16 sm:px-6 sm:pb-20" aria-labelledby="plans-title">
          <h2 id="plans-title" className="text-[28px] font-bold leading-tight tracking-[-0.035em] text-text sm:text-[36px]">Start free</h2>
          <p className="mt-3 max-w-[620px] text-[16px] leading-[1.55] text-text-2">Free needs no card. Pro and Max aren&rsquo;t on sale yet; this is what they will include.</p>
          <ul className="mt-7 grid gap-4 md:grid-cols-3">
            {PLAN_IDS.map((id) => {
              const plan = getPlanConfig(id);
              return (
                <li key={id} className="rounded-[22px] border border-[var(--line)] bg-white p-6">
                  <h3 className="text-[19px] font-bold tracking-[-0.02em] text-text">{plan.name}</h3>
                  <p className="mt-1 text-[14px] text-text-2">{id === "free" ? "Available now" : "Not on sale yet"}</p>
                  <ul className="mt-4 flex flex-col gap-2.5 text-[14.5px] leading-[1.5] text-text-2">
                    {[...PLAN_POINTS[id], plan.monthlyCredits ? `${plan.monthlyCredits} credits a month for AI pictures and videos` : "No monthly credits for AI pictures and videos"].map((point) => <li key={point}>{point}</li>)}
                  </ul>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="mx-auto w-full max-w-[1012px] px-5 pb-16 sm:px-6 sm:pb-24" aria-labelledby="questions-title">
          <h2 id="questions-title" className="text-[28px] font-bold leading-tight tracking-[-0.035em] text-text sm:text-[36px]">Questions</h2>
          <div className="mt-5 border-t border-[var(--line)]">
            {QUESTIONS.map(([question, answer]) => (
              <details key={question} className="group border-b border-[var(--line)]">
                <summary className="voom-home-focus flex min-h-[56px] cursor-pointer list-none items-center justify-between gap-4 rounded py-4 text-[16.5px] font-semibold text-text [&::-webkit-details-marker]:hidden">
                  {question}
                  <Icon name="chevD" size={18} className="flex-none text-text-3 group-open:rotate-180" />
                </summary>
                <p className="max-w-[720px] pb-5 text-[15.5px] leading-[1.6] text-text-2">{answer}</p>
              </details>
            ))}
          </div>
          <Link href="/signup" className="voom-home-btn voom-home-focus mt-9 inline-flex h-[52px] items-center gap-3 rounded-full bg-[#161a2e] px-7 text-[15.5px] font-semibold text-white hover:bg-[#232843]">
            Create your free account <Icon name="arrow" size={16} className="voom-home-arrow" />
          </Link>
        </section>
      </main>

      <footer className="relative z-10 border-t border-[var(--line)]">
        <div className="mx-auto flex w-full max-w-[1200px] flex-col items-center justify-between gap-3 px-5 py-6 text-[14px] text-text-2 sm:flex-row sm:px-6">
          <span>Voom - Automated Marketing Platform</span>
          <nav className="flex flex-wrap items-center justify-center gap-x-8 gap-y-1" aria-label="Legal">
            <Link href="/privacy" className="voom-home-focus rounded transition-colors hover:text-text">Privacy Policy</Link>
            <Link href="/terms" className="voom-home-focus rounded transition-colors hover:text-text">Terms of Service</Link>
            <Link href="/data-deletion" className="voom-home-focus rounded transition-colors hover:text-text">Data Deletion</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}

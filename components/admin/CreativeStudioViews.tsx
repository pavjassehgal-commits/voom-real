import { Fragment } from "react";
import Link from "next/link";
import type { LabRequest } from "@/lib/creative/lab/records";
import { AREA_NAMES, AREAS } from "@/lib/creative/studio/final";
import type { FilmView, StudioHome } from "@/lib/creative/studio/views";
import { AccessForm, BudgetForm, FilmForm, StudioSwitch, type ControlActions, FilmMaker, FilmProgress, PlanApproval, RecutFilmForm, ResumeFilming, StudioHands, type ApprovePlan, type CopyFilm, type HandIn, type ContinueFilm, type RecutFilm, type ResumeFilm, type StartFilm } from "./CreativeStudioForms";
import { ADMIN_STUDIO_SECTION } from "./sections";
import { DataTable, Pill, Section, UnavailableCard } from "./ui";
import { formatUtc } from "./AdminShell";

const STAGE: Record<string, string> = { direct: "Being directed", plan: "Waiting for approval", film: "Filming", review: "Final check", ready: "Ready to make", failed: "Failed", uncertain: "Stopped: outcome unknown" };
const STEP: Record<string, string> = { studio_pitch: "Pitch", studio_choice: "Choice", studio_film: "Writing the film", studio_edit: "New cut", watch_film: "Watching the finished film" };
const FILM: Record<string, string> = { none: "No filming", silent: "Filmed, nobody speaking", speaking: "Someone speaking" };
const plain = (value: string) => value.replaceAll("_", " ");
const money = (request: LabRequest) => (request.usd === null ? "cost not stated" : `$${request.usd.toFixed(4)}`);

function Header({ title, lede, tag }: { title: string; lede: string; tag: string }) {
  return (
    <header className="adm-header">
      <div className="adm-eyebrow"><span>{ADMIN_STUDIO_SECTION.number}</span><span aria-hidden="true">·</span><span>Operators only</span><Pill tone="violet">{tag}</Pill></div>
      <h1 className="adm-title">{title}</h1><p className="adm-lede">{lede}</p>
    </header>
  );
}

export function CreativeStudioHome({ home, start, control }: { home: StudioHome | null; start: StartFilm; control: ControlActions }) {
  return (
    <>
      <Header title={ADMIN_STUDIO_SECTION.label} lede={ADMIN_STUDIO_SECTION.description} tag="Operators" />
      {home ? (
        <>
          <Section title={home.control.stopped ? "Stopped" : "Running"} description={`${home.control.stopped ? "No film can start, continue or be handed over, and no paid request can be sent. Films on their way wait. Credits set aside come back if a film can't finish within a day." : "Films work for the customers listed below."} Since ${formatUtc(home.control.changedAt)}: ${home.control.reason}`}><StudioSwitch stopped={home.control.stopped} stop={control.stop} restart={control.restart} /></Section>
          <Section title="Customers with films" description={`Nobody else sees films. They can be on for ${home.control.mostCustomers} at a time. Switching someone off keeps their drafts.`}>
            <DataTable caption="Customers with films" empty="Nobody yet" columns={[{ label: "Business" }, { label: "Films" }, { label: "A week", numeric: true }, { label: "Why" }, { label: "Changed" }]}
              rows={home.control.customers.map((row) => [<Link key={row.businessId} className="adm-link" href={`/admin/users/${row.businessId}`} prefetch={false}>{row.name}</Link>, <Pill key="on" tone={row.active ? "green" : "amber"}>{row.active ? "On" : "Off"}</Pill>, row.filmsAWeek, row.reason, formatUtc(row.changedAt)])} />
            <AccessForm give={control.give} take={control.take} />
          </Section>
          {home.staff ? <Section title="New film" description="Samples were directed by hand. They show what the Studio can make, not how well the live director writes."><FilmForm briefs={home.briefs} blockers={home.blockers} start={start} /></Section> : <Section title="Ready to make films">{home.blockers.length ? <ul className="adm-list">{home.blockers.map((why) => <li key={why}><span className="adm-list-text">{why}</span></li>)}</ul> : <p className="adm-card">Everything is set.</p>}</Section>}
          <Section title="Budget for real AI"><div className="adm-card">{home.budget ? `$${home.budget.reservedUsd.toFixed(2)} of $${home.budget.capUsd.toFixed(2)} used or set aside. What a request doesn't use goes back by itself. It ends ${formatUtc(home.budget.expiresAt)}.` : "None approved. No paid request can be sent."}{home.control.held.count ? ` $${home.control.held.usd.toFixed(2)} stays counted for ${home.control.held.count} ${home.control.held.count === 1 ? "request" : "requests"} still running or without a stated cost, in this and earlier budgets.` : ""}{home.account === null ? "" : home.account === "unknown" ? " The balance of the OpenRouter account couldn't be read, so no film can start." : ` The OpenRouter account itself has $${home.account.toFixed(2)} left. Everything in Voom that uses it shares that.`}</div><BudgetForm isOpen={home.budget !== null} open={control.open} close={control.close} /></Section>
          {home.staff ? <Section title="Films"><DataTable caption="Films" empty="No films yet" columns={[{ label: "Film" }, { label: "Business" }, { label: "Style" }, { label: "Director" }, { label: "State" }, { label: "Started" }]}
            rows={home.films.map((film) => [<Link key={film.id} className="adm-link" href={`/admin/creative-studio/${film.id}`} prefetch={false}>{film.title}</Link>, film.business, film.register, film.mode === "paid" ? "Live" : "Sample", STAGE[film.stage], formatUtc(film.createdAt)])} /></Section> : null}
        </>
      ) : <Section title="Films"><UnavailableCard reason="error" what="Creative Studio" /></Section>}
    </>
  );
}

export function CreativeStudioFilm({ view, continueFilm, approve, resume, recut, copy, handIn }: { view: FilmView | null; continueFilm: ContinueFilm; approve: ApprovePlan; resume: ResumeFilm; recut: RecutFilm; copy: CopyFilm; handIn: HandIn }) {
  if (!view) return <><Header title="Film" lede="" tag="Operators" /><UnavailableCard reason="error" what="Film" /></>;
  const { production } = view, paid = view.mode === "paid", back = <Link className="adm-link" href="/admin/creative-studio" prefetch={false}>All films</Link>;
  return (
    <>
      <Header title={production?.title ?? "New film"} lede={production?.idea ?? `For ${view.business}. ${view.goal}.`} tag={paid ? "Live director" : "Sample"} />
      <Section title="The brief" aside={back}><div className="adm-card"><dl className="adm-kv"><dt>Business</dt><dd>{view.business}</dd><dt>Goal</dt><dd>{view.goal}</dd><dt>Asked for</dt><dd>{view.wish}</dd>{view.customerTruth ? <><dt>What is true of its customer</dt><dd>{view.customerTruth}</dd></> : null}</dl></div></Section>
      {view.stage === "failed" || view.stage === "uncertain" ? <Section title="Stopped"><p className="adm-alert">{STAGE[view.stage]}: {plain(view.error ?? "unknown problem")}. Nothing will be sent again.</p></Section> : null}
      {view.refused.length ? <Section title="Paused" description="Everything already filmed is kept."><ResumeFilming id={view.id} refused={view.refused} usd={view.resumeUsd} paid={paid} keyLeft={view.keyLeft} resume={resume} /></Section> : view.needs && production && view.files ? <Section title="Progress"><StudioHands key={`${view.needs}${view.version}`} id={view.id} needs={view.needs} version={view.version} production={production} files={view.files} copy={copy} handIn={handIn} /></Section> : view.stage === "direct" || view.stage === "film" || view.stage === "review" ? <Section title="Progress"><FilmProgress key={`${view.stage}${view.version}`} id={view.id} stage={view.stage} paid={paid} continueFilm={continueFilm} /></Section> : null}
      {view.recutWhy.length ? <Section title="Why it was cut again" description="The footage couldn't carry the approved cut. The film was made again from the same clips, the real photo and drawings. Nothing more was filmed."><ul className="adm-list">{view.recutWhy.map((why) => <li key={why}><span className="adm-list-text">{why}</span></li>)}</ul></Section> : null}
      {view.looks.length ? <Section title="MARA's final check" description={view.looks.length > 1 ? `The film was corrected ${view.looks.length === 2 ? "once" : `${view.looks.length - 1} times`} before it was ready.` : "The finished film, checked from start to end."}>{view.looks.map(({ version, report, lines }) => (
        <div className="adm-card" key={version}><strong>Version {version}: {!report.faults.length ? "nothing wrong" : report.faults.some((fault) => fault.must) ? "sent back" : "good, with small notes"}</strong>
          {report.by === "watched" ? <dl className="adm-kv">{AREAS.map((area) => <Fragment key={area}><dt>{AREA_NAMES[area]}</dt><dd>{report.areas[area]?.ok ? "Passed" : "Not right"}{report.areas[area]?.note ? `. ${report.areas[area]?.note}` : ""}</dd></Fragment>)}</dl> : <p className="adm-metric-source">Stopped by the automatic checks before anyone watched it. Nothing was charged for that.</p>}
          {lines.length ? <ul className="adm-list">{lines.map((line) => <li key={line}><span className="adm-list-text">{line}</span></li>)}</ul> : null}</div>
      ))}</Section> : null}
      {view.stage === "ready" && production && view.files ? <Section title="The film" description={`${view.seconds.toFixed(0)} seconds, ${production.scenes.length} scenes, ${production.register}. Made in this browser.`}><FilmMaker production={production} files={view.files} title={production.title} /></Section> : null}
      {view.recutUsd !== null ? <Section title="Edit these clips again"><RecutFilmForm id={view.id} usd={view.recutUsd} recut={recut} /></Section> : null}
      {view.problems.length ? <Section title="Still not right" description="The director had three tries. These problems are left."><ul className="adm-list">{view.problems.map((problem) => <li key={problem}><span className="adm-list-text">{problem}</span></li>)}</ul></Section> : null}
      {production ? (
        <Section title="The plan" description="Scene by scene, in order.">
          <DataTable caption="Scenes" empty="No scenes" columns={[{ label: "Why it is there" }, { label: "On screen" }, { label: "Seconds", numeric: true }]}
            rows={production.scenes.map((scene) => [scene.job, scene.layers.flatMap((item) => (item.kind === "text" ? [`“${item.text.replace(/[*]/g, "").replace(/\n/g, " ")}”`] : item.kind === "clip" ? [!item.seen ? (item.lines.length ? `Heard: “${item.lines.join(" ")}”` : "Voice carries on") : item.clip.startsWith("own_") ? "The owner's own clip" : item.lines.length ? `Filmed: “${item.lines.join(" ")}”` : "Filmed"] : item.kind === "picture" ? [item.asset === "product" ? "The real product photo" : item.asset === "logo" ? "The logo" : "The owner's photo"] : [])).join(", ") || "Drawing", scene.seconds.toFixed(1)])} />
          {production.shots.map((shot) => <div className="adm-card" key={shot.id}><strong>{shot.maker === "speaking" ? "Someone speaking" : shot.maker === "natural" ? "Real sound, nobody speaking" : "Filmed without sound"}, {shot.seconds} seconds</strong><p className="adm-lab-copy">{[shot.person, shot.place, shot.framing, shot.action].filter(Boolean).join(". ")}</p>{shot.lines.map((said) => <p className="adm-lab-copy" key={said}>“{said}”</p>)}</div>)}
        </Section>
      ) : null}
      {view.stage === "plan" && view.costs ? <Section title="Approve the plan">{view.binding.length ? <div className="adm-card adm-form-card"><p className="adm-alert">This plan can&apos;t be filmed. It would get the product or the facts wrong.</p><ul className="adm-list">{view.binding.map((why) => <li key={why}><span className="adm-list-text">{why}</span></li>)}</ul></div> : <PlanApproval id={view.id} reeditUsd={view.reeditUsd} finishUsd={view.finishUsd} costs={view.costs} paid={paid} keyLeft={view.keyLeft} approve={approve} />}</Section> : null}
      {view.routes.length ? (
        <Section title="What was pitched" description={view.choice?.why}>
          <div className="adm-lab-pair">{view.routes.map((route) => <div className="adm-card adm-lab-side" key={route.id}><h4>{route.name} {route.id === view.choice?.pick ? <Pill tone="green">Chosen</Pill> : null}</h4><p className="adm-metric-source">{route.register}. {FILM[route.film]}.</p><p className="adm-lab-copy">{route.idea}</p><p className="adm-metric-source">Opens: {route.opening}</p><p className="adm-metric-source">Ends: {route.ending}</p></div>)}</div>
        </Section>
      ) : null}
      <Section title="Cost"><div className="adm-card">{view.requests.length ? <><p>{view.reportedUsd === null ? "No cost was stated." : `$${view.reportedUsd.toFixed(4)} stated so far.`} ${view.reservedUsd.toFixed(2)} was set aside.</p>
        <details className="adm-details"><summary>{view.requests.length} requests</summary>{view.requests.map((request, index) => <div key={index}><strong>{STEP[request.step] ?? plain(request.step)}</strong><p className="adm-metric-source">{request.seconds.toFixed(1)} seconds, {money(request)}{request.ok ? "" : ", did not succeed"}</p><p className="adm-lab-prompt">{"prompt" in request.sent ? request.sent.prompt : request.sent.user}</p></div>)}</details></> : "Nothing was sent, so nothing was charged."}</div></Section>
    </>
  );
}

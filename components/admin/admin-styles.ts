/**
 * Admin console stylesheet.
 *
 * Scoped entirely under `.voom-admin`, so it cannot affect any customer page,
 * and rendered inline by the admin frame ONLY after authorization succeeds —
 * a denied request receives the ordinary 404 with no admin stylesheet link.
 *
 * Light-first by design: the console declares `color-scheme: light` and its
 * own surface colours, independent of the customer workspace theme. Fonts are
 * the root layout's `next/font` variables.
 */
export const ADMIN_CSS = `
.voom-admin {
  --adm-bg: #f8f7fa;
  --adm-rail: #fcfbfd;
  --adm-surface: #ffffff;
  --adm-surface-2: #f3f2f7;
  --adm-ink: #17151c;
  --adm-ink-2: #4a4754;
  --adm-ink-3: #67636f;
  --adm-line: #ebe9f1;
  --adm-line-strong: #dedbe6;
  --adm-violet: #6a4bdb;
  --adm-violet-ink: #4c33b0;
  --adm-violet-soft: #f1edfe;
  --adm-amber-ink: #7a4f00;
  --adm-amber-soft: #fff4dc;
  --adm-red-ink: #9f222b;
  --adm-red-soft: #fdecee;
  --adm-green-ink: #1c6644;
  --adm-green-soft: #e7f5ed;
  --adm-shadow: 0 1px 2px rgba(23, 21, 28, 0.04), 0 8px 24px -12px rgba(23, 21, 28, 0.08);
  --adm-display: var(--font-bricolage), ui-sans-serif, system-ui, sans-serif;
  --adm-sans: var(--font-public-sans), ui-sans-serif, system-ui, sans-serif;
  --adm-mono: var(--font-plex-mono), ui-monospace, SFMono-Regular, Menlo, monospace;
  color-scheme: light;
  position: relative;
  min-height: 100vh;
  width: 100%;
  background: var(--adm-bg);
  color: var(--adm-ink);
  font-family: var(--adm-sans);
  font-size: 15px;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
}
.voom-admin *, .voom-admin *::before, .voom-admin *::after { box-sizing: border-box; }
.voom-admin a { color: inherit; }
.voom-admin :focus-visible { outline: 2px solid var(--adm-violet); outline-offset: 2px; border-radius: 8px; }

.voom-admin .adm-sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
}
.voom-admin .adm-skip {
  position: absolute; left: 12px; top: -48px; z-index: 50;
  padding: 8px 14px; border-radius: 10px;
  background: var(--adm-ink); color: #fff; font-size: 13px; text-decoration: none;
  transition: top 0.15s ease;
}
.voom-admin .adm-skip:focus { top: 12px; }

/* ── Layout ─────────────────────────────────────────── */
.voom-admin .adm-layout { display: flex; min-height: 100vh; }
.voom-admin .adm-sidebar {
  width: 232px; flex-shrink: 0;
  position: sticky; top: 0; height: 100vh;
  display: flex; flex-direction: column;
  padding: 28px 14px 20px;
  background: var(--adm-rail);
  border-right: 1px solid var(--adm-line);
}
.voom-admin .adm-brand {
  display: flex; align-items: baseline; gap: 8px;
  padding: 0 10px 30px; text-decoration: none;
}
.voom-admin .adm-wordmark {
  font-family: var(--adm-display); font-size: 21px; font-weight: 600; letter-spacing: -0.03em; color: var(--adm-ink);
}
.voom-admin .adm-brand-tag {
  font-family: var(--adm-mono); font-size: 10.5px; font-weight: 600;
  letter-spacing: 0.14em; text-transform: uppercase; color: var(--adm-violet);
}
.voom-admin .adm-nav-label {
  padding: 0 10px 8px; font-size: 11px; font-weight: 600; letter-spacing: 0.08em;
  text-transform: uppercase; color: var(--adm-ink-3);
}
.voom-admin .adm-nav ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.voom-admin .adm-nav a {
  display: flex; align-items: center; gap: 11px;
  padding: 8px 10px; border-radius: 10px;
  color: var(--adm-ink-2); font-size: 14px; text-decoration: none;
  transition: background-color 0.15s ease, color 0.15s ease;
}
.voom-admin .adm-nav a:hover { background: var(--adm-surface-2); color: var(--adm-ink); }
.voom-admin .adm-nav a[aria-current="page"] { background: var(--adm-violet-soft); color: var(--adm-violet-ink); font-weight: 600; }
.voom-admin .adm-nav svg { width: 16px; height: 16px; flex-shrink: 0; }

.voom-admin .adm-sidebar-foot {
  margin-top: auto; padding: 14px 12px; border-radius: 14px;
  background: var(--adm-surface); box-shadow: var(--adm-shadow);
  display: flex; flex-direction: column; gap: 6px; font-size: 12.5px; color: var(--adm-ink-2);
}
.voom-admin .adm-sidebar-foot a { color: var(--adm-violet-ink); text-decoration: none; font-weight: 600; }
.voom-admin .adm-sidebar-foot a:hover { text-decoration: underline; }

.voom-admin .adm-main { flex: 1; min-width: 0; }
.voom-admin .adm-content { max-width: 1080px; margin: 0 auto; padding: 56px 48px 96px; }

/* ── Type ───────────────────────────────────────────── */
.voom-admin .adm-eyebrow {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  font-family: var(--adm-mono); font-size: 11.5px; font-weight: 600;
  letter-spacing: 0.12em; text-transform: uppercase; color: var(--adm-ink-3);
}
.voom-admin .adm-title {
  margin: 10px 0 10px; font-family: var(--adm-display);
  font-size: 34px; line-height: 1.12; font-weight: 600; letter-spacing: -0.028em;
}
.voom-admin .adm-lede { margin: 0; max-width: 62ch; font-size: 16px; color: var(--adm-ink-2); }
.voom-admin .adm-header { margin-bottom: 40px; }
.voom-admin .adm-section { margin-top: 44px; }
.voom-admin .adm-section-head { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; flex-wrap: wrap; margin-bottom: 16px; }
.voom-admin .adm-section-head h2 { margin: 0; font-family: var(--adm-display); font-size: 18px; font-weight: 600; letter-spacing: -0.015em; }
.voom-admin .adm-section-head p { margin: 4px 0 0; font-size: 13.5px; color: var(--adm-ink-3); max-width: 60ch; }

/* ── Pills ──────────────────────────────────────────── */
.voom-admin .adm-pill {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 3px 10px; border-radius: 999px;
  font-family: var(--adm-sans); font-size: 12px; font-weight: 600; letter-spacing: 0; text-transform: none;
  background: var(--adm-surface-2); color: var(--adm-ink-2); white-space: nowrap;
}
.voom-admin .adm-pill--violet { background: var(--adm-violet-soft); color: var(--adm-violet-ink); }
.voom-admin .adm-pill--amber { background: var(--adm-amber-soft); color: var(--adm-amber-ink); }
.voom-admin .adm-pill--red { background: var(--adm-red-soft); color: var(--adm-red-ink); }
.voom-admin .adm-pill--green { background: var(--adm-green-soft); color: var(--adm-green-ink); }
.voom-admin .adm-dot { width: 6px; height: 6px; border-radius: 999px; background: currentColor; opacity: 0.8; }

/* ── Cards & metrics ────────────────────────────────── */
.voom-admin .adm-card { background: var(--adm-surface); border-radius: 16px; box-shadow: var(--adm-shadow); padding: 20px 22px; min-width: 0; }
.voom-admin .adm-grid { display: grid; gap: 14px; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); }
.voom-admin .adm-grid--2 { grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); }
.voom-admin .adm-grid > *, .voom-admin .adm-stack > * { min-width: 0; }
.voom-admin .adm-metric-label { font-size: 13px; color: var(--adm-ink-2); font-weight: 600; }
.voom-admin .adm-metric-value {
  margin: 14px 0 6px; font-family: var(--adm-display); font-size: 30px; line-height: 1;
  font-weight: 500; letter-spacing: -0.02em; color: var(--adm-line-strong);
}
.voom-admin .adm-metric-note { font-size: 12.5px; color: var(--adm-ink-3); }
.voom-admin .adm-metric-value--live { color: var(--adm-ink); font-variant-numeric: tabular-nums; }
.voom-admin .adm-metric-value--live span { color: var(--adm-violet); margin-left: 2px; }
.voom-admin .adm-metric-source { margin: 10px 0 0; font-size: 12.5px; line-height: 1.5; color: var(--adm-ink-3); }
.voom-admin .adm-legend-meaning { max-width: 52ch; text-align: right; }
.voom-admin .adm-kv { display: grid; grid-template-columns: auto 1fr; gap: 10px 18px; margin: 0; font-size: 14px; }
.voom-admin .adm-kv dt { color: var(--adm-ink-3); }
.voom-admin .adm-kv dd { margin: 0; color: var(--adm-ink); font-weight: 600; min-width: 0; overflow-wrap: anywhere; }
.voom-admin .adm-mono { font-family: var(--adm-mono); font-size: 12.5px; }

/* ── Empty state ────────────────────────────────────── */
.voom-admin .adm-empty { display: flex; gap: 18px; align-items: flex-start; padding: 28px; }
.voom-admin .adm-empty-icon {
  flex-shrink: 0; width: 40px; height: 40px; border-radius: 12px;
  display: grid; place-items: center; background: var(--adm-violet-soft); color: var(--adm-violet);
}
.voom-admin .adm-empty-icon svg { width: 18px; height: 18px; }
.voom-admin .adm-empty h3 { margin: 2px 0 6px; font-size: 15.5px; font-weight: 600; }
.voom-admin .adm-empty p { margin: 0; font-size: 14px; color: var(--adm-ink-2); max-width: 60ch; }

/* ── Table ──────────────────────────────────────────── */
.voom-admin .adm-table-wrap { overflow-x: auto; margin: -4px -6px; padding: 4px 6px; }
.voom-admin .adm-table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
.voom-admin .adm-table th {
  text-align: left; padding: 10px 14px; white-space: nowrap;
  font-size: 11.5px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase;
  color: var(--adm-ink-3); border-bottom: 1px solid var(--adm-line);
}
.voom-admin .adm-table td { padding: 11px 14px; border-bottom: 1px solid var(--adm-line); color: var(--adm-ink); vertical-align: middle; }
.voom-admin .adm-table tbody tr:last-child td { border-bottom: 0; }
.voom-admin .adm-table td.adm-empty-cell { padding: 26px 14px; color: var(--adm-ink-3); text-align: center; }
.voom-admin .adm-table .adm-num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.voom-admin .adm-table .adm-row-muted td { color: var(--adm-ink-3); }
.voom-admin .adm-table .adm-row-muted .adm-pill { opacity: 0.6; }
.voom-admin .adm-table--data td:first-child { min-width: 150px; }
.voom-admin .adm-cell-sub { display: block; font-size: 12px; color: var(--adm-ink-3); }
.voom-admin .adm-nowrap { white-space: nowrap; }

/* ── Lists ──────────────────────────────────────────── */
.voom-admin .adm-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.voom-admin .adm-list li { display: flex; gap: 14px; align-items: baseline; justify-content: space-between; padding: 12px 0; border-top: 1px solid var(--adm-line); }
.voom-admin .adm-list li:first-child { border-top: 0; padding-top: 2px; }
.voom-admin .adm-list .adm-list-text { min-width: 0; }
.voom-admin .adm-list strong { display: block; font-size: 14px; font-weight: 600; }
.voom-admin .adm-list span.adm-list-desc { display: block; font-size: 13px; color: var(--adm-ink-3); }
.voom-admin .adm-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.voom-admin .adm-link { color: var(--adm-violet-ink); font-weight: 600; text-decoration: none; font-size: 13.5px; white-space: nowrap; }
.voom-admin .adm-link:hover { text-decoration: underline; }

/* ── Controls: window tabs, search, pagination ─────── */
.voom-admin .adm-tabs { display: inline-flex; gap: 4px; padding: 4px; border-radius: 12px; background: var(--adm-surface-2); flex-wrap: wrap; }
.voom-admin .adm-tabs a {
  padding: 6px 12px; border-radius: 9px; font-size: 13px; font-weight: 600; color: var(--adm-ink-2); text-decoration: none;
  transition: background-color 0.15s ease, color 0.15s ease;
}
.voom-admin .adm-tabs a:hover { color: var(--adm-ink); }
.voom-admin .adm-tabs a[aria-current="true"] { background: var(--adm-surface); color: var(--adm-ink); box-shadow: var(--adm-shadow); }
.voom-admin .adm-toolbar { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; margin-bottom: 14px; }
.voom-admin .adm-search { display: flex; gap: 8px; flex: 1 1 280px; max-width: 420px; }
.voom-admin .adm-search input {
  flex: 1; min-width: 0; padding: 9px 12px; border-radius: 10px; border: 1px solid var(--adm-line-strong);
  background: var(--adm-surface); color: var(--adm-ink); font-family: var(--adm-sans); font-size: 14px;
}
.voom-admin .adm-search input:focus { outline: none; border-color: var(--adm-violet); box-shadow: 0 0 0 3px var(--adm-violet-soft); }
.voom-admin .adm-search button, .voom-admin .adm-pagination a {
  padding: 9px 14px; border-radius: 10px; border: 0; background: var(--adm-ink); color: #fff;
  font-family: var(--adm-sans); font-size: 13.5px; font-weight: 600; cursor: pointer; text-decoration: none; white-space: nowrap;
}
.voom-admin .adm-pagination { display: flex; gap: 10px; align-items: center; justify-content: space-between; flex-wrap: wrap; margin-top: 14px; font-size: 13.5px; color: var(--adm-ink-2); }
.voom-admin .adm-pagination a { background: var(--adm-surface); color: var(--adm-ink); box-shadow: var(--adm-shadow); }
.voom-admin .adm-pagination a[aria-disabled="true"] { pointer-events: none; opacity: 0.45; }
.voom-admin .adm-banner { padding: 14px 18px; border-radius: 14px; background: var(--adm-amber-soft); color: var(--adm-amber-ink); font-size: 14px; margin-bottom: 8px; }
.voom-admin details.adm-details > summary { cursor: pointer; font-size: 13.5px; font-weight: 600; color: var(--adm-violet-ink); padding: 6px 0; }
.voom-admin .adm-subhead { margin: 22px 0 12px; font-size: 14px; font-weight: 600; color: var(--adm-ink-2); }
.voom-admin .adm-section .adm-subhead:first-of-type { margin-top: 4px; }
.voom-admin .adm-stack { display: flex; flex-direction: column; gap: 14px; }
.voom-admin .adm-queue-head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
.voom-admin .adm-queue-head h3 { margin: 0; font-size: 16px; font-weight: 600; }

/* ── MFA ────────────────────────────────────────────── */
.voom-admin .adm-auth { min-height: 100vh; display: grid; place-items: center; padding: 48px 16px; }
.voom-admin .adm-auth-card { width: 100%; max-width: 440px; }
.voom-admin .adm-auth-card .adm-card { padding: 30px 28px; }
.voom-admin .adm-auth .adm-brand { padding: 0 4px 22px; }
.voom-admin .adm-auth h1 { margin: 0 0 8px; font-family: var(--adm-display); font-size: 24px; font-weight: 600; letter-spacing: -0.02em; line-height: 1.2; }
.voom-admin .adm-auth p { margin: 0 0 14px; font-size: 14.5px; color: var(--adm-ink-2); }
.voom-admin .adm-qr { display: block; width: 184px; height: 184px; margin: 6px auto 16px; padding: 10px; border-radius: 14px; background: #fff; box-shadow: inset 0 0 0 1px var(--adm-line); }
.voom-admin .adm-secret {
  display: block; margin: 6px 0 18px; padding: 10px 12px; border-radius: 10px;
  background: var(--adm-surface-2); font-family: var(--adm-mono); font-size: 13px;
  letter-spacing: 0.06em; overflow-wrap: anywhere; user-select: all;
}
.voom-admin .adm-field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; }
.voom-admin .adm-field label { font-size: 13px; font-weight: 600; color: var(--adm-ink-2); }
.voom-admin .adm-input {
  width: 100%; padding: 11px 14px; border-radius: 12px;
  border: 1px solid var(--adm-line-strong); background: #fff; color: var(--adm-ink);
  font-family: var(--adm-mono); font-size: 20px; letter-spacing: 0.32em;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.voom-admin .adm-input--code { font-size: 14px; letter-spacing: 0.04em; }
.voom-admin .adm-input--text { font-family: var(--adm-sans); font-size: 16px; letter-spacing: 0; min-height: 44px; }
.voom-admin .adm-form-card { max-width: 560px; }
.voom-admin .adm-form-card .adm-metric-source, .voom-admin .adm-details .adm-metric-source { margin: 0 0 14px; }
.voom-admin .adm-details { max-width: 560px; margin-top: 12px; }
.voom-admin .adm-details summary { display: flex; align-items: center; min-height: 44px; cursor: pointer; font-size: 14px; font-weight: 600; }
.voom-admin .adm-input:focus { outline: none; border-color: var(--adm-violet); box-shadow: 0 0 0 3px var(--adm-violet-soft); }
.voom-admin .adm-button {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  width: 100%; padding: 11px 16px; border: 0; border-radius: 12px;
  background: var(--adm-ink); color: #fff; font-family: var(--adm-sans); font-size: 14.5px; font-weight: 600;
  cursor: pointer; transition: background-color 0.15s ease, opacity 0.15s ease;
}
.voom-admin .adm-button:hover { background: #2a2733; }
.voom-admin .adm-button[disabled] { opacity: 0.55; cursor: progress; }
.voom-admin .adm-alert { margin: 0 0 14px; padding: 10px 12px; border-radius: 10px; font-size: 13.5px; background: var(--adm-red-soft); color: var(--adm-red-ink); }
.voom-admin .adm-alert--ok { background: var(--adm-green-soft); color: var(--adm-green-ink); }
.voom-admin .adm-alert--note { background: var(--adm-amber-soft); color: var(--adm-amber-ink); }
.voom-admin .adm-auth-foot { margin-top: 18px; text-align: center; font-size: 13px; color: var(--adm-ink-3); }
.voom-admin .adm-auth-foot a { color: var(--adm-ink-2); }

/* ── Creative Lab ───────────────────────────────────── */
.voom-admin .adm-button--fit { width: auto; min-height: 44px; }
.voom-admin .adm-button--quiet { background: var(--adm-surface-2); color: var(--adm-ink); }
.voom-admin .adm-button--quiet:hover { background: var(--adm-line); }
.voom-admin .adm-lab-actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 14px; }
.voom-admin .adm-lab-pair { display: grid; gap: 14px; grid-template-columns: 1fr 1fr; align-items: start; }
.voom-admin .adm-lab-pair > * { min-width: 0; }
.voom-admin .adm-lab-side h4 { margin: 0 0 12px; font-size: 15px; font-weight: 600; }
.voom-admin .adm-lab-media { display: block; width: 100%; max-height: 560px; object-fit: contain; border-radius: 12px; background: var(--adm-surface-2); }
.voom-admin .adm-lab-nomedia { display: grid; place-items: center; min-height: 96px; padding: 16px; border-radius: 12px; background: var(--adm-surface-2); color: var(--adm-ink-2); font-size: 13.5px; text-align: center; }
.voom-admin .adm-lab-copy { margin: 14px 0 0; font-size: 14.5px; line-height: 1.55; white-space: pre-line; overflow-wrap: anywhere; }
.voom-admin .adm-lab-recipe { margin: 20px 0 10px; }
.voom-admin .adm-lab-prompt { margin: 6px 0 14px; padding: 12px 14px; border-radius: 10px; background: var(--adm-surface-2); font-size: 13px; line-height: 1.55; overflow-wrap: anywhere; }
.voom-admin .adm-lab-set { border: 0; margin: 0 0 14px; padding: 0; min-width: 0; }
.voom-admin .adm-lab-set legend { padding: 0; margin-bottom: 6px; font-size: 13px; font-weight: 600; color: var(--adm-ink-2); }
.voom-admin .adm-lab-choices { display: flex; flex-wrap: wrap; gap: 6px; }
.voom-admin .adm-lab-choice { position: relative; }
.voom-admin .adm-lab-choice input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.voom-admin .adm-lab-choice span { display: inline-flex; align-items: center; justify-content: center; min-width: 44px; min-height: 44px; padding: 0 13px; border-radius: 10px; background: var(--adm-surface-2); font-size: 13.5px; font-weight: 600; }
.voom-admin .adm-lab-choice input:checked + span { background: var(--adm-violet); color: #fff; }
.voom-admin .adm-lab-choice input:focus-visible + span { box-shadow: 0 0 0 3px var(--adm-violet-soft), inset 0 0 0 2px var(--adm-violet); }
@media (max-width: 767px) { .voom-admin .adm-lab-pair { grid-template-columns: 1fr; } }

/* ── Responsive ─────────────────────────────────────── */
@media (max-width: 1023px) {
  .voom-admin .adm-layout { flex-direction: column; }
  .voom-admin .adm-sidebar {
    width: 100%; height: auto; position: sticky; top: 0; z-index: 20;
    padding: 14px 16px 10px; border-right: 0; border-bottom: 1px solid var(--adm-line);
  }
  .voom-admin .adm-brand { padding: 0 2px 10px; }
  .voom-admin .adm-nav-label { display: none; }
  .voom-admin .adm-nav ul { flex-direction: row; overflow-x: auto; gap: 4px; margin: 0 -16px; padding: 0 16px 4px; scrollbar-width: none; }
  .voom-admin .adm-nav ul::-webkit-scrollbar { display: none; }
  .voom-admin .adm-nav a { white-space: nowrap; padding: 7px 11px; }
  .voom-admin .adm-sidebar-foot {
    position: absolute; top: 14px; right: 16px; margin: 0; padding: 0;
    background: none; box-shadow: none; flex-direction: row; align-items: center; gap: 10px;
  }
  .voom-admin .adm-sidebar-foot .adm-foot-detail { display: none; }
  .voom-admin .adm-content { padding: 32px 16px 72px; }
  .voom-admin .adm-title { font-size: 28px; }
  .voom-admin .adm-header { margin-bottom: 28px; }
  .voom-admin .adm-section { margin-top: 34px; }
}
@media (max-width: 479px) {
  .voom-admin .adm-grid, .voom-admin .adm-grid--2 { grid-template-columns: 1fr; }
  .voom-admin .adm-empty { flex-direction: column; gap: 12px; padding: 22px; }
  .voom-admin .adm-list li { flex-direction: column; gap: 4px; }
  .voom-admin .adm-legend-meaning { text-align: left; }
}
@media (prefers-reduced-motion: reduce) {
  .voom-admin *, .voom-admin *::before, .voom-admin *::after { transition: none !important; animation: none !important; }
}
`;

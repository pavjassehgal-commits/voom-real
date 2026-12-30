import type { AdminSectionKey } from "./sections";

/** Minimal 16px stroke icons. Decorative: always aria-hidden. */
const PATHS: Record<AdminSectionKey | "team" | "studio" | "empty" | "shield", string> = {
  overview: "M3 13h4V3H3v10Zm6 0h4V7H9v6Z",
  users: "M6 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM1.5 13.5c.4-2.3 2.2-3.8 4.5-3.8s4.1 1.5 4.5 3.8M11 3a2.2 2.2 0 0 1 0 4.4M12.2 9.9c1.3.4 2.1 1.5 2.3 3.1",
  mara: "M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4M8 10.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  publishing: "M2 8h8.5M7.5 4.5 11 8l-3.5 3.5M13.5 2.5v11",
  plans: "M2 4.5h12v8H2zM2 7h12M4.5 10h2.5",
  health: "M1.5 8.5h3l1.5-4 3 8 1.5-4h4",
  team: "M8 7a2.4 2.4 0 1 0 0-4.8A2.4 2.4 0 0 0 8 7ZM3.5 13.8c.4-2.6 2.1-4.2 4.5-4.2s4.1 1.6 4.5 4.2M6.6 12l1 1 1.9-2",
  studio: "M2 3h12v10H2zM6.5 5.8v4.4l3.6-2.2z",
  empty: "M3 4.5h10M3 8h10M3 11.5h6",
  shield: "M8 1.8 13 3.6v4.1c0 3.1-2.1 5.4-5 6.5-2.9-1.1-5-3.4-5-6.5V3.6L8 1.8ZM5.8 8.1l1.5 1.5 2.9-3",
};

export function AdminIcon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}

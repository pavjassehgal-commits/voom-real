import { AVOID_RULES } from "@/lib/brand/sections";
import type { StudioBrief } from "./briefs.ts";

/**
 * The owner's rules about what may be seen. The Brand page's ready-made rules are about tone, claims and how natural it looks: comparing
 * words can't judge those ("looking" and "face" are in almost every shot). The director and the final check read all of them.
 */
export const avoidOnScreen = (brief: StudioBrief) => (brief.brandKit?.mustAvoid ?? []).filter((rule) => !(AVOID_RULES as readonly string[]).includes(rule));

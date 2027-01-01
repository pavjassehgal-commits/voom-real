import "server-only";
import { getAiConfig, type AiConfig } from "@/lib/ai/config";
import { AiError } from "@/lib/ai";
import { createMediaProvider, getMediaConfig } from "@/lib/media";
import { getVideoConfig } from "@/lib/media/video-config";
import { createVideoProvider, type ReferenceImage } from "@/lib/media/video-provider";
import { studioEnv } from "../lab/access.ts";
import type { StudioBrief } from "./briefs.ts";
import { avoidOnScreen } from "./avoid.ts";
import { readReview, type ClipReview } from "./footage.ts";
import { heardIn, records, type Production, type Shot } from "./language.ts";
import { drawingsAsked, FILM_SLOW, FINAL_PROMPT, readReport, type FilmReport } from "./final.ts";
import type { SoundFacts } from "./listen.ts";
import { SLOW, slowPictures } from "./slow.ts";
import { MediaError } from "@/lib/media/types";
import { parseProviderDiagnostic } from "@/lib/media/diagnostic";

/** Lite won the side-by-side audition. Fast stays available for a shot that needs it. */
export const VIDEO_MODELS = { lite: "google/veo-3.1-lite", fast: "google/veo-3.1-fast" } as const;
export type VideoChoice = keyof typeof VIDEO_MODELS;
/** With sound a clip costs more, whether or not anyone talks. US dollars a second at 720p, as published by OpenRouter on 29 December 2026. */
const PER_SECOND = { lite: { speaking: 0.05, natural: 0.05, silent: 0.03 }, fast: { speaking: 0.1, natural: 0.1, silent: 0.08 } } as const;
export const RESERVE = { picture: 0.09, director: 0.3, look: 0.2, edit: 0.3, watch: 0.2 } as const;
/** The most one shot can cost, with a little room so a rounding difference never breaks the limit. */
export const filmReserve = (shot: Pick<Shot, "maker" | "seconds">, choice: VideoChoice) => Math.ceil(PER_SECOND[choice][shot.maker] * shot.seconds * 105) / 100;
/** OpenRouter refused a $0.40 clip with $0.45 left (29 December 2026): most likely it wants room beyond the price. */
export const KEY_MARGIN = 0.4;
/** What filming and checking this production would cost. Type, drawing, music and export cost nothing. */
export const filmingCost = (production: Pick<Production, "shots">, choice: VideoChoice) => production.shots.reduce((sum, shot) => sum + PER_SECOND[choice][shot.maker] * shot.seconds + 0.08 + 0.07, 0);

/** The director needs a stronger writer than captions do, so it has its own setting. */
export function directorConfig(env: NodeJS.ProcessEnv = studioEnv()): AiConfig {
  const model = env.STUDIO_DIRECTOR_MODEL?.trim(), apiKey = env.OPENROUTER_API_KEY?.trim();
  if (!model) return getAiConfig(env);
  if (!apiKey) throw new AiError("not_configured", "The Studio's director is not configured.");
  return { provider: "openrouter", apiKey, baseUrl: "https://openrouter.ai/api/v1", model, requestTimeoutMs: 270_000 };
}

/** The owner's own words, and only rules about what can be seen: "No buy now" could put those words in the picture. */
const looks = (brief: StudioBrief) => { const rules = avoidOnScreen(brief); return rules.length ? ` Never show: ${rules.join("; ")}.` : ""; };

const alikeText = (a: string, b: string) => {
  const [x, y] = [a, b].map((text) => new Set(text.toLowerCase().match(/[a-z]{4,}/g) ?? []));
  return x.size > 0 && y.size > 0 && [...x].filter((word) => y.has(word)).length / Math.min(x.size, y.size) >= 0.7;
};
/** The earlier shot this one must match, when the script describes the same person again. */
export function sameCast(shot: Shot, shots: readonly Shot[]): { shot: Shot; place: boolean } | null {
  const first = shot.person ? shots.slice(0, shots.findIndex((item) => item.id === shot.id)).find((item) => item.person && alikeText(item.person, shot.person)) : undefined;
  return first ? { shot: first, place: /^(?:the )?same\b/i.test(shot.place) || alikeText(first.place, shot.place) } : null;
}

/** The first frame. A product in it is copied from the owner's own photo, never imagined. */
export function openingPrompt(shot: Shot, brief: StudioBrief, cast: { place: boolean } | null = null): string {
  return [
    `A single frame from a real vertical video, not a photoshoot. ${shot.framing}. ${shot.place}.`,
    shot.maker === "speaking" ? `${shot.person}, an invented adult who resembles no public figure, with natural skin texture and relaxed posture, lips just parted as if about to speak.` : shot.person,
    `The moment just before this happens: ${shot.action}`,
    shot.showsProduct ? "It shows the exact product from the reference photo: the same shape, proportions, materials, colours and lettering, unobstructed and facing the camera. It is really there in the room: its true size beside the hands and things around it, its full weight on whatever it stands or lies on, a soft shadow where it touches, and the same light on it as on everything else." : "",
    cast ? `The ${shot.showsProduct ? "second" : "first"} reference photo is an earlier moment of this same film. This is the same person: identical face, age, hair, glasses and clothes.${cast.place ? " It is the same room, with the same furniture and light." : ""} Copy the person${cast.place ? " and room" : ""}, not the pose.` : "",
    `Ordinary available light, honest colour, believable hands.${looks(brief)} No subtitles, no graphics, no added text or logos.`,
  ].filter(Boolean).join("\n");
}

export function shotPrompt(shot: Shot, brief: StudioBrief): string {
  const spoken = shot.lines.map((said) => `"${said}"`).join(" Then, after a short pause: ");
  return [
    `One continuous, unedited vertical shot, ${shot.seconds} seconds. ${shot.framing}. ${shot.place}.`,
    shot.maker === "speaking" ? `${shot.person} talks to the camera the way they would to a friend. ${shot.delivery}. They say exactly this and nothing else: ${spoken}` : shot.person,
    `What happens: ${shot.action}`,
    shot.maker === "speaking" ? "Performance: natural blinks, breathing, small head movements. Lips match every word. The last word finishes well before the end of the shot." : "",
    shot.showsProduct ? "The product stays exactly as it is in the first frame for the whole shot: in the same place and the same way up, closed, completely still, the same side facing the camera. Nobody lifts, tilts, turns, opens or shakes it. It never changes shape, colour, parts or lettering." : "",
    shot.maker === "speaking" ? `Sound: their close, natural voice as a phone would record it in this place${shot.sound ? `, ${shot.sound}` : ""}. No music, no narrator.` : shot.maker === "natural" ? `Sound: only what is really there, close and clear, in step with the picture${shot.sound ? `: ${shot.sound}` : ""}. No music, no speech, no narrator, no added effects.` : "",
    `No subtitles, captions, logos or on-screen text.${looks(brief)}`,
  ].filter(Boolean).join("\n\n");
}

export interface StudioMakers {
  picture(input: { prompt: string; references: { bytes: Uint8Array; mimeType: string }[] }): Promise<{ bytes: Uint8Array; reportedCostUsd?: number | null }>;
  film(input: { prompt: string; shot: Shot; choice: VideoChoice; opening: ReferenceImage; /** Names this one order, so it can't be made twice. */ order?: string }): Promise<{ providerJobId: string; pollingUrl?: string }>;
  /** Watches and listens to one finished clip. It only reports; code decides what may be used. */
  look(input: { prompt: string; clip: Uint8Array; seconds: number; moments: string[]; /** Actions that make a sound the film counts on. */ acts?: string[]; product?: { bytes: Uint8Array; mimeType: string } }): Promise<{ review: ClipReview | null; reportedCostUsd: number | null }>;
  /** Watches and listens to the whole finished film. */
  watch(input: { prompt: string; film: Uint8Array; seconds: number; /** The things drawn in it, which it has to be able to name. */ drawn?: ReturnType<typeof drawingsAsked>; /** What it has to be able to hear. */ cues?: SoundFacts["cues"]; product?: { bytes: Uint8Array; mimeType: string } }): Promise<{ report: FilmReport | null; reportedCostUsd: number | null }>;
  poll(jobId: string, pollingUrl: string | null): ReturnType<ReturnType<typeof createVideoProvider>["pollVideoJob"]>;
}
export const LOOK_PROMPT = `You check footage for an advertising agency. You are the last person who can stop a client's product being shown wrong. Watch the clip from start to end, listen to it, and report only what is there. Never guess in the clip's favour.

The picture you are given, if any, is the client's real product. Compare every moment with it: shape, lid, cap, handle, number of parts, proportions, colour, lettering letter by letter, and how many there are.

You get the clip twice. Video 1 is its pictures slowed down ${SLOW} times, without sound: a fault that lasts a blink stays on screen there. Video 2 is the clip itself, with its sound.

Return JSON: { faces:[{from,to,box}], product:[{from,to,state,box,why}], glitches:[{from,to,what,box}], breaks:[{from,to,rule,box}], said:[{line,from,to,whole}], moments:[{number,seen,why}], acts:[{number,from,to,beats?}], noise:[{what,from,to}] }
- faces, product, glitches, breaks and acts use the time of VIDEO 1, in seconds from its start, as plain numbers. said and noise use the time of VIDEO 2, to one decimal or better.
- box is {left, top, right, bottom}: where its sides are, as percentages of the picture from the top left corner, 0 to 100, big enough to hold the thing for that whole stretch. Start a new entry whenever something moves noticeably.
- faces: whole heads, hair included.
- product: cover all of video 1 with no gaps. Look at every second separately. state "right" only when every detail you can see matches the real one; motion blur on a product that is otherwise right is still right, but lettering that turns into other marks is wrong, and so is a product that is plainly the wrong size for the hands and things around it, or that floats above or sinks into what it rests on. "wrong" with why. "unsure" when you can't tell. "absent" when it isn't in the picture. With no product picture, use "unsure" wherever a product can be seen.
- glitches: anything impossible, such as extra fingers, things that fade in, appear twice or pass through each other. Leave out what the script asked for, and leave out slow motion.
- breaks: only when clientNeverShows is given. Each stretch where something on that list can really be seen, with the rule in rule and a box around just that thing. Look for every item separately, in the background and in motion too. An empty list when nothing on it is there.
- said: each line of the script. whole is false if it is missing, cut off, garbled or different words. from and to are where it is really heard.
- moments: one entry for every item of mustShow, with its number. seen is true only if a viewer would really see it. why, when it isn't. This is raw footage: titles, drawings and music are added later, so their absence is never a reason.
- acts: for every item of soundActions, with its number, each stretch in which the thing that makes that sound is really seen happening, from its first moment to its last. If it strikes or lands again and again (steps, taps, knocks, chopping), also beats: the exact moment of every single landing, one by one, never an even rhythm you assume. Go by the picture, not by what you hear. An empty list when it never happens.
- noise: only what is heard in the recording and has no place there: talking or music that the script doesn't ask for, distortion, a sudden break. An empty list when the clip has no sound.
Return the JSON object only.`;
/**
 * What this clip has to show by itself: the purpose of each scene in which it is all there is to see. Where words, drawings,
 * photos or other clips share the scene, no single clip can show what the scene is for. The finished film is checked for that.
 */
export const mustShow = (shot: Shot, plan: Production) => plan.scenes.filter((scene) => {
  const seen = scene.layers.filter((item) => item.kind !== "shape" && (item.kind !== "clip" || item.seen)); return seen.length === 1 && seen[0].kind === "clip" && seen[0].clip === shot.id;
}).map((scene) => scene.job);
export const lookRequest = (shot: Shot, plan: Production, brief: StudioBrief) => JSON.stringify({ productPictureAttached: Boolean(brief.assets.product), product: brief.products[0] ?? "", script: { seconds: shot.seconds, action: shot.action, lines: shot.lines.flatMap((line) => line.match(/[^.!?]+[.!?]*/g)?.map((part) => part.trim()).filter(Boolean) ?? [line]) }, mustShow: mustShow(shot, plan).map((what, index) => ({ number: index + 1, what })), recordedSound: shot.maker === "silent" ? "none: this clip was filmed without sound" : shot.sound || "whatever belongs to what is seen", soundActions: soundActions(shot, plan).map((what, index) => ({ number: index + 1, what })) });
/** The sounds this film ties to something happening in this shot. */
export function soundActions(shot: Pick<Shot, "id">, plan: Production): string[] { return [...new Set(plan.scenes.flatMap((scene) => heardIn(scene).filter((cue) => cue.on === shot.id && (cue.by === "effect" || cue.by === "recorded")).map((cue) => cue.what)))]; }

/** The owner's own clip has no script, so the checker is asked what is there. */
export const ownClipRequest = (shows: string, seconds: number, never: readonly string[] = []) => JSON.stringify({ ...(never.length ? { clientNeverShows: never } : {}), productPictureAttached: false, product: "", script: { seconds, action: `The owner filmed this themselves and says it shows: ${shows}`, lines: [] }, saidHere: "There is no script. In said, list each sentence that is really spoken, word for word, or leave it empty.", mustShow: [] });

/** One request to the model that watches: the instructions, the real product, and the film slowed down and as it is. */
async function watching(input: { system: string; prompt: string; film: Uint8Array; times: number; product?: { bytes: Uint8Array; mimeType: string } }, env: NodeJS.ProcessEnv): Promise<{ answer: unknown; reportedCostUsd: number | null }> {
  const model = env.STUDIO_REVIEWER_MODEL?.trim(); if (!model || !env.OPENROUTER_API_KEY) throw new MediaError("not_configured");
  const slow = slowPictures(input.film, input.times); if (!slow) throw new MediaError("unsupported_input");
  const url = (bytes: Uint8Array, type: string) => `data:${type};base64,${Buffer.from(bytes).toString("base64")}`, say = (text: string) => ({ type: "text", text }), video = (bytes: Uint8Array) => ({ type: "video_url", video_url: { url: url(bytes, "video/mp4") } });
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST", headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}`, "Content-Type": "application/json" }, cache: "no-store", signal: AbortSignal.timeout(200_000),
    body: JSON.stringify({ model, max_tokens: 12_000, reasoning: { effort: "medium" }, response_format: { type: "json_object" }, usage: { include: true }, messages: [{ role: "system", content: input.system }, { role: "user", content: [say(input.prompt), ...(input.product ? [say("The real product:"), { type: "image_url", image_url: { url: url(input.product.bytes, input.product.mimeType) } }] : []), say(`Video 1, pictures only, ${input.times} times slower:`), video(slow), say("Video 2, as it is, with sound:"), video(input.film)] }] }),
  }).catch(() => { throw new MediaError("unavailable"); });
  if (!response.ok) throw new MediaError(response.status === 402 ? "insufficient_credits" : response.status === 429 ? "rate_limited" : response.status < 500 ? "rejected" : "unavailable", await parseProviderDiagnostic(response));
  const body = await response.json().catch(() => null) as { choices?: { message?: { content?: unknown } }[]; usage?: { cost?: unknown } } | null, text = body?.choices?.[0]?.message?.content, cost = body?.usage?.cost;
  let answer: unknown; try { answer = JSON.parse(String(text).replace(/^\s*```(?:json)?|```\s*$/g, "")); } catch { answer = null; }
  return { answer, reportedCostUsd: typeof cost === "number" && cost >= 0 ? cost : null };
}
async function look(input: Parameters<StudioMakers["look"]>[0], env: NodeJS.ProcessEnv = studioEnv()): ReturnType<StudioMakers["look"]> {
  const { answer, reportedCostUsd } = await watching({ system: LOOK_PROMPT, prompt: input.prompt, film: input.clip, times: SLOW, product: input.product }, env);
  return { review: readReview(answer, { seconds: input.seconds, moments: input.moments, times: SLOW, acts: input.acts }), reportedCostUsd };
}
async function watch(input: Parameters<StudioMakers["watch"]>[0], env: NodeJS.ProcessEnv = studioEnv()): ReturnType<StudioMakers["watch"]> {
  const { answer, reportedCostUsd } = await watching({ system: FINAL_PROMPT, prompt: input.prompt, film: input.film, times: FILM_SLOW, product: input.product }, env);
  return { report: readReport(answer, input.seconds, input.drawn, input.cues), reportedCostUsd };
}

// Asking costs nothing, so one slow answer doesn't have to turn a customer away.
async function patiently<T>(what: string, ask: () => Promise<T>): Promise<T> {
  for (let left = 2; ; left -= 1) try { return await ask(); } catch (reason) { console.error(`[studio] ${what} could not be read`, { reason: reason instanceof Error ? reason.name + " " + reason.message.slice(0, 80) : "unknown" }); if (!left) throw reason; await new Promise((done) => setTimeout(done, 1000)); }
}
/** What the provider key may still spend: null when it has no limit of its own. Reads the amount only. */
export const keyAllowance = (env: NodeJS.ProcessEnv = studioEnv()) => patiently("the key's allowance", () => askAllowance(env));
/** What is left in the provider's account itself. Every key shares it, and a key's own limit says nothing about it. Reads the amounts only. */
export const accountBalance = (env: NodeJS.ProcessEnv = studioEnv()) => patiently("the account's balance", () => askBalance(env));
async function askBalance(env: NodeJS.ProcessEnv): Promise<number> {
  const response = await fetch("https://openrouter.ai/api/v1/credits", { headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}` }, cache: "no-store", signal: AbortSignal.timeout(10_000) });
  const { total_credits: bought, total_usage: used } = (response.ok ? (await response.json() as { data?: { total_credits?: unknown; total_usage?: unknown } }).data : undefined) ?? {};
  if (typeof bought !== "number" || typeof used !== "number" || !Number.isFinite(bought - used)) throw new Error(`balance_unknown ${response.status}`);
  return bought - used;
}
async function askAllowance(env: NodeJS.ProcessEnv): Promise<number | null> {
  const response = await fetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}` }, cache: "no-store", signal: AbortSignal.timeout(10_000) });
  const left = response.ok ? (await response.json() as { data?: { limit_remaining?: unknown } }).data?.limit_remaining : undefined;
  if (left !== null && typeof left !== "number") throw new Error(`allowance_unknown ${response.status}`);
  return left;
}
export function paidMakers(): StudioMakers {
  const video = (shot?: Shot, choice: VideoChoice = "lite") => createVideoProvider({ ...getVideoConfig(studioEnv()), model: VIDEO_MODELS[choice], ...(shot ? { durationSeconds: shot.seconds, audio: records(shot) } : {}) });
  return {
    // The picture provider calls every refusal the same. One for money is told apart here, because it is free and may pass.
    picture: ({ prompt, references }) => createMediaProvider(getMediaConfig(studioEnv())).generateImage({ prompt, aspectRatio: "9:16", ...(references.length ? { references } : {}) }).catch((reason) => { throw reason instanceof MediaError && reason.diagnostic?.http_status === 402 ? new MediaError("insufficient_credits", reason.diagnostic) : reason; }),
    film: ({ prompt, shot, choice, opening, order }) => video(shot, choice).createVideoJob({ prompt, aspectRatio: "9:16", durationSeconds: shot.seconds, name: `Studio ${shot.id}`, referenceImage: opening, ...(order ? { orderKey: order } : {}) }),
    look: (input) => look(input), watch: (input) => watch(input),
    poll: (jobId, pollingUrl) => video().pollVideoJob(jobId, pollingUrl),
  };
}

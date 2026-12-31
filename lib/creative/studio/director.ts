/**
 * The Studio's creative director. It works the way an agency does:
 *
 *   1. Read the business, find what is true about its customer, and pitch
 *      four genuinely different films.
 *   2. A second pair of eyes picks one and says what would make it better.
 *   3. The chosen film is written shot by shot in the production language.
 *   4. Code checks craft, truth and variety, and sends back exactly what is
 *      wrong, at most twice. What is still wrong is reported, never hidden, and
 *      a plan that puts the product or the facts at risk can't be filmed.
 *   5. After filming, each clip is checked. If the footage can't carry the plan,
 *      the director re-edits with what exists. It can't order another shot.
 *
 * It replaces the earlier concept engine, which filed every idea under fixed
 * labels and lost the blind comparison. Nothing here offers it a list of ideas
 * or a template to fill. One business's facts go in; it can read nothing else.
 */
import { countProblems } from "./final.ts";
import { z } from "zod";
import { AiError, type AiProvider } from "@/lib/ai/types";
import type { PostBrief, StudioBrief, Wish } from "./briefs.ts";
import { businessMarkets, timingProblems } from "@/lib/voom/publication";
import { accountTimezone, isoToLocalDate } from "@/lib/voom/timezone";
import { avoidOnScreen } from "./avoid.ts";
import { continued, CutOff, cutOff, pack, stopsShort, unpack } from "./compact.ts";
import { cutProblems, describeFootage, factsFrom, isOwn, type ClipReview, type Reviews } from "./footage.ts";
import { craftProblems, CUTS, ENTERS, EXITS, IDLES, layerDefaults, AIRS, HELD, MOODS, productionSchema, REGISTERS, SHADES, SOUNDS, SOURCES, TYPEFACES, undrawable, type Production } from "./language.ts";
import { compositionProblems, largeEnough, outOfProportion, PASTED, pastedOn, place, productAspect } from "./layout.ts";
import { fitToActs, soundPlanProblems } from "./listen.ts";
import { fitTo } from "./sound.ts";
import { repeatProblem, type Signature } from "./variety.ts";

const line = (max: number) => z.string().trim().min(2).max(max);
/** Lengths are a request to the writer. An answer a little over is still used: refusing it would only pay twice. */
const loose = (max: number) => z.string().trim().min(2).max(max * 3);
const shapes = (text: typeof line) => {
  const route = z.object({ id: z.enum(["a", "b", "c", "d"]), name: text(60), register: z.enum(REGISTERS), idea: text(400), opening: text(300), ending: text(300), whyThem: text(300), film: z.enum(["none", "silent", "speaking"]) });
  return { pitch: z.object({ customerTruth: text(400), routes: z.array(route).length(4) }), choice: z.object({ pick: z.enum(["a", "b", "c", "d"]), why: text(500), better: z.array(text(300)).min(1).max(4) }) };
};
const asked = shapes(line), accepted = shapes(loose);
type Pitch = z.output<typeof accepted.pitch>;
export type Route = Pitch["routes"][number];
export type Choice = z.output<typeof accepted.choice>;

export interface Direction { customerTruth: string; routes: Route[]; choice: Choice; production: Production; problems: string[]; requests: number }
export class DirectionError extends Error { constructor(public readonly code: "pitch_unusable" | "film_unusable" | "plan_too_long", public readonly problems: string[] = []) { super(code); this.name = "DirectionError"; } }

export const PITCH_PROMPT = `You are the creative director of a small, very good advertising agency. One client, one short vertical film for social media, 7 to 25 seconds. Pitch four films.

FIRST, FIND SOMETHING TRUE
customerTruth: one thing the client's customer really thinks, does or dreads that this business has an honest answer to. Specific enough that a stranger could not have guessed it from the industry. Everything else grows from it.

THEN PITCH FOUR FILMS THAT COULD NOT BE CONFUSED
- An idea is a thing that happens, not a mood. If it can be described as "beautiful shots of the product", it is not an idea yet.
- The four must differ in what happens and in how they feel, not in wording. Cover at least three registers (${REGISTERS.join(", ")}) unless the client asked for one.
- opening: exactly what is seen and heard in the first second. It has to earn the second one. Never a logo, a greeting or a question like "Tired of…?".
- ending: the last thing seen. It should pay off the opening.
- whyThem: why this film would be wrong for a competitor.
- film: "speaking" when a person saying it is what makes it work; "silent" when it needs something new on camera and nobody talks (its real sound can still be recorded); "none" when type, drawing and the client's own photos and clips do it better. Not every film needs new footage, and it costs money.

WHAT YOU CAN MIX
- assets lists the client's real material: a product photo that can be cut out, turned, dropped, enlarged and lit in a scene of its own; other photos; their own clips. Add type, drawing, recorded sound, made effects, the air of a place, music, silence, and an invented presenter if one earns their place. The best films cut between kinds of material for a reason: a face for the claim, the real photo for the proof, a drawing for what a camera can't show.
- The product photo never goes on top of footage: it looks stuck on. An idea that needs the product in a real place has to film it there.
- New footage can only hold the product perfectly still, standing or lying. An idea that needs it shaken, opened, poured, lifted or turned must do that with the client's real photo, their own clip or a drawing. If there is no product photo, new footage can't show the product at all.

HOLD YOURSELF TO THIS
- Would someone send it to a friend? Would the owner be proud and slightly nervous?
- Humour comes from being exact about something real, never from wackiness or puns on the brand name.
- Minimalist means one thing done perfectly with the courage to stop. Maximalist means deliberate excess with a system behind it.
- recentWork has been seen already. Do not return to its idea, look or structure.

RULES
- State only facts in the payload. Never invent a price, offer, number, award, result, review or customer.
- A person on screen is a presenter. They never claim to be a customer or describe experiences with the product as their own history.
- brandKit.mustAvoid and brandKit.bannedWords are absolute. brandKit.ownerNotes, weeklyNote and wish are direct instructions.
Return JSON only.`;

export const CHOICE_PROMPT = `You run the agency. Your creative director has pitched four films for a client and you decide which one is made. You did not write them and you are hard to impress.

Judge each against: does something actually happen; would it stop a thumb in one second; is it true of this client and nobody else; does it fit what the client wants and asked for; can it be made well with filmed clips of at most eight seconds, type, drawings and the client's own photos and clips; does it keep the product still in anything newly filmed; would it work without the product photo laid over footage; can everything drawn be recognised at a glance; if it turns on a sound, can that sound really be recorded in a new shot or made as an effect. Penalise anything you have seen before.

pick: the best film. why: plainly, including what is wrong with the closest rival. better: one to four concrete changes that would make the picked film sharper, such as cutting a beat, a stronger first second, or a plainer line. Return JSON only.`;

const inAll = (key: string) => Object.values(layerDefaults).every((values) => JSON.stringify(values[key]) === JSON.stringify(layerDefaults.text[key])), listed = (values: Record<string, unknown>, keep: (key: string) => boolean) => Object.entries(values).filter(([key]) => keep(key)).map(([key, value]) => `${key} ${Array.isArray(value) ? `[${value}]` : value}`).join(", ");
/** Taken from the language itself, so what the director leaves out always means what it was told. */
const usualValues = [`any layer ${listed(layerDefaults.text, inAll)}`, ...Object.entries(layerDefaults).map(([kind, values]) => `${kind} ${listed(values, (key) => !inAll(key))}`), "scene cut cut"].join("; ");

export const FILM_PROMPT = `You are directing and editing the chosen film. Write it completely, as JSON in the production language below. A machine draws exactly what you write, so every position, size, colour, time and sound is yours.

CRAFT
- One idea per scene. If you can't say what a scene is for in "job", cut it.
- Let scale tell the story: something huge, something tiny, and empty space on purpose. Default-sized centred text on every scene is a slideshow, not a film.
- Vary the length of scenes. A held silence and a burst of half-second cuts are both rhythm; even spacing is not.
- Keep track of the world. An object stays the way up, open or closed, and where it was left until someone is seen changing it, whether it is filmed, photographed or drawn. If steps are numbered, number every one.
- Show the whole product clearly for at least a second. Never put a shape the colour of the background in front of it: that looks like a product with a piece missing.
- End a shot before the person turns away or stops. On the last card leave clear space between the name, the details and the button; anything smaller than 4 can't be read on a phone.
- One thing leads in every scene: the main line, the product or the picture, clearly larger than anything beside it. Use two or three sizes of type through the whole film, far enough apart to look meant. Line things up on one edge or one axis, keep what belongs together close, and leave one area empty on purpose.
- Break lines where a person would breathe, and make the lines of a title about as long as each other.
- Movement needs a reason. Pick an entrance because of what the word means: "slam" for a verdict, "type" for a thought arriving, "cut" for confidence. Do not use many kinds in one film.
- Words on screen: few, spoken-sounding, never the caption read aloud. No exclamation marks.
- Decide what the film sounds like as deliberately as what it looks like. See SOUND.
- Frame on purpose. A clip fills its w by h around "focus", and "zoom" brings it closer, so a wide, low panel shows only a band of an upright clip. Keep a person's whole head in the frame, or leave the person out: footage.people says where each head is. What the scene is about stays clearly in view. If something has to be left out of the picture and a tighter crop would spoil it, use another moment, another clip, or let a solid panel of your design cover it.
- When two scenes in a row use the same footage, keep its shade the same: a sudden darkening looks like a fault.
- Choose a palette from the brand's own colours when it has them. Otherwise choose one this business would recognise as its own. Not beige by default, not purple gradients.
- The last scene says who it is, simply, and gives one thing to do if there is something to do.

THE PRODUCT'S PHOTO
- Never lay it over footage or over another photo. Its light, angle and size never match, so it looks stuck on. Such a plan is not filmed. Give the photo a scene of its own, or a solid panel of its own.
- When the idea needs the product in a real place, film it there from the start: showsProduct, standing or lying still, with its size against the things around it written into "framing".
- Give it one moment where it is whole and large, at least the size in assets.product.showLarge. A small product is a choice for another moment, not for all of them. Beside drawn things keep it in proportion: work out both sizes from the real ones, and give them in productCm and each drawing's cm. If its size changes, let the viewer see it change.
- A line that points at part of it has pointsTo, the spot on the product where the line must end. Point only while it stands still.
- sits:"surface" when it stands or lies on something: it gets a true contact shadow at the point it touches, even turned on its side or dropped in. "floats" when it hangs in space on purpose. Never draw its shadow yourself.

DRAWINGS
- A viewer has half a second and hasn't read the script. Draw the most typical view of the thing, the one a road sign would use, and make the two or three features that give it away large and clear. Build it from several layers: the body, then its details in another colour.
- An object needs at least 16 across, and more when the scene is about it. If its outline could be something else, put its name beside it, make it larger, or tell it with type or footage.
- A drawing belongs where it means something. Don't leave one on a card as decoration.
- "shows" says what it is in two or three plain words ("a wool sock"). Layers that make up one thing share the same words. A plain line, arrow, tick or underline is "mark".

SOUND
Nothing is heard unless you put it there, and no kind of sound is expected of you. Music, talking, effects, a place's own sound, one single noise or real silence can each be right. Most films need only one or two of them.
- recorded: the sound that comes with footage. A "speaking" shot has the voice and the room, a "natural" shot the real sound of what happens in it, a "silent" shot NOTHING, whatever its picture shows. footage.sound says where a clip can be heard once it is known; "none" means it never will be. volume plays it louder or softer, 0 leaves it out.
- effect: made here and placed by you in "sounds", to the hundredth of a second: ${SOUNDS.join(", ")}. With every and until it repeats: {at:0, what:"tap", every:0.16, until:2.2} is a foot that won't keep still. ${HELD.join(", ")} are held until "until". A riser swells for 1.2 seconds up to its "at" and ends there. Give each visible blow its sound at the moment it lands ("slam" lands at the layer's start, the other entrances about 0.1 later).
- ambience: "air" on a scene, one of ${AIRS.join(", ")}. It runs on without a break through scenes in a row that have the same one, and keeps a quiet scene from feeling switched off.
- music: made here from mood, bpm and key, under the whole film. mood "none" is allowed.
- quiet: a silence you mean. It works because of what stopped, so let something be heard first.
- "hear" is where you say what the story needs a viewer to hear: only what it would lose its point without, and every silence that is meant. Name it plainly ("fast shoe tapping on tile"), say where it comes from (by), when (at, until) and, in on, what makes it: the shot's id, a drawing's shows or the words on screen. An effect tied to a shot is moved to the moment the action is really seen. The plan, the footage and the finished file are each measured against this, so never list a sound that nothing in the scene makes.
- Never let a sound stop dead at a cut unless that stop is the point; then the next scene says quiet.
- Keep one thing in front. Under a voice or a sound that matters, everything else is quieter.

FILMED SHOTS (field "shots")
- Leave the words somewhere to go: when a title shares the shot, ask in "framing" for plain wall, floor or sky on one side, or above the person. Words across someone's body look like a mistake.
- Only when the route needs them. At most three, each 4, 6 or 8 seconds. Every second you pay for should be used.
- "speaking": one invented adult, in a real, slightly imperfect place, saying one or two short lines the way people talk. At most 2.3 words a second including pauses. No slogans in their mouth. Describe the person, place and how they say it exactly.
- "natural": nobody talks and the real sound is recorded. Describe exactly what is heard in "sound". It costs as much as a speaking shot, so use it when the true sound of a thing or a place matters. "silent": nothing is recorded and it costs less; leave "sound" empty.
- THE PRODUCT MUST STAY EXACTLY RIGHT. This rule can't be traded away: a plan that breaks it is not filmed. In a shot it stands, lies or is held still, closed, label to the camera, from start to end. Nobody shakes, tips, lifts, turns, opens, pours or drops it. Do those things with the client's real photo (kind "picture", cutout, with keys) or a drawing: cut away to it on the word. Set showsProduct whenever it is in frame.
- The client's own clips (assets.footage) are free and real. Use only their pictureUsableAt times.
- Never ask for lettering, logos, subtitles or music inside a shot. They are added here.
- Use the same shot in more than one scene, with a different zoom or focus, to cut like an editor.
- You do not know exactly when they will speak. Give each piece room; the edit is fitted to the real voice afterwards.

THE LANGUAGE
{ title, idea, register, shape:"9:16"|"4:5"|"1:1", palette:{paper,ink,lead,second,accent as #rrggbb}, type:{display,body from ${TYPEFACES.join("|")}, tight:-0.08..0.3}, finish:"clean"|"film"|"print", productCm? (longest side of the real product, your best estimate, never shown),
  music:{mood:${MOODS.join("|")}, bpm:60-170, key:0-11, seed:1-9999, loud:0-1}, subtitles:{look:"none"|"words"|"lines", y:10-85, colour, behind},
  shots:[{id, maker:"speaking"|"natural"|"silent", seconds, person, place, framing, lines:[], delivery, action, sound, showsProduct}],
  scenes:[{job, seconds, ground:{colour, to?, angle?}, camera?:{from:[x,y,zoom], to:[x,y,zoom], ease:"even"|"smooth"|"snap"}, cut:${CUTS.join("|")}, layers:[…back to front], sounds:[{at, what, loud, every?, until?}], air?:{what, loud}, hear:[{what, by:${SOURCES.join("|")}, at, until?, on?}]}] }
Colours are the palette names. x and y are percentages of the frame, 0,0 top left, 50,50 the middle. Sizes are percentages of the frame's WIDTH. A 9:16 frame is 178 wide-percents tall. Times are seconds from the scene's start.
Every layer: kind, x, y, start, end?, enter:${ENTERS.join("|")}, exit:${EXITS.join("|")}, idle:${IDLES.join("|")}, rotate, opacity, keys?:[{t,x?,y?,scale?,rotate?,opacity?}] for an exact path.
- text: text (\\n for lines, *stars* for the accent colour), size, weight 200-900, face:"display"|"body"|"mono", colour, align, width (widest it may run), fit?:[width, height as % of the frame's HEIGHT] to stretch it to a box, leading, by:"all"|"line"|"word"|"letter", stagger
- shape: shape:"box"|"circle"|"ring"|"rays"|"dots"|"stripes"|"checks", w, h, round, line, colour, spin
- drawing: shows, cm? (longest side of the real thing, when the product is in the scene; 0 if its size is wrong on purpose), pointsTo?:[across, down] (for a pointer: the spot on the upright product where it ends, 0,0 its top left and 100,100 its bottom right), d (SVG path in a 100 by 100 box; fill the box), w, fill?, stroke?, line, drawFor. Draw objects simply and boldly; combine several.
- picture: asset:"product"|"logo"|a photo id from assets, w, h?, cutout (lift the product off its background), sits:"floats"|"surface", focus:[x,y], zoom, round, shade:${SHADES.join("|")}, shadow, sweep. These are the client's real files. Use only what assets says exists.
- clip: clip (a shot id, or one of the client's own clips), from (where in the shot this piece starts), w, h?, focus, zoom, round, shade, lines (what is said during this piece, copied from the shot), volume, seen (false plays only its sound while something else is on screen)
Phone apps cover the top 8%, everything below 81% and the right edge from 46% down: keep readable words out of those in 9:16. You can't know where a face will be, so leave words room; they are moved clear of faces and the product after filming. Words over a clip need shade or a shape behind them.

WRITING IT DOWN
The film can be as rich as the idea needs. The notation has a fixed amount of room, and an answer that runs past it is cut off, so spend it on the film and not on repeating yourself.
- One line of JSON. No indentation and no line breaks between fields.
- Leave out every field that has its usual value: ${usualValues}.
- Write a thing once. When the same layers appear in more than one scene, put them in "sets" at the top, before scenes: sets:{chair:[layers]}. Where they belong in a scene's layers write {use:"chair"}, with only what differs there: start, end, enter, exit, idle, opacity, or move:[across, down] to shift all of them.
- Whole numbers in drawing paths.
- When yourLastVersion is given, correct it instead of writing it again. A scene that stays exactly as it was is {same:3}, by its number there. {same:3, seconds:2} changes one field, and layers replaces all its layers. Whatever you leave out at the top (palette, music, shots and so on) stays, and so do its sets. Always list every scene, in order.
Return the JSON object only.`;

export const EDIT_PROMPT = `You directed this film. It has been shot, and some of the footage can't be used. There is no money for another take, and you don't need one: make the best film you can out of what exists. Return the film as JSON in the production language below. A scene you don't change is {same:n}: its number in yourLastVersion, or in approvedFilm when there is no yourLastVersion.

WHAT HAPPENED
- whatIsWrong says why the current cut can't go out. footage says, for each clip, when its picture is usable, what is wrong the rest of the time, what is said and when, where there is anything to hear, and what was never filmed.
- When theFilmWasWatched is true, the film was finished and then watched from start to end, and whatIsWrong is what the viewer noticed. approvedFilm is that version. Put every fault right and keep what already works. Fix the cause, not only the moment named: a change in one scene can break the next.
- A wrong product is never shown. Not briefly, not blurred, not under words. If the wrong thing is only in one area (onlyInThisArea, percentages of the picture), a tighter crop that leaves it out is allowed, up to zoom 2.2. The new crop has to be a good picture by itself: whole heads, and the subject clearly in view. When it isn't, use another moment or another clip, or cover the spot.

HOW A GOOD EDITOR GETS OUT OF THIS
- Sound survives. A line that was said well can play (seen:false) while the client's real photo, their own clip, a drawing or type carries the picture. A cut on the word usually looks better than the shot you lost.
- The real product photo is always accurate. It can be cut out, moved, turned, scaled and lit, in a scene or on a solid panel of its own. Never lay it over footage.
- When a fault is about size, place or legibility, change the scene, not one number: making something smaller to get it out of the way usually makes the film worse.
- Anything that was never filmed can be drawn, or built from the photo and a drawing together.
- A sound that isn't in the footage can be made with effects or ambience, placed on the action. If none of them would be believed, tell that moment without the sound and take it out of "hear". Never leave a promise in "hear" that nothing keeps.
- Use the seconds that did come out well, and let a person's face hold when it is good.
- Keep the idea and the ending. Change how it's told. This is a chance to make it sharper, not a repair: if the new way of telling it suggests a stronger look or structure, take it. Don't fill holes with plain title cards.
- Start and stop sound outside the times something is said. Never cut into a word.

You can't add or change shots, and shots you no longer use can be left out of the scenes.

${FILM_PROMPT.slice(FILM_PROMPT.indexOf("CRAFT\n"), FILM_PROMPT.indexOf("FILMED SHOTS (field"))}${FILM_PROMPT.slice(FILM_PROMPT.indexOf("THE LANGUAGE\n"))}`;

const plain = (value: string) => value.toLowerCase().normalize("NFKC").replace(/[\u2018\u2019]/g, "'").replace(/[^\p{L}\p{N}'%]+/gu, " ").trim();

/** How large the real product is inside its photo, in the units a film is written in. */
function productFacts({ assets: { productShape: shape, cutsOut } }: StudioBrief) {
  const tallness = productAspect(shape!), [w, h] = largeEnough("9:16", shape!), n = (value: number) => Number(value.toFixed(2));
  return { ...(cutsOut === false ? {} : { cutout: `w and h are the product itself, without the photo around it. It is ${n(tallness)} times as tall as it is wide: give w and leave h out.` }), wholePhoto: `The photo is ${n(shape!.aspect)} times as tall as it is wide, and the product fills only ${Math.round(shape!.inside[2])}% of its width and ${Math.round(shape!.inside[3])}% of its height.`, showLarge: `${Math.ceil(w)} wide and ${Math.ceil(h)} tall, or more, in 9:16` };
}
const PLACE = { reel: "an Instagram Reel", story: "an Instagram Story", tiktok_video: "a TikTok video", youtube_short: "a YouTube Short" } as const;
/** The post this film is for. What it's about is settled; how it's told isn't. */
function plannedPost({ kind, campaign, goesOut, publishAt: _at, timeZone: _zone, ...post }: PostBrief) {
  const said = Object.fromEntries(Object.entries({ ...post, caption: post.caption.slice(0, 1500), script: post.script.slice(0, 1500) }).filter(([, text]) => text));
  return {
    assignment: `The client has already planned this film as ${PLACE[kind]}, 9:16. Every route is a different film for THIS post: its subject, its promise and its audience stay. The idea, style, scenes, words, humour, sound and pace are yours, and the script is a starting point you may beat.${goesOut ? " People see it at goesOut, so nothing in it may belong to another day, hour or holiday." : ""} The caption is published beside the film, so the film doesn't read it out. The planned words are not proof: a price, number or claim still has to be in the client's own facts${campaign?.offer ? " or in the campaign's offer" : ""}.`,
    ...said, ...(goesOut ? { goesOut } : {}), ...(campaign ? { campaign: Object.fromEntries(Object.entries(campaign).filter(([, text]) => text)) } : {}),
  };
}
export function clientPayload(brief: StudioBrief, wish: Wish, recent: readonly Signature[]) {
  return {
    business: { ...brief.business, description: brief.business.description.slice(0, 800) }, products: brief.products.slice(0, 20), ...(brief.brandKit ? { brandKit: brief.brandKit } : {}), weeklyNote: brief.weeklyNote.slice(0, 800), ...(brief.post ? { plannedPost: plannedPost(brief.post) } : {}),
    assets: { product: brief.assets.product && brief.assets.productShape ? productFacts(brief) : Boolean(brief.assets.product), ...(brief.assets.cutsOut === false ? { productCutout: "Not possible: the background in this photo isn't plain. Use the photo whole or cropped, never with cutout." } : {}), logo: Boolean(brief.assets.logo), photos: Object.entries(brief.assets.photos ?? {}).map(([id, photo]) => ({ id, shows: photo.shows })), footage: Object.entries(brief.assets.footage ?? {}).map(([id, clip]) => ({ ...describeFootage({ [id]: clip.review })[0], shows: clip.shows })) },
    wish: { register: wish.register, people: wish.people, ...(wish.newClips === undefined ? {} : { newFootage: wish.newClips ? `At most ${wish.newClips} new filmed shot${wish.newClips > 1 ? "s" : ""}. Fewer is fine.` : "None. Use only the client's own clips and photos, type, drawing and sound: every route is film:none and shots stays empty." }), ...(wish.note ? { note: wish.note.slice(0, 400) } : {}) },
    recentWork: [...recent.slice(0, 6).map(({ title, ...looks }) => ({ title, ...looks })), ...brief.recentIdeas.slice(0, 12)],
  };
}

/** Nothing the film adds may belong to another day. The post itself is already the owner's. */
function dateProblems(production: Production, { post, business, brandKit, weeklyNote }: StudioBrief): string[] {
  if (!post?.publishAt) return [];
  const timeZone = accountTimezone(post.timeZone), words = [business.description, business.name, business.industry, ...business.audience, business.goal];
  const said = [production.title, ...production.scenes.flatMap((scene) => scene.layers.flatMap((item) => (item.kind === "text" ? [item.text.replace(/[*\n]/g, " ")] : []))), ...production.shots.flatMap((shot) => shot.lines)];
  return timingProblems(said, {
    date: isoToLocalDate(post.publishAt, timeZone), publishAt: post.publishAt, timeZone, markets: businessMarkets(...words),
    ownerWords: [...words, weeklyNote, JSON.stringify(brandKit ?? ""), post.title, post.concept, post.caption, post.script, post.campaign?.name, post.campaign?.offer, post.campaign?.notes].filter(Boolean).join(". "),
  }).filter((item) => item.untrue).map((item) => item.problem);
}

/** What the film says must come from the owner, and a presenter must not pose as a customer. */
export function truthProblems(production: Production, brief: StudioBrief): string[] {
  const out: string[] = [], said = [...production.scenes.flatMap((scene) => scene.layers.flatMap((item) => (item.kind === "text" ? [item.text.replace(/[*\n]/g, " ")] : []))), ...production.shots.flatMap((shot) => shot.lines)];
  const known = ` ${plain(JSON.stringify([brief.business, brief.products, brief.brandKit, brief.weeklyNote, brief.post?.campaign ? [brief.post.campaign.offer, brief.post.campaign.notes] : []]))} `, everything = said.join(" . "), shown = production.shots.flatMap((shot) => [shot.person, shot.place, shot.framing, shot.action]).join(" . ").replace(/\b(?:no|not|without|never)\s+[^.,;]*/gi, " ").replace(/\binvented\b/gi, " "); // Every presenter is written down as "an invented adult": that is our own rule, not a claim.
  for (const claim of everything.match(/(?:[$€£%]|\b(?:aed|usd|dhs?)\b)\s*\d[\d.,]*|\b\d[\d.,]*\s*(?:%|percent\b|aed\b|usd\b|dhs?\b|dollars?\b|years?\b|customers?\b|people\b|reviews?\b|stars?\b|x\b)/gi) ?? []) if (!known.includes(plain(claim))) out.push(`"${claim.trim()}" was not supplied by the owner.`);
  for (const word of brief.brandKit?.bannedWords ?? []) if (plain(word) && ` ${plain(everything)} `.includes(` ${plain(word)} `)) out.push(`It uses the banned word "${word}".`);
  const testimony = production.shots.flatMap((shot) => shot.lines).join(" ").match(/\b(?:i(?:'ve| have) been using|changed my life|i bought|since i (?:started|switched|got)|i(?:'m| am) a customer|as a customer|my (?:skin|back|hair) (?:is|has|feels|cleared)|best .* i(?:'ve| have) ever)\b/i);
  if (testimony) out.push(`"${testimony[0]}" makes the presenter sound like a real customer. They can demonstrate or explain, never testify.`);
  if (/\b(?:child|kid|baby|toddler|teenager|schoolgirl|schoolboy|boy|girl|celebrity|famous|lookalike|looks like [A-Z])/.test(production.shots.map((shot) => shot.person).join(" "))) out.push("People on screen must be invented adults.");
  const seen = new Set(plain(shown).split(" "));
  for (const rule of avoidOnScreen(brief)) for (const part of rule.split(/\s+or\s+|[,;/]/i)) { const what = plain(part).split(" ").filter((word) => word.length > 2 && !/^(?:never|show|avoid|don't|using|without|must|anything|like|look)$/.test(word)); if (what.length && what.every((word) => seen.has(word) || seen.has(word.replace(/s$/, "")))) out.push(`It breaks the owner's rule: ${rule}`); }
  return out;
}

const HANDLED = /\b(?:turn|flip|spin|shak|shook|toss|throw|pour|open|unscrew|screw|twist|rotat|upside|tip|tilt|swing|drop|roll|sip|lift|raise|pick|wave|juggl|squeez|bounc)\w*/i, ELSEWHERE = /\b(?:head|face|eyes?|body|shoulders?|away|around|camera|lens|phone|door|drawer|window|laptop|book|page|hands?|eyebrows?|corner)\b/i, NOT_A_NOUN = new Set(["white", "black", "red", "blue", "bag", "box", "set", "pack", "eight", "service", "survey"]);
/** Whether new footage would keep the product exactly right. Nothing is filmed while this list isn't empty. */
export function productProblems(production: Production, brief: StudioBrief): string[] {
  const nouns = new Set(brief.products.map((name) => plain(name).split(" ").at(-1)!).filter((word) => !NOT_A_NOUN.has(word))), named = (text: string) => plain(text).split(" ").some((word) => nouns.has(word) || nouns.has(word.replace(/s$/, "")));
  return production.shots.flatMap((shot) => {
    const out: string[] = [], there = named(`${shot.framing} ${shot.action}`);
    if (!brief.assets.product) return shot.showsProduct || there ? [`Shot "${shot.id}" shows the product, but there is no photo of it to copy. Use the owner's own clips or photos, or a drawing.`] : [];
    // Left unsaid, the product would be imagined instead of copied from the owner's photo.
    if (there && !shot.showsProduct) out.push(`Shot "${shot.id}" has the product in it. Set showsProduct to true so it is copied from the real photo.`);
    // Learned from real footage: caps, handles and lettering change as soon as a product is lifted, tipped or shaken.
    if (shot.showsProduct || there) for (const part of `${shot.framing}. ${shot.action}`.replace(/\b(?:no|not|never|without|nobody)\s+[^.,;]*/gi, " ").replace(/\b(an|the) open (\w+)/gi, (all, _, word: string) => (named(word) ? all : word)).split(/[.,;:]|\b(?:then|and|while|as|before|after)\b/i)) {
      const verb = part.match(HANDLED)?.[0]; if (!verb || (ELSEWHERE.test(part) && !named(part) && !/\b(?:it|lid|cap)\b/i.test(part))) continue;
      out.push(`Shot "${shot.id}" moves the product ("${part.trim().slice(0, 60)}"). A filmed product changes shape when it moves. Hold it still in the shot, and do this with the client's real photo or a drawing.`); break;
    }
    return out;
  });
}

/** The client's limit on new footage. A plan over it is never filmed. */
export const tooManyClips = (production: Pick<Production, "shots">, wish: Wish) => (wish.newClips !== undefined && production.shots.length > wish.newClips ? [`The client allows ${wish.newClips || "no"} new filmed shots and this has ${production.shots.length}. Use their own clips and photos, type or drawing instead.`] : []);
/** A photo that can't be cut out would appear as a floating rectangle. */
const cutoutProblems = (production: Production, brief: StudioBrief) => (brief.assets.cutsOut === false && !brief.standIn && production.scenes.some((scene) => scene.layers.some((item) => item.kind === "picture" && item.asset === "product" && item.cutout)) ? ["The product photo's background isn't plain, so it can't be cut out. Use the photo whole or cropped, with cutout false."] : []);

const material = (brief: StudioBrief) => ({ product: Boolean(brief.assets.product), logo: Boolean(brief.assets.logo), photos: Object.keys(brief.assets.photos ?? {}), footage: Object.fromEntries(Object.entries(brief.assets.footage ?? {}).map(([id, clip]) => [id, clip.review.seconds])) });
export const ownReviews = (brief: StudioBrief): Reviews => Object.fromEntries(Object.entries(brief.assets.footage ?? {}).map(([id, clip]) => [id, clip.review]));
/** A photo laid over footage can't be made to look right, so it is stopped while the thing can still be filmed or shown properly. */
const pastedProblems = (production: Production, brief: StudioBrief) => pastedOn(production, factsFrom({}, brief.assets.productShape)).map((scene) => `Scene ${scene}: ${PASTED}`);
/** Everything in the plan that isn't a matter of taste. Filming and finishing are refused while any of it is true. */
export const bindingProblems = (production: Production, brief: StudioBrief) => [...productProblems(production, brief), ...pastedProblems(production, brief), ...outOfProportion(production, factsFrom({}, brief.assets.productShape)), ...truthProblems(production, brief), ...undrawable(production)];
/** The owner's own clips are already checked, so a plan that uses the wrong part of one is caught before filming. */
const ownCut = (production: Production, brief: StudioBrief) => cutProblems({ ...production, scenes: production.scenes.map((scene) => ({ ...scene, layers: scene.layers.filter((item) => item.kind !== "clip" || isOwn(item.clip)) })) }, ownReviews(brief)).map((problem) => problem.text);

/** Why this cut can't go out, given what was really filmed. An empty list is the only pass. */
export function editProblems(production: Production, brief: StudioBrief, reviews: Reviews): string[] {
  const all = { ...ownReviews(brief), ...reviews }, known = Object.entries(all).flatMap(([id, review]) => (review ? [[id, review] as const] : []));
  // Cuts follow the voice before anything is judged, exactly as they will when the film is made.
  const cut = fitTo(production, Object.fromEntries(known.map(([id, review]) => [id, review.said.map((said) => ({ start: said.from, end: said.to }))])), Object.fromEntries(known.map(([id, review]) => [id, review.seconds])));
  return [...undrawable(production), ...soundPlanProblems(fitToActs(cut, all), all, true), ...cutoutProblems(production, brief), ...outOfProportion(production, factsFrom({}, brief.assets.productShape)), ...cutProblems(cut, all).map((problem) => problem.text), ...place(cut, factsFrom(all, brief.assets.productShape)).problems];
}

export function pitchProblems(routes: readonly Route[], wish: Wish): string[] {
  const out: string[] = [], registers = new Set(routes.map((route) => route.register));
  if (wish.register !== "any" && !routes.every((route) => route.register === wish.register)) out.push(`The client asked for ${wish.register}. All four must be.`);
  if (wish.register === "any" && registers.size < 3) out.push("The four films cover fewer than three registers.");
  if (wish.people === "yes" && routes.some((route) => route.film !== "speaking")) out.push("The client asked for a person speaking. All four must have one.");
  if (wish.people === "no" && routes.some((route) => route.film === "speaking")) out.push("The client asked for nobody on screen.");
  if (wish.newClips === 0 && routes.some((route) => route.film !== "none")) out.push("The client allows no new footage. Every route must be film:none.");
  const words = routes.map((route) => new Set(plain(`${route.idea} ${route.opening}`).split(" ").filter((word) => word.length > 3)));
  routes.forEach((route, i) => routes.slice(0, i).forEach((other, j) => { const both = [...words[i]].filter((word) => words[j].has(word)).length; if (both / Math.max(1, Math.min(words[i].size, words[j].size)) > 0.55) out.push(`"${route.name}" and "${other.name}" are the same film.`); }));
  return out;
}

/** Everything that would stop this film going to the client as it is. */
export function filmProblems(production: Production, brief: StudioBrief, recent: readonly Signature[], wish?: Wish): string[] {
  const repeat = repeatProblem(production, recent);
  return [...(brief.post && production.shape !== "9:16" ? ["This post needs a 9:16 film."] : []), ...bindingProblems(production, brief), ...dateProblems(production, brief), ...(wish ? tooManyClips(production, wish) : []), ...cutoutProblems(production, brief), ...craftProblems(production, material(brief)), ...compositionProblems(production, factsFrom(ownReviews(brief), brief.assets.productShape)), ...countProblems(production), ...soundPlanProblems(production, ownReviews(brief)), ...ownCut(production, brief), ...(repeat ? [repeat] : [])];
}

type Ai = Pick<AiProvider, "structured">;
/** Everything decided so far. Saved after each request, so nothing is asked twice. */
export interface DirectionState {
  requests: number; pitch: Pitch | null; pitchProblems: string[]; choice: Choice | null;
  rounds: number; lastVersion: unknown; problems: string[]; best: { production: Production; problems: string[] } | null; done: boolean;
  /** Set when the last answer ran out of room: the scenes it had finished, or null when there were none. */
  cut?: { kept: Record<string, unknown> | null } | null;
}
export const START: DirectionState = { requests: 0, pitch: null, pitchProblems: [], choice: null, rounds: 0, lastVersion: null, problems: [], best: null, done: false };
const MAX_ROUNDS = 3, MAX_REQUESTS = 6;

/** One request. The room allows for the writer's own thinking, which counts towards it. */
async function ask(ai: Ai, step: string, system: string, payload: Record<string, unknown>, maxTokens: number, temperature: number, shape?: z.ZodType): Promise<unknown> {
  try {
    return await ai.structured({
      messages: [{ role: "system", content: system }, { role: "user", content: JSON.stringify({ ...payload, ...(shape ? { answerFormat: z.toJSONSchema(shape, { target: "draft-7" }) } : {}) }) }], temperature, maxTokens, retryUncertain: false, maxAttempts: 1, ...(shape ? {} : { onCutOff: cutOff }),
      usage: { ownerId: "creative-studio", operationKey: "creative-studio", operationType: step, category: "text" }, parse: (value) => value,
    });
  } catch (reason) { if (reason instanceof AiError && reason.code === "malformed_response") return undefined; throw reason; }
}

/** What the writer is told after an answer that ran out of room: the real reason, and only what is still missing. */
function afterCut(cut: DirectionState["cut"]) {
  if (!cut) return {};
  const scenes = cut.kept ? (cut.kept.scenes as unknown[]).length : 0;
  return scenes ? { yourAnswerSoFar: cut.kept, ranOutOfRoom: `Your answer reached the limit and was cut off. Nothing is wrong with yourAnswerSoFar: its ${scenes} finished scene${scenes > 1 ? "s are" : " is"} kept. Write only what comes after: {"sets":{…new ones only},"scenes":[scene ${scenes + 1} and on]}. Its sets can still be used. Bring the film to its end within the time that is left.` }
    : { ranOutOfRoom: "Your answer reached the limit and was cut off before one scene was finished. Nothing was wrong with the idea. Write it again in far less room: sets for whatever repeats, no usual values, fewer points in each drawing, one line." };
}
/** Reads an answer in the short form, joined to what was already finished. */
function readFilm(raw: unknown, cut: DirectionState["cut"], before: unknown) {
  if (raw instanceof CutOff) return { cut: { kept: raw.kept && cut?.kept ? (continued(cut.kept, raw.kept) as Record<string, unknown>) : raw.kept ?? cut?.kept ?? null } };
  if (raw === undefined) return { film: undefined, problems: ["The answer was not complete JSON."] };
  const joined = cut?.kept ? continued(cut.kept, raw) : raw, { film, problems } = unpack(joined, before ?? undefined), parsed = productionSchema.safeParse(film);
  // Some providers don't say that they stopped early. The shape of the answer does.
  if (!parsed.success && !problems.length && stopsShort(film, parsed.error.issues)) return { cut: { kept: cutOff(JSON.stringify(joined)).kept } };
  return { film, problems };
}

/** Makes exactly one request and returns the next state. */
export async function directStep(ai: Ai, brief: StudioBrief, wish: Wish, recent: readonly Signature[], state: DirectionState): Promise<DirectionState> {
  const client = clientPayload(brief, wish, recent), next = { ...state, requests: state.requests + 1 }, last = next.requests >= MAX_REQUESTS;
  if (!state.pitch || state.pitchProblems.length) {
    const answer = accepted.pitch.safeParse(await ask(ai, "studio_pitch", PITCH_PROMPT, { ...client, ...(state.pitch ? { yourLastPitch: state.pitch, sentBackBecause: state.pitchProblems } : {}) }, 12_000, 1, asked.pitch));
    if (!answer.success) { if (next.requests >= 2) throw new DirectionError("pitch_unusable"); return next; }
    const wrong = pitchProblems(answer.data.routes, wish);
    if (wrong.length && next.requests >= 2) throw new DirectionError("pitch_unusable", wrong);
    return { ...next, pitch: answer.data, pitchProblems: wrong };
  }
  const { customerTruth, routes } = state.pitch;
  if (!state.choice) {
    const answer = accepted.choice.safeParse(await ask(ai, "studio_choice", CHOICE_PROMPT, { ...client, customerTruth, routes }, 8_000, 0.4, asked.choice));
    if (!answer.success && last) throw new DirectionError("film_unusable");
    return answer.success ? { ...next, choice: answer.data } : next;
  }

  const route = routes.find((item) => item.id === state.choice!.pick)!;
  const raw = await ask(ai, "studio_film", FILM_PROMPT, { ...client, customerTruth, chosenFilm: route, changesToMake: state.choice.better, ...(state.rounds ? { yourLastVersion: pack(state.lastVersion), sentBackBecause: state.problems } : {}), ...afterCut(state.cut) }, 22_000, state.rounds ? 0.5 : 0.9);
  const read = readFilm(raw, state.cut, state.lastVersion);
  // Running out of room isn't a round of corrections: the film hasn't been judged yet.
  if (read.cut) { if (!last) return { ...next, cut: read.cut }; if (!state.best) throw new DirectionError("plan_too_long"); return { ...next, cut: null, lastVersion: null, done: true }; }
  const film = read.film, parsed = productionSchema.safeParse(film), rounds = state.rounds + 1;
  const problems = read.problems.length ? read.problems : parsed.success ? [...filmProblems(parsed.data, brief, recent, wish), ...(parsed.data.register === route.register ? [] : [`The chosen film is ${route.register}.`])] : parsed.error.issues.slice(0, 12).map((issue) => `${issue.path.join(".")}: ${issue.message}`);
  // A plan that can't be filmed is worse than one with several smaller faults.
  const weight = (item: { production: Production; problems: string[] }) => item.problems.length + (bindingProblems(item.production, brief).length + tooManyClips(item.production, wish).length + dateProblems(item.production, brief).length) * 100;
  const best = parsed.success && !read.problems.length && (!state.best || weight({ production: parsed.data, problems }) < weight(state.best)) ? { production: parsed.data, problems } : state.best, done = (parsed.success && !problems.length) || rounds >= MAX_ROUNDS || last;
  if (done && !best) throw new DirectionError("film_unusable", problems);
  // Words that are untrue on the day are never offered, however good the rest is.
  if (done && dateProblems(best!.production, brief).length) throw new DirectionError("film_unusable", dateProblems(best!.production, brief));
  return { ...next, rounds, lastVersion: done ? null : film ?? state.lastVersion, problems, best, done, cut: null };
}

export async function direct(ai: Ai, brief: StudioBrief, wish: Wish, recent: readonly Signature[]): Promise<Direction> {
  let state = START; while (!state.done) state = await directStep(ai, brief, wish, recent, state);
  return { customerTruth: state.pitch!.customerTruth, routes: state.pitch!.routes, choice: state.choice!, ...state.best!, requests: state.requests };
}

/** The new cut, when the footage couldn't carry the approved one. */
export interface EditState { rounds: number; why: string[]; lastVersion: unknown; problems: string[]; best: { production: Production; problems: string[]; /** How many of them must never go out. */ firm?: number } | null; done: boolean; error?: string; detail?: string; cut?: DirectionState["cut"] }
export const MAX_EDITS = 2;
/**
 * Asks once for a new cut of the footage that exists. The approved shots are
 * put back whatever the answer says, so an edit can never order more filming.
 */
export async function editStep(ai: Ai, brief: StudioBrief, wish: Wish, recent: readonly Signature[], approved: Production, reviews: Record<string, ClipReview | undefined>, state: EditState, watched = false): Promise<EditState> {
  const payload = { ...clientPayload(brief, wish, recent), ...(watched ? { theFilmWasWatched: true } : {}), approvedFilm: pack(approved), whatIsWrong: state.why, footage: describeFootage({ ...ownReviews(brief), ...reviews }), ...(state.lastVersion ? { yourLastVersion: pack(state.lastVersion), sentBackBecause: state.problems } : {}), ...afterCut(state.cut) };
  const raw = await ask(ai, "studio_edit", EDIT_PROMPT, payload, 22_000, state.rounds ? 0.5 : 0.8), rounds = state.rounds + 1, read = readFilm(raw, state.cut, state.lastVersion ?? approved);
  // Every request here counts, so an answer that ran out of room can't be continued forever.
  if (read.cut) return { ...state, rounds, cut: read.cut, problems: state.problems, done: Boolean(state.best && rounds >= MAX_EDITS && state.best.firm === 0), error: undefined, detail: undefined };
  const film = read.film, parsed = productionSchema.safeParse(typeof film === "object" && film !== null ? { ...film, shots: approved.shots, shape: approved.shape } : film), repeat = parsed.success ? repeatProblem(parsed.data, recent) : null;
  // What must never go out, and what a better cut would also put right.
  const firm = parsed.success ? [...editProblems(parsed.data, brief, reviews), ...truthProblems({ ...parsed.data, shots: [] }, brief), ...dateProblems({ ...parsed.data, shots: [] }, brief)] : [];
  const problems = read.problems.length ? read.problems : parsed.success
    ? [...firm, ...craftProblems(parsed.data, { ...material(brief), filmed: true }), ...compositionProblems(parsed.data, factsFrom({ ...ownReviews(brief), ...reviews }, brief.assets.productShape)), ...countProblems(parsed.data), ...(repeat ? [repeat] : [])]
    : parsed.error.issues.slice(0, 12).map((issue) => `${issue.path.join(".")}: ${issue.message}`);
  const mine = parsed.success && !read.problems.length ? { production: parsed.data, problems, firm: firm.length } : null, weight = (cut: { problems: string[]; firm?: number }) => (cut.firm ?? cut.problems.length) * 100 + cut.problems.length;
  const best = mine && (!state.best || weight(mine) < weight(state.best)) ? mine : state.best;
  // After the last try, a cut with nothing wrong but matters of craft goes on to be watched. Throwing it away would lose a sound film over a detail.
  return { ...state, rounds, cut: null, lastVersion: film ?? state.lastVersion, problems, best, done: Boolean(best && (!best.problems.length || (rounds >= MAX_EDITS && best.firm === 0))), error: undefined, detail: undefined };
}

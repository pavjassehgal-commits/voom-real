/**
 * The fixed test set: six invented businesses, five posts each. No customer,
 * staff or partner business appears here, and the Lab accepts nothing else, so
 * it can never show or send a real customer's material.
 *
 * Both engines get exactly the same brief. Do not edit a brief after a paid
 * comparison has started; add a new version instead.
 */
import type { BrandKitPromptContext } from "@/lib/brand/context";

export const BRIEFS_VERSION = "2026-12-28.1";

export interface LabSlot { id: string; format: "post" | "story" | "reel"; date: string; localTime: string }
export interface LabBrief {
  key: string;
  kind: string;
  business: { name: string; description: string; industry: string; audience: string[]; goal: string; personality: string[] };
  products: string[];
  brandKit: BrandKitPromptContext | null;
  weeklyNote: string;
  recentConcepts: string[];
  recentVisuals: string[];
  slots: LabSlot[];
}

const kit = (over: Partial<BrandKitPromptContext>): BrandKitPromptContext => ({
  brief: "", offerings: [], mustAvoid: [], bannedWords: [], factsYouMayState: [], ownerNotes: "", voiceSamples: { soundsLikeUs: [], notUs: [] }, ...over,
});
const week = (formats: LabSlot["format"][]): LabSlot[] => formats.map((format, index) => ({
  id: `s${index + 1}`, format, date: `2027-01-${String(11 + index).padStart(2, "0")}`, localTime: ["09:00", "12:30", "18:00", "10:00", "17:30"][index],
}));

export const LAB_BRIEFS: readonly LabBrief[] = [
  {
    key: "cafe", kind: "Café",
    business: { name: "Saltgrain Coffee", description: "Small neighbourhood café that roasts its own beans in a glass room customers can see into.", industry: "Café and coffee roaster", audience: ["Remote workers who stay for hours", "Neighbours on the school run"], goal: "More weekday morning visits", personality: ["curious", "unfussy", "generous"] },
    products: ["Cardamom flat white", "Date and tahini bun", "House beans, 250 g bag"],
    brandKit: kit({ brief: "Saltgrain treats coffee as a craft you can watch, not a ritual you have to learn.", offerings: ["Cardamom flat white", "Date and tahini bun", "House beans, 250 g bag"], mustAvoid: ["Never show latte art", "No laptops"], bannedWords: ["artisanal", "indulge"], factsYouMayState: ["We roast every Tuesday"], ownerNotes: "Regulars know us for the dented copper scoop that hangs by the till." }),
    weeklyNote: "The date and tahini bun is back this week, weekdays until it runs out.",
    recentConcepts: ["Morning cup by the window", "Your quiet corner", "Fresh from the oven"],
    recentVisuals: ["A flat white on a wooden table beside a window in warm morning light", "A bun on a plate with soft sunlight and a blurred café behind", "Hands holding a coffee cup in golden light"],
    slots: week(["post", "reel", "post", "story", "post"]),
  },
  {
    key: "restaurant", kind: "Restaurant",
    business: { name: "Mirsal Table", description: "Family restaurant serving dishes from the Levantine coast, cooked over charcoal and shared.", industry: "Restaurant", audience: ["Families who eat out at weekends", "Groups of friends celebrating"], goal: "Fill weekend dinner tables", personality: ["warm", "loud", "proud"] },
    products: ["Charcoal sea bream", "Smoked aubergine with pomegranate", "Sharing table for eight"],
    brandKit: kit({ brief: "Everything arrives in the middle of the table. Nobody orders for one.", offerings: ["Charcoal sea bream", "Smoked aubergine with pomegranate", "Sharing table for eight"], mustAvoid: ["No alcohol", "Never show raw meat"], bannedWords: ["exotic", "fine dining"], ownerNotes: "The long blue-tiled table is the heart of the room." }),
    weeklyNote: "Two sharing tables are still open on Friday.",
    recentConcepts: ["A feast for the senses", "Grilled to perfection"],
    recentVisuals: ["Overhead of many mezze plates on a dark wooden table", "Close-up of grilled fish with lemon and smoke on a dark background"],
    slots: week(["post", "post", "reel", "post", "story"]),
  },
  {
    key: "skincare", kind: "Skincare",
    business: { name: "Plain Ritual", description: "Three-step skincare made without perfume for skin that reacts to everything.", industry: "Skincare", audience: ["Adults with sensitive skin who have been let down by other products"], goal: "Online sales of the starter set", personality: ["honest", "calm", "exact"] },
    products: ["Oat cleanser", "Barrier cream", "Three-step starter set"],
    brandKit: kit({ brief: "Fewer ingredients, explained plainly. We would rather lose a sale than overpromise.", offerings: ["Oat cleanser", "Barrier cream", "Three-step starter set"], mustAvoid: ["No before and after skin", "Never show flawless models", "No marble or flowers"], bannedWords: ["miracle", "anti-ageing", "flawless"], factsYouMayState: ["Every product is free from perfume"], ownerNotes: "Our jars are matte clay green with a cork lid.", visualStyle: { palette: { dominant: "#7C8B6F", supporting: "#F1EBDD", source: "their logo" } } as unknown as BrandKitPromptContext["visualStyle"] }),
    weeklyNote: "",
    recentConcepts: ["Glow starts here", "Your evening ritual"],
    recentVisuals: ["A cream jar on white marble with eucalyptus leaves and soft light", "A bottle with water droplets on a pastel background"],
    slots: week(["post", "post", "post", "reel", "story"]),
  },
  {
    key: "clothing", kind: "Clothing",
    business: { name: "Second Stitch", description: "Repairs and remakes worn denim into one-off jackets and bags.", industry: "Clothing and repair", audience: ["People who hate throwing clothes away", "Students who want something nobody else has"], goal: "Get known in the city", personality: ["playful", "resourceful", "blunt"] },
    products: ["Remade denim jacket", "Pocket tote bag", "Visible mending service"],
    brandKit: kit({ brief: "A rip is the start of the design, not the end of the jeans.", offerings: ["Remade denim jacket", "Pocket tote bag", "Visible mending service"], mustAvoid: ["No fast fashion shops", "No landfill"], bannedWords: ["trendy", "must-have"], factsYouMayState: ["Every piece is numbered by hand"], ownerNotes: "We mend with bright orange thread. It is our signature." }),
    weeklyNote: "Open repair evening on Thursday. Bring one broken thing.",
    recentConcepts: ["Denim, reimagined", "Wear your story"],
    recentVisuals: ["A denim jacket hanging on a plain wall", "A model in a denim jacket on a city street at sunset"],
    slots: week(["post", "reel", "story", "post", "post"]),
  },
  {
    key: "fitness", kind: "Fitness",
    business: { name: "Ground Floor Strength", description: "Small-group strength classes for beginners over forty, six people at a time.", industry: "Fitness studio", audience: ["Beginners over forty who feel gyms are not for them"], goal: "Bookings for the first free class", personality: ["patient", "funny", "straightforward"] },
    products: ["First free class", "Six-week beginner course"],
    brandKit: kit({ brief: "Strong enough to carry the shopping, lift a grandchild and get off the floor without help.", offerings: ["First free class", "Six-week beginner course"], mustAvoid: ["No sweaty close-ups", "No body transformations", "Never show muscular models"], bannedWords: ["beast", "shred", "no excuses"], ownerNotes: "Members always joke about the ugly yellow kettlebell." }),
    weeklyNote: "New beginner course starts Monday.",
    recentConcepts: ["Stronger every day", "Start your journey"],
    recentVisuals: ["A row of dumbbells in a dark gym with dramatic light", "A person lifting a barbell in a bright studio"],
    slots: week(["post", "post", "reel", "post", "story"]),
  },
  {
    // No Brand Kit: what a new customer who skipped that step looks like.
    key: "services", kind: "Local service",
    business: { name: "Clearway Drains", description: "Drain and pipe repairs for homes. Finds the blockage with a camera before digging anything up.", industry: "Plumbing and drainage", audience: ["Homeowners with a slow drain who fear a big bill"], goal: "Leads from homeowners", personality: ["calm", "tidy", "plain-speaking"] },
    products: ["Camera drain survey", "Blocked drain call-out", "Yearly drain check"],
    brandKit: null,
    weeklyNote: "Heavy rain is forecast this week.",
    recentConcepts: ["Trust the experts", "Fast, reliable service"],
    recentVisuals: ["A smiling plumber holding a wrench in a clean kitchen", "Tools laid out on a white background"],
    slots: week(["post", "story", "post", "reel", "post"]),
  },
];

export function labBrief(key: unknown): LabBrief | null {
  return LAB_BRIEFS.find((brief) => brief.key === key) ?? null;
}

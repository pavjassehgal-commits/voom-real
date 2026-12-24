/**
 * The real server actions and API routes over the real migrations (PGlite),
 * signed in as a synthetic customer. Only the session, the database transport
 * and Next's cache call are stand-ins. No network, provider or customer data.
 */
import "./server-only-shim.mjs";
import { registerHooks } from "node:module";
import { createSupabaseLite } from "./pglite-supabase.mjs";
import { pgrest } from "./pgrest-lite.mjs";
import { SYNTHETIC_CHANNEL_ENV } from "./channel-connections.mjs";

Object.assign(process.env, SYNTHETIC_CHANNEL_ENV);
export const app = (globalThis.__stress ??= { user: null, admin: null, fail: null });
const data = (source) => ({ url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true });
const mediaTypes = new URL("../../lib/media/types.ts", import.meta.url).href;
const DOUBLES = {
  // app.provider stands in for the paid media provider and counts its calls.
  "@/lib/media": `export { MediaError } from ${JSON.stringify(mediaTypes)}; export function getMediaConfig(){return {provider:"simulated"};} export function createMediaProvider(){return globalThis.__stress.provider;}`,
  "next/cache": "export function revalidatePath(){} export function revalidateTag(){}",
  "@/utils/supabase/admin": "export function createAdminClient(){return globalThis.__stress.admin;}",
  "@/utils/supabase/server": "export async function createClient(){return globalThis.__stress.admin;}",
  "@/lib/voom/server-data": "export async function getCurrentUser(){return globalThis.__stress.user;} export async function getBusinessRecord(){return null;} export async function getProfileRecord(){return null;}",
};
registerHooks({ resolve(specifier, context, next) {
  if (DOUBLES[specifier]) return data(DOUBLES[specifier]);
  if (specifier === "./server-data" && /lib\/voom\/mutations\.ts$/.test(context.parentURL ?? "")) return data(DOUBLES["@/lib/voom/server-data"]);
  // The network client is never constructed here (and uses syntax Node cannot strip).
  if (specifier === "./client" && /lib\/instagram\//.test(context.parentURL ?? "")) return data("export class InstagramClient {}; export class InstagramApiError extends Error {}");
  return next(specifier, context);
} });

// Nothing in these suites may reach the network, whatever a route tries.
globalThis.fetch = async () => { throw new Error("External HTTP forbidden in customer stress tests"); };

/** app.fail(kind, name) returning true makes that one database call fail. */
export async function startStressApp(existing) {
  // The native concurrency script passes a pool of real PostgreSQL connections.
  const db = existing ?? (await createSupabaseLite()).db;
  const real = pgrest(db);
  const outage = { data: null, error: { message: "simulated outage", code: "08006" } };
  app.admin = {
    ...real,
    rpc(name, args) { return app.fail?.("rpc", name) ? Promise.resolve(outage) : real.rpc(name, args); },
  };
  // Stored files, so uploads and removals behave like the private bucket.
  const files = app.files = new Map();
  app.admin.storage = { from: () => ({
    async upload(path, bytes) { files.set(path, bytes); return { data: { path }, error: null }; },
    async remove(paths) { for (const path of paths) files.delete(path); return { data: [], error: null }; },
    async createSignedUploadUrl(path) { return { data: { path, token: "t", signedUrl: `https://upload.invalid/${path}` }, error: null }; },
    async createSignedUrl(path) { return { data: { signedUrl: `https://signed.invalid/${path}` }, error: null }; },
    async createSignedUrls(paths) { return { data: paths.map((path) => ({ path, signedUrl: `https://signed.invalid/${path}`, error: null })), error: null }; },
    async list(folder, { search } = {}) { return { data: [...files.keys()].filter((p) => p.startsWith(folder) && (!search || p.endsWith(search))).map((p) => ({ name: p.split("/").pop(), created_at: app.fileTimes?.[p] ?? new Date().toISOString(), metadata: { size: files.get(p).length } })), error: null }; },
    async download(path) { return files.has(path) ? { data: new Blob([files.get(path)]), error: null } : { data: null, error: { message: "missing" } }; },
  }) };
  const q = async (sql, args = []) => (await db.query(sql, args)).rows;
  let next = 100;
  async function customer({ plan = "pro", timezone = "UTC", connected = true, mode = "manual" } = {}) {
    const id = `bbbbbbbb-0000-4000-8000-000000000${next++}`;
    await q("insert into auth.users(id) values($1)", [id]);
    await q("insert into businesses(owner_user_id,plan,automation_level,brand_name,timezone,onboarding_completed) values($1,$2,$3,'Synthetic Cafe',$4,true)", [id, plan, mode, timezone]);
    if (connected) await q(`insert into instagram_connections(owner_user_id,instagram_user_id,status,username,scopes,token_expires_at)
      values($1::uuid,right($1::uuid::text,12),'connected','synthetic',array['instagram_business_basic','instagram_business_content_publish'],now()+interval '50 days')`, [id]);
    const conversation = (await q("insert into mara_conversations(owner_user_id) values($1) returning id", [id]))[0].id;
    return { id, conversation };
  }
  async function post(owner, { at = new Date(Date.now() + 86_400_000), kind = "instagram_post", media = true, title = "Autumn menu" } = {}) {
    const format = kind === "instagram_post" ? "post" : kind;
    const day = at.toISOString().slice(0, 10);
    // One past plan per post, so many posts can share a date.
    const plan = (await q(`insert into marketing_plans(owner_user_id,business_id,business_goal,weekly_strategy,content_frequency,status,valid_from,valid_until)
      select $1,id,'Grow','Weekly','3_per_week','superseded',$2::date,$2::date from businesses where owner_user_id=$1 returning id`, [owner.id, day]))[0].id;
    const id = (await q(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,source_plan_id,source_plan_item_key)
      values($1,$2,$3,'Instagram Post · 1:1','instagram',$4,$5,'A synthetic caption',$6,$7,$8) returning id`,
    [owner.id, owner.conversation, kind, format, title, at.toISOString(), plan, `${day}|instagram_${format}`]))[0].id;
    if (media) await q(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
      values($1,$2,$3,'p.png','image/png',1000,'uploaded_asset','uploaded')`, [owner.id, id, `${owner.id}/post-assets/${"a".repeat(16)}-${id}.png`]);
    return id;
  }
  const draft = async (id) => (await q("select * from mara_drafts where id=$1", [id]))[0];
  const queue = async (id) => (await q("select * from instagram_publish_queue where draft_id=$1", [id]))[0];
  const calendar = async (id) => q("select id,status from content_calendar_items where source_draft_id=$1", [id]);
  return { db, q, customer, post, draft, queue, calendar };
}

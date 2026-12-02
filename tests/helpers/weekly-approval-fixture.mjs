import {randomUUID,createHash} from 'node:crypto';
export const FUTURE='2099-01-01T12:00:00.000Z';
export async function weeklyFixture(db){
 const owner=randomUUID(),id=randomUUID();
 await db.query('insert into auth.users(id) values($1)',[owner]);
 const business=(await db.query("insert into public.businesses(owner_user_id,timezone) values($1,'Asia/Dubai') returning id",[owner])).rows[0].id;
 const conv=(await db.query('insert into public.mara_conversations(owner_user_id) values($1) returning id',[owner])).rows[0].id;
 const plan=(await db.query("insert into public.marketing_plans(owner_user_id,business_id,business_goal,weekly_strategy,content_frequency,valid_from,valid_until) values($1,$2,'Grow','Review week','weekly','2099-01-01','2099-01-07') returning id",[owner,business])).rows[0].id;
 await db.query("insert into public.instagram_connections(owner_user_id,instagram_user_id,username,scopes) values($1,$2,'synthetic',array['instagram_business_content_publish'])",[owner,owner]);
 await db.query("insert into public.mara_drafts(id,owner_user_id,conversation_id,source_plan_id,source_plan_item_key,kind,channel,title,content,proposed_publish_at) values($1,$2,$3,$4,'2099-01-01|instagram_post','instagram_post','instagram','Review title','Reviewed caption',$5)",[id,owner,conv,plan,FUTURE]);
 await db.query("insert into public.post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size) values($1,$2,$3,'photo.png','image/png',100)",[owner,id,`${owner}/${id}.png`]);
 const f={id,owner,conv};await review(db,f);return f;
}
export const draft=async(db,f)=>(await db.query('select * from public.mara_drafts where id=$1',[f.id])).rows[0];
export async function review(db,f){
 const d=await draft(db,f),m=d.content_meta??{};
 f.version=Number(d.content_version);f.words=[d.title,d.content,d.media_brief??'',d.kind,m.description??'',m.script??[]];
 f.fingerprint=createHash('sha256').update(JSON.stringify(f.words)).digest('hex');
 await db.query("update public.mara_drafts set content_meta=content_meta||jsonb_build_object('planWordsReview',jsonb_build_object('version',$2::int,'fingerprint',$3::text)) where id=$1",[f.id,f.version,f.fingerprint]);
}
export const approve=(db,f)=>db.query("select public.approve_reviewed_post($1,$2,$3,'user') changed",[f.owner,f.id,f.version]);
export const weeklyApprove=(db,f,owner=f.owner)=>db.query('select public.approve_weekly_reviewed_post($1,$2,$3,$4,$5::jsonb) changed',[owner,f.id,f.version,f.fingerprint,JSON.stringify(f.words)]);
export const queue=async(db,f)=>{
 await db.query("select public.enqueue_reviewed_instagram_post($1,$2,$3,null,'image','Reviewed caption',$4,false)",[f.owner,f.id,f.version,FUTURE]);
 return (await db.query('select * from public.instagram_publish_queue where draft_id=$1',[f.id])).rows[0];
};
export const cancel=(db,f)=>db.query("update public.instagram_publish_queue set status='cancelled' where draft_id=$1",[f.id]);

import type { PlanWords } from './words';
import type { WorkflowView } from './read';
export type WeeklyItem = {item:WorkflowView; words:PlanWords|null; revoked?:boolean; error?:string};
export type ReviewedItem = {id:string; version:number; fingerprint:string};
export type WeeklyResult = {id:string; state:'succeeded'|'failed'|'blocked'|'unknown'|'skipped'; message:string};
export type WeeklyAction = 'words'|'pictures'|'approve';
export function reviewedItem(row:WeeklyItem):ReviewedItem|null {
  if(!row.words || row.words.version!==row.item.contentVersion)return null;
  return {id:row.words.id,version:row.words.version,fingerprint:row.words.fingerprint};
}
export function weeklyUnavailable(row:WeeklyItem,activeBatchId?:string):string|null {
  if(row.error||!row.words)return row.error??'This post could not be read.';
  if(row.revoked)return 'This version was withdrawn. Save a new content or schedule version and review it.';
  if(row.words.pendingBatchIds?.some(id=>id!==activeBatchId))return 'An earlier request needs individual verification; no automatic retry will run.';
  if(!reviewedItem(row))return 'Refresh to review the current version.';
  if(row.item.approvalGranted||row.item.failedStage==='rejected'||['scheduled','publishing','published','missed','waiting_for_media'].includes(row.item.status))return 'Continue with this post individually.';
  if(row.item.queueStatus==='cancelled')return 'Cancelled publishing requires individual review.';
  return null;
}
/**
 * Whether the weekly review should still show this post. A post that is
 * approved, scheduled, sent or being made needs nothing further from the
 * owner, so it is never offered for review again.
 */
export function weeklyNeedsReview(row:WeeklyItem):boolean {
  if(row.error||row.revoked||row.item.queueStatus==='cancelled')return true;
  if(['scheduled','publishing','published','waiting_for_media','media_delayed'].includes(row.item.status)||row.item.failedStage==='rejected')return false;
  if(row.item.approvalGranted)return false;
  return !(row.words?.reviewed&&['queued','generating','processing'].includes(row.item.mediaStatus??''));
}
export function finalApprovalUnavailable(row:WeeklyItem, now=Date.now(),activeBatchId?:string):string|null {
  const unavailable=weeklyUnavailable(row,activeBatchId);if(unavailable)return unavailable;
  if(row.item.channel!=='instagram')return 'Use the individual channel editor for account and consent confirmation.';
  if(!row.words?.reviewed)return 'Confirm these words first.';
  if(['pending_confirmation','queued','generating','processing'].includes(row.item.mediaStatus??''))return 'Finish the current media operation and review the complete post first.';
  if(row.item.mediaMimeType&&(!['image/jpeg','image/png','video/mp4'].includes(row.item.mediaMimeType)||(row.item.format==='reel'&&row.item.mediaMimeType!=='video/mp4')))return 'Open this post to prepare a publishable visual.';
  if(!row.item.hasMedia||!row.words.hasMedia||!row.item.mediaPreviewUrl)return 'A complete visual is required.';
  if(row.item.connectionReady!==true)return 'Reconnect this channel before final approval.';
  if(row.item.queueStatus)return 'Review the existing publishing queue individually.';
  if(!Number.isFinite(Date.parse(row.item.publishAt))||Date.parse(row.item.publishAt)<now+60_000)return 'Choose a future schedule and review again.';
  return null;
}
export function weeklyPictureRequired(row:WeeklyItem):boolean {
  return Boolean(row.words?.imageSupported&&!row.words.hasMedia&&!['queued','generating','processing'].includes(row.item.mediaStatus??''));
}
export function selectedPictureCost(rows:WeeklyItem[],selected:ReviewedItem[]):number {
  return selected.reduce((sum,seen)=>{
    const row=rows.find(value=>value.item.draftId===seen.id),words=row?.words;
    return sum+(row&&!weeklyUnavailable(row)&&weeklyPictureRequired(row)?words!.credits:0);
  },0);
}

const ISO_DATE=/^\d{4}-\d{2}-\d{2}$/;
function calendarDate(value:string|null|undefined):Date|null {
  if(typeof value!=='string'||!ISO_DATE.test(value))return null;
  const date=new Date(`${value}T12:00:00Z`);
  return Number.isNaN(date.getTime())||date.toISOString().slice(0,10)!==value?null:date;
}
/**
 * The weekly review's date line. `until` is the active plan's stored end date,
 * which can lie in the past for an older plan, so the line never shows an end
 * before its start: a past end is reported as ended, a missing one as open.
 * Dates are business-local calendar dates; they are formatted, not shifted.
 */
export function weeklyPeriodLabel(today:string|null|undefined,until:string|null|undefined,timeZone?:string|null):string {
  const start=calendarDate(today),end=calendarDate(until);
  const day=(date:Date,withYear:boolean)=>new Intl.DateTimeFormat('en-GB',{timeZone:'UTC',day:'numeric',month:'short',...(withYear?{year:'numeric' as const}:{})}).format(date);
  let range='';
  if(start&&end&&end.getTime()>=start.getTime()){
    const sameYear=start.getUTCFullYear()===end.getUTCFullYear();
    range=end.getTime()===start.getTime()?day(start,true):`${day(start,!sameYear)} – ${day(end,true)}`;
  }else if(start&&end)range=`This plan's dates ended on ${day(end,true)}`;
  else if(start)range=`From ${day(start,true)}`;
  return [range,timeZone||''].filter(Boolean).join(' · ');
}

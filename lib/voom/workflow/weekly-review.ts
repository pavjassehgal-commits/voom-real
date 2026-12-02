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

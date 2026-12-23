'use client';
/* eslint-disable @next/next/no-img-element -- owner-scoped signed previews */
import {useCallback,useEffect,useRef,useState} from 'react';
import {finalApprovalUnavailable,reviewedItem,selectedPictureCost,weeklyPeriodLabel,weeklyNeedsReview,weeklyPictureRequired,weeklyUnavailable,type ReviewedItem,type WeeklyItem,type WeeklyResult,type WeeklyAction} from '@/lib/voom/workflow/weekly-review';
import type {WorkflowSnapshot} from '@/lib/voom/workflow/read';
import {BTN,ChannelGlyph} from '@/components/voom/redesign/ui';
import {PlanMedia} from '@/components/voom/operating/PlanMedia';
import {Icon} from '@/components/voom/icons';

export function WeeklyReview({ownerId,snapshot,onOpen,onChanged}:{ownerId:string;snapshot:WorkflowSnapshot;onOpen:(id:string)=>void;onChanged:()=>void}){
  const inFlight=useRef(false),readRevision=useRef(0);
  const [period,setPeriod]=useState({today:snapshot.today,until:snapshot.planValidUntil,timeZone:snapshot.timeZone});
  const [rows,setRows]=useState<WeeklyItem[]>([]),[selection,setSelection]=useState<ReviewedItem[]>([]);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true);
  const [confirm,setConfirm]=useState<'pictures'|'approve'|null>(null),[results,setResults]=useState<WeeklyResult[]>([]);
  const [pending,setPending]=useState<{body:string}|null>(null);
  const [open,setOpen]=useState(false);
  const [mediaErrors,setMediaErrors]=useState<Record<string,boolean>>({});
  const load=useCallback(async()=>{
    const revision=++readRevision.current;
    setLoading(true);
    try{
      const response=await fetch('/api/plan/weekly',{cache:'no-store',headers:{'X-VOOM-Owner':ownerId}});
      const body=await response.json();
      if(revision!==readRevision.current)return;
      if(!response.ok||body.ownerId!==ownerId||!Array.isArray(body.rows))throw new Error(body.error??'The week could not be read.');
      setPeriod(current=>({today:body.today,until:body.until,timeZone:typeof body.timeZone==='string'?body.timeZone:current.timeZone}));
      setRows(body.rows);setSelection([]);setConfirm(null);setError('');
    }catch(reason){if(revision===readRevision.current){setError(reason instanceof Error?reason.message:'The week could not be read.');setRows([]);setSelection([]);}}
    finally{if(revision===readRevision.current)setLoading(false);}
  },[ownerId]);
  const invalidate=useCallback(()=>{readRevision.current++;},[]);
  useEffect(()=>{const timer=window.setTimeout(()=>{void load();},0);return ()=>{window.clearTimeout(timer);invalidate();};},[load,snapshot,invalidate]);
  const total=selectedPictureCost(rows,selection);
  const pictures=selection.filter(seen=>{const row=rows.find(row=>row.item.draftId===seen.id);return row&&weeklyPictureRequired(row);}).length;
  const affordable=selection.every(seen=>{const row=rows.find(row=>row.item.draftId===seen.id);return !row||!weeklyPictureRequired(row)||(row.words!.entitled&&row.words!.remaining>=total);});
  const finalSelection=selection.filter(seen=>{const row=rows.find(row=>row.item.draftId===seen.id);return row&&!mediaErrors[seen.id]&&!finalApprovalUnavailable(row);});
  // Approved, scheduled, sent and in-progress posts need nothing more, so they are not listed.
  const todo=rows.filter(weeklyNeedsReview);
  if(!loading&&!error&&todo.length===0&&!pending&&!results.length)return null;
  async function execute(action:WeeklyAction){
    if(inFlight.current||pending)return;
    inFlight.current=true;
    const body=JSON.stringify({action,batchId:crypto.randomUUID(),items:action==='approve'?finalSelection:selection,totalCredits:action==='pictures'?total:0});
    setPending({body});setBusy(true);setError('');setResults([]);setConfirm(null);
    try{
      const response=await fetch('/api/plan/weekly',{method:'POST',headers:{'Content-Type':'application/json','X-VOOM-Owner':ownerId},body});
      const value=await response.json();
      if(!response.ok||value.ownerId!==ownerId||!Array.isArray(value.results))throw new Error(value.error??'The request could not be verified.');
      setResults(value.results);if(!value.results.some((result:WeeklyResult)=>result.state==='unknown'))setPending(null);await load();
      // PlanWorkspace already refreshes on this shared event; don't request it twice.
      window.dispatchEvent(new Event('voom:data-changed'));
    }catch(reason){setError((reason instanceof Error?reason.message:'The response was interrupted.')+' The request will not be automatically repeated. Refresh to verify each post.');setSelection([]);}
    finally{inFlight.current=false;setBusy(false);}
  }
  async function verify(){
    // Read-only status lookup. It must never submit an unrecorded request.
    if(!pending||inFlight.current)return;
    inFlight.current=true;
    setBusy(true);
    try{
      const response=await fetch('/api/plan/weekly',{method:'POST',headers:{'Content-Type':'application/json','X-VOOM-Owner':ownerId},body:JSON.stringify({action:'status',request:JSON.parse(pending.body)})});
      const value=await response.json();if(!response.ok||value.ownerId!==ownerId||!value.replayed)throw new Error('Status is not yet verified. Review the individual posts before any new request.');
      setResults(value.results);if(!value.results.some((result:WeeklyResult)=>result.state==='unknown'))setPending(null);await load();onChanged();
    }catch(reason){setError(reason instanceof Error?reason.message:'Status could not be verified.');}
    finally{inFlight.current=false;setBusy(false);}
  }
  return <section id="weekly-review" tabIndex={-1} aria-label="Weekly review" className="mt-3 min-w-0 scroll-mt-20 rounded-[16px] border border-line bg-surface px-4 [&_button]:max-w-full [&_button]:whitespace-normal">
    <details open={open||Boolean(pending)} onToggle={event=>{if(event.target===event.currentTarget)setOpen(event.currentTarget.open);}} className="group">
    <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand [&::-webkit-details-marker]:hidden"><h2>Review several posts at once{todo.length>0&&<span className="ml-1.5 font-normal text-text-2">{todo.length} to review</span>}</h2><Icon name="chevD" size={14} className="shrink-0 transition group-open:rotate-180"/></summary>
    <div className="pb-4">
    <p className="text-xs text-text-2">{weeklyPeriodLabel(period.today,period.until,period.timeZone)}</p>
    <p className="mt-1 text-sm text-text-2">Select the posts you have reviewed. Final approval is always separate.</p>
    {loading&&<p role="status" className="mt-3 text-sm">Refreshing current versions…</p>}
    {error&&<p role="alert" className="mt-3 break-words text-sm text-red">{error}</p>}
    {pending&&<button type="button" disabled={busy} className={BTN.outline} onClick={()=>void verify()}>Check the previous request status</button>}
    <ul className="mt-4 divide-y divide-line">{todo.map(row=>{
      const words=row.words,seen=reviewedItem(row),unavailable=weeklyUnavailable(row),finalReason=finalApprovalUnavailable(row);
      const selected=selection.some(value=>value.id===row.item.draftId&&value.version===words?.version&&value.fingerprint===words.fingerprint);
      return <li key={row.item.draftId} className="min-w-0 py-5">
        <div className="flex flex-wrap items-center gap-2"><ChannelGlyph channel={row.item.channel} size={22}/><h3 className="font-semibold">{words?.title??row.item.concept}</h3><span className="text-xs text-text-2">{row.item.dayLabel} · {row.item.localTime} · {period.timeZone}</span></div>
        <p className="mt-2 text-xs font-semibold text-text-2">Words: {row.item.approvalGranted&&!row.revoked&&row.item.queueStatus!=='cancelled'?'Covered by final approval':words?.reviewed?'Confirmed':'Needs review'} · Media: {row.item.channel==='linkedin'?'Not required':row.item.hasMedia?'Ready':'Not ready'} · Final: {row.item.status==='published'?'Published':row.revoked||row.item.queueStatus==='cancelled'?'Withdrawn':row.item.approvalGranted?'Approved':finalReason?'Individual review needed':'Ready for individual approval'}</p>
        <p className="mt-3 whitespace-pre-wrap break-words text-sm">{words?.caption??row.item.caption}</p>
        {words?.description&&<p className="mt-2 whitespace-pre-wrap break-words text-sm">{words.description}</p>}
        {Boolean(words?.script.length)&&<p className="mt-2 whitespace-pre-wrap break-words text-sm">{words!.script.join('\n')}</p>}
        {words?.mediaBrief&&<p className="mt-2 break-words text-sm text-text-2">Picture idea: {words.mediaBrief}</p>}
        {row.item.mediaPreviewUrl&&(row.item.mediaMimeType?.startsWith('video/')?<div className="mt-3 w-44"><PlanMedia draftId={row.item.draftId} title={row.item.concept} url={row.item.mediaPreviewUrl} video/></div>:<img className="mt-3 max-h-72 max-w-full rounded-xl" src={row.item.mediaPreviewUrl} alt={`Visual for ${row.item.concept}`} onError={()=>setMediaErrors(current=>({...current,[row.item.draftId]:true}))}/>)}
        {mediaErrors[row.item.draftId]&&<p role="alert" className="text-sm">The visual did not load. Open this post to verify it before final approval.</p>}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" disabled={busy||loading||Boolean(pending)||Boolean(unavailable)||!seen||(!selected&&selection.length>=20)} checked={selected} onChange={event=>{setConfirm(null);setSelection(current=>event.target.checked&&seen?[...current,seen]:current.filter(value=>value.id!==row.item.draftId));}}/>{finalReason?'I reviewed these words':'I reviewed this complete post'} (version {words?.version??'unavailable'})</label>
          <button type="button" disabled={busy} className={BTN.outline} onClick={()=>onOpen(row.item.draftId)}>Review or edit this post</button>
        </div>
        {unavailable&&<p className="mt-1 text-sm text-text-2">{unavailable}</p>}
        {(!row.item.approvalGranted||row.revoked)&&finalReason&&<p className="mt-1 text-sm text-text-2">Final approval: {finalReason}</p>}
      </li>;
    })}</ul>
    {!loading&&rows.length===0&&!error&&<p className="mt-3 text-sm">Build your first week to review real posts here.</p>}
    <div className="mt-4 flex flex-wrap gap-3">
      <button type="button" disabled={busy||loading||!selection.length||Boolean(pending)} className={BTN.outline} onClick={()=>void execute('words')}>Approve selected words only ({selection.length})</button>
      <button type="button" disabled={busy||loading||!selection.length||!pictures||!affordable||Boolean(pending)} className={BTN.outline} onClick={()=>setConfirm('pictures')}>Approve words and make {pictures} pictures · {total} credits</button>
      <button type="button" disabled={busy||loading||!finalSelection.length||Boolean(pending)} className={BTN.outline} onClick={()=>setConfirm('approve')}>Final approve selected posts ({finalSelection.length})</button>
      <button type="button" disabled={busy} className={BTN.quiet} onClick={()=>void load()}>Refresh weekly status</button>
    </div>
    {!affordable&&selection.length>0&&<p className="mt-3 text-sm">These pictures require {total} credits and a plan that includes image generation. You can confirm words only or upload your own visuals.</p>}
    {confirm==='pictures'&&<div role="group" aria-label="Confirm picture cost" className="mt-4 rounded-xl border border-line p-4"><p className="text-sm">Generate up to {pictures} selected pictures for a maximum of {total} credits? Each actual generation uses the existing credit checks. Text-only posts and existing visuals are not charged. Failed items will not be automatically retried. This does not grant final approval.</p><div className="mt-3 flex flex-wrap gap-3"><button type="button" disabled={busy||!affordable} className={BTN.primary} onClick={()=>void execute('pictures')}>Confirm picture request · up to {total} credits</button><button type="button" disabled={busy} className={BTN.outline} onClick={()=>setConfirm(null)}>Cancel</button></div></div>}
    {confirm==='approve'&&<div role="group" aria-label="Confirm final approvals" className="mt-4 rounded-xl border border-line p-4">
      <h3 className="font-semibold">Final approval for these exact posts</h3>
      <p className="mt-2 text-sm">Confirm that you reviewed the complete words, visuals and scheduled times below. Each eligible Instagram post will be approved separately for scheduling. This requests no generation credits. Other channels require their individual consent controls.</p>
      <ul className="mt-3 space-y-3">{finalSelection.map(seen=>{const row=rows.find(row=>row.item.draftId===seen.id)!;return <li key={seen.id} className="break-words text-sm"><b>{row.words!.title} · version {seen.version}</b><p>{row.item.dayLabel} · {row.item.localTime} · {period.timeZone}</p><p className="whitespace-pre-wrap">{row.words!.caption}</p><p>Visual: reviewed above. <button type="button" className={BTN.quiet} onClick={()=>{setConfirm(null);onOpen(seen.id);}}>Open complete post</button></p></li>;})}</ul>
      {selection.length>finalSelection.length&&<p className="mt-2 text-sm">{selection.length-finalSelection.length} selected posts are excluded. Their eligibility notes appear above.</p>}
      <div className="mt-3 flex flex-wrap gap-3"><button type="button" disabled={busy||!finalSelection.length} className={BTN.primary} onClick={()=>void execute('approve')}>Confirm final approval of {finalSelection.length} posts</button><button type="button" disabled={busy} className={BTN.outline} onClick={()=>setConfirm(null)}>Cancel</button></div>
    </div>}
    {results.length>0&&<div role="status" className="mt-4"><h3 className="font-semibold">Request results</h3><ul className="mt-2 space-y-2">{results.map(result=><li key={result.id} className="break-words text-sm"><b>{rows.find(row=>row.item.draftId===result.id)?.item.concept??result.id}: {result.state}</b> — {result.message}</li>)}</ul><p className="mt-2 text-sm text-text-2">Results describe this request. The current status above is authoritative; verify any failed or unknown item before another explicit request.</p></div>}
    <details className="mt-4 text-sm text-text-2">
      <summary className="cursor-pointer font-semibold">About weekly actions</summary>
      <p className="mt-2">Select up to 20 posts per request. Picture requests are explicit and do not grant final approval. Final bulk approval includes eligible Instagram posts only. Open other channels or excluded posts individually for their version, schedule and consent checks. Cancelled or expired versions require a saved new version and fresh review; weekly actions cannot revive them.</p>
    </details>
    </div></details>
  </section>;
}

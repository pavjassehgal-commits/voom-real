'use client';
/* eslint-disable @next/next/no-img-element -- owner-scoped signed previews */
import {useCallback,useEffect,useRef,useState} from 'react';
import {finalApprovalUnavailable,reviewedItem,selectedPictureCost,weeklyPictureRequired,weeklyUnavailable,type ReviewedItem,type WeeklyItem,type WeeklyResult,type WeeklyAction} from '@/lib/voom/workflow/weekly-review';
import type {WorkflowSnapshot} from '@/lib/voom/workflow/read';
import {BTN,ChannelGlyph} from '@/components/voom/redesign/ui';

export function WeeklyReview({ownerId,snapshot,onOpen,onChanged}:{ownerId:string;snapshot:WorkflowSnapshot;onOpen:(id:string)=>void;onChanged:()=>void}){
  const inFlight=useRef(false),readRevision=useRef(0);
  const [period,setPeriod]=useState({today:snapshot.today,until:snapshot.planValidUntil,timeZone:snapshot.timeZone});
  const [rows,setRows]=useState<WeeklyItem[]>([]),[selection,setSelection]=useState<ReviewedItem[]>([]);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true);
  const [confirm,setConfirm]=useState(false),[results,setResults]=useState<WeeklyResult[]>([]);
  const [pending,setPending]=useState<{body:string}|null>(null);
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
      setRows(body.rows);setSelection([]);setConfirm(false);setError('');
    }catch(reason){if(revision===readRevision.current){setError(reason instanceof Error?reason.message:'The week could not be read.');setRows([]);setSelection([]);}}
    finally{if(revision===readRevision.current)setLoading(false);}
  },[ownerId]);
  const invalidate=useCallback(()=>{readRevision.current++;},[]);
  useEffect(()=>{const timer=window.setTimeout(()=>{void load();},0);return ()=>{window.clearTimeout(timer);invalidate();};},[load,snapshot,invalidate]);
  const total=selectedPictureCost(rows,selection);
  const pictures=selection.filter(seen=>{const row=rows.find(row=>row.item.draftId===seen.id);return row&&weeklyPictureRequired(row);}).length;
  const affordable=selection.every(seen=>{const row=rows.find(row=>row.item.draftId===seen.id);return !row||!weeklyPictureRequired(row)||(row.words!.entitled&&row.words!.remaining>=total);});
  async function execute(action:WeeklyAction){
    if(inFlight.current||pending)return;
    inFlight.current=true;
    const body=JSON.stringify({action,batchId:crypto.randomUUID(),items:selection,totalCredits:action==='pictures'?total:0});
    setPending({body});setBusy(true);setError('');setResults([]);setConfirm(false);
    try{
      const response=await fetch('/api/plan/weekly',{method:'POST',headers:{'Content-Type':'application/json','X-VOOM-Owner':ownerId},body});
      const value=await response.json();
      if(!response.ok||value.ownerId!==ownerId||!Array.isArray(value.results))throw new Error(value.error??'The request could not be verified.');
      setResults(value.results);if(!value.results.some((result:WeeklyResult)=>result.state==='unknown'))setPending(null);await load();onChanged();window.dispatchEvent(new Event('voom:data-changed'));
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
  return <section aria-label="Weekly review" className="mb-6 min-w-0 rounded-[16px] border border-line bg-surface p-4 sm:p-5">
    <h2 className="text-lg font-semibold">Review your week</h2>
    <p className="mt-1 text-xs text-text-2">{period.today} – {period.until} · {period.timeZone}</p>
    <p className="mt-1 text-sm text-text-2">Read each post and tick the exact version you reviewed. Confirm words only, or explicitly request pictures. Final approval stays separate.</p>
    {loading&&<p role="status" className="mt-3 text-sm">Refreshing current versions…</p>}
    {error&&<p role="alert" className="mt-3 break-words text-sm text-red">{error}</p>}
    {pending&&<button type="button" disabled={busy} className={BTN.outline} onClick={()=>void verify()}>Check the previous request status</button>}
    <ul className="mt-4 divide-y divide-line">{rows.map(row=>{
      const words=row.words,seen=reviewedItem(row),unavailable=weeklyUnavailable(row),finalReason=finalApprovalUnavailable(row);
      const selected=selection.some(value=>value.id===row.item.draftId&&value.version===words?.version&&value.fingerprint===words.fingerprint);
      return <li key={row.item.draftId} className="min-w-0 py-5">
        <div className="flex flex-wrap items-center gap-2"><ChannelGlyph channel={row.item.channel} size={22}/><h3 className="font-semibold">{words?.title??row.item.concept}</h3><span className="text-xs text-text-2">{row.item.dayLabel} · {row.item.localTime} · {period.timeZone}</span></div>
        <p className="mt-2 text-xs font-semibold text-text-2">Words: {row.item.approvalGranted?'Covered by final approval':words?.reviewed?'Confirmed':'Needs review'} · Media: {row.item.channel==='linkedin'?'Not required':row.item.hasMedia?'Ready':'Not ready'} · Final: {row.item.approvalGranted?'Approved':finalReason?'Individual review needed':'Ready for individual approval'}</p>
        <p className="mt-3 whitespace-pre-wrap break-words text-sm">{words?.caption??row.item.caption}</p>
        {words?.description&&<p className="mt-2 whitespace-pre-wrap break-words text-sm">{words.description}</p>}
        {Boolean(words?.script.length)&&<p className="mt-2 whitespace-pre-wrap break-words text-sm">{words!.script.join('\n')}</p>}
        {words?.mediaBrief&&<p className="mt-2 break-words text-sm text-text-2">Picture idea: {words.mediaBrief}</p>}
        {row.item.mediaPreviewUrl&&(row.item.mediaMimeType?.startsWith('video/')?<video className="mt-3 max-h-72 max-w-full rounded-xl" src={row.item.mediaPreviewUrl} controls preload="metadata"/>:<img className="mt-3 max-h-72 max-w-full rounded-xl" src={row.item.mediaPreviewUrl} alt={`Visual for ${row.item.concept}`} onError={()=>setMediaErrors(current=>({...current,[row.item.draftId]:true}))}/>)}
        {mediaErrors[row.item.draftId]&&<p role="alert" className="text-sm">The visual did not load. Open this post to verify it before final approval.</p>}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" disabled={busy||loading||Boolean(pending)||Boolean(unavailable)||!seen} checked={selected} onChange={event=>{setConfirm(false);setSelection(current=>event.target.checked&&seen?[...current,seen]:current.filter(value=>value.id!==row.item.draftId));}}/>I reviewed these words (version {words?.version??'unavailable'})</label>
          <button type="button" disabled={busy} className={BTN.outline} onClick={()=>onOpen(row.item.draftId)}>Review or edit this post</button>
        </div>
        {unavailable&&<p className="mt-1 text-sm text-text-2">{unavailable}</p>}
        {!row.item.approvalGranted&&finalReason&&<p className="mt-1 text-sm text-text-2">Final approval: {finalReason}</p>}
      </li>;
    })}</ul>
    {!loading&&rows.length===0&&!error&&<p className="mt-3 text-sm">Build your first week to review real posts here.</p>}
    <div className="mt-4 flex flex-wrap gap-3">
      <button type="button" disabled={busy||loading||!selection.length||Boolean(pending)} className={BTN.outline} onClick={()=>void execute('words')}>Approve selected words only ({selection.length})</button>
      <button type="button" disabled={busy||loading||!selection.length||!pictures||!affordable||Boolean(pending)} className={BTN.primary} onClick={()=>setConfirm(true)}>Approve words and make {pictures} pictures · {total} credits</button>
      <button type="button" disabled={busy} className={BTN.quiet} onClick={()=>void load()}>Refresh weekly status</button>
    </div>
    {!affordable&&selection.length>0&&<p className="mt-3 text-sm">These pictures require {total} credits and a plan that includes image generation. You can confirm words only or upload your own visuals.</p>}
    {confirm&&<div role="group" aria-label="Confirm picture cost" className="mt-4 rounded-xl border border-line p-4"><p className="text-sm">Generate up to {pictures} selected pictures for a maximum of {total} credits? Each actual generation uses the existing credit checks. Text-only posts and existing visuals are not charged. Failed items will not be automatically retried. This does not grant final approval.</p><div className="mt-3 flex flex-wrap gap-3"><button type="button" disabled={busy||!affordable} className={BTN.primary} onClick={()=>void execute('pictures')}>Confirm picture request · up to {total} credits</button><button type="button" disabled={busy} className={BTN.outline} onClick={()=>setConfirm(false)}>Cancel</button></div></div>}
    {results.length>0&&<div role="status" className="mt-4"><h3 className="font-semibold">Request results</h3><ul className="mt-2 space-y-2">{results.map(result=><li key={result.id} className="break-words text-sm"><b>{rows.find(row=>row.item.draftId===result.id)?.item.concept??result.id}: {result.state}</b> — {result.message}</li>)}</ul><p className="mt-2 text-sm text-text-2">Results describe this request. The current status above is authoritative; verify any failed or unknown item before another explicit request.</p></div>}
    <p className="mt-4 text-sm text-text-2">Final bulk approval is unavailable here. Open each finished post for its existing version, schedule and channel-consent checks. Cancelled approvals are not revived by weekly actions.</p>
  </section>;
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { FORM } from '@/components/voom/redesign/ui';
import { PlanItemCard } from './PlanItemCard';
import type { WorkflowSnapshot, WorkflowView } from '@/lib/voom/workflow/read';
import { canMakePlanPicture, wordsChanged, wordsForm, type PlanWords, type WordsForm } from '@/lib/voom/workflow/words';
import { creditCostForMedia } from '@/lib/billing/credits';

export type PlanWordsPrimaryAction = {label:string; disabled:boolean; onClick:()=>void} | null;

export function PlanWordsReview({item,ownerId,mode,timeZone,onChanged,onDirtyChange,onPrimaryAction}: {
  item:WorkflowView; ownerId:string; mode:WorkflowSnapshot['mode']; timeZone:string;
  onChanged:(snapshot:WorkflowSnapshot,passive?:boolean)=>void;
  onDirtyChange?:(dirty:boolean)=>void;
  onPrimaryAction?:(action:PlanWordsPrimaryAction)=>void;
}) {
  const [saved,setSaved]=useState<PlanWords|null>(null);
  const [form,setForm]=useState<WordsForm>({title:item.concept,caption:item.caption,mediaBrief:''});
  const [baseVersion,setBaseVersion]=useState<number|null>(null);
  const [instruction,setInstruction]=useState('');
  const [proposal,setProposal]=useState<WordsForm|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const first=useRef(true);
  const endpoint=`/api/plan/items/${encodeURIComponent(item.draftId)}/words`;
  useEffect(()=>{
    let active=true;
    void fetch(endpoint,{cache:'no-store',headers:{'X-VOOM-Owner':ownerId}}).then(async response=>{
      const body=await response.json();
      if(!active)return;
      if(!response.ok||body.ownerId!==ownerId||!body.words)throw new Error(body.error??'Words could not load.');
      setSaved(body.words);
      if(first.current){first.current=false;setForm(wordsForm(body.words));setBaseVersion(body.words.version);}
    }).catch(reason=>{if(active)setError(reason.message??'Words could not load.');});
    return ()=>{active=false;};
  },[endpoint,ownerId,item.contentVersion]);

  const protectedItem=item.approvalGranted||['scheduled','publishing','published','waiting_for_media','missed'].includes(item.status)||item.failedStage==='rejected';
  const dirty=saved?wordsChanged(form,saved):false;
  const stale=saved!==null&&baseVersion!==saved.version;
  useEffect(()=>{onDirtyChange?.(protectedItem?false:dirty);},[dirty,onDirtyChange,protectedItem]);
  const run=useCallback(async(action:'save'|'review'|'suggest'|'image')=>{
    if(!saved||baseVersion===null)return;
    setBusy(true);setError('');setMessage('');
    try{
      const payload={action,version:baseVersion,...(action==='save'?{words:form}:action==='suggest'?{instruction}:action==='image'?{credits:saved.credits}:action==='review'?{fingerprint:saved.fingerprint}:{})};
      const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-VOOM-Owner':ownerId},body:JSON.stringify(payload)});
      const body=await response.json();
      if(!response.ok||body.ownerId!==ownerId)throw new Error(body.error??'That request could not finish. Your edits are kept.');
      if(body.suggestion)setProposal(body.suggestion);
      if(body.words){setSaved(body.words);setBaseVersion(body.words.version);if(action==='save')setForm(wordsForm(body.words));}
      setMessage(body.message??'Saved.');
      if(action!=='suggest'){
        window.dispatchEvent(new Event('voom:data-changed'));
        const latest=await fetch('/api/plan',{cache:'no-store'});
        const value=await latest.json();if(latest.ok&&value.snapshot)onChanged(value.snapshot);
      }
    }catch(reason){setError(reason instanceof Error?reason.message:'That request failed. Your saved words and edits are kept.');}
    finally{setBusy(false);}
  },[baseVersion,endpoint,form,instruction,onChanged,ownerId,saved]);
  useEffect(()=>{
    if(protectedItem||!saved){onPrimaryAction?.(null);return;}
    const action:PlanWordsPrimaryAction=dirty
      ?{label:busy?'Saving…':'Save words',disabled:busy||stale,onClick:()=>void run('save')}
      :!saved.reviewed
        ?{label:busy?'Checking…':'Confirm words only',disabled:busy||stale,onClick:()=>void run('review')}
        :null;
    onPrimaryAction?.(action);
  },[baseVersion,busy,dirty,form,onPrimaryAction,protectedItem,run,saved,stale]);
  async function reloadSaved() {
    setBusy(true);
    try {
      const response=await fetch(endpoint,{cache:'no-store',headers:{'X-VOOM-Owner':ownerId}});
      const body=await response.json();
      if(!response.ok||body.ownerId!==ownerId||!body.words)throw new Error(body.error??'Saved words could not load.');
      setSaved(body.words);setForm(wordsForm(body.words));setBaseVersion(body.words.version);setProposal(null);setError('');
    }catch(reason){setError(reason instanceof Error?reason.message:'Your typing is kept; retry loading the saved words.');}
    finally{setBusy(false);}
  }
  if(protectedItem)return <PlanItemCard item={item} mode={mode} timeZone={timeZone} onChanged={onChanged}/>;
  return <li className="min-w-0 py-3">
    <h2 className="font-semibold">1. Review the words</h2>
    <p className="mt-2 text-sm text-text-2">{saved?.reviewed&&!dirty&&!stale?'Words confirmed':'Words need your review'} · Final approval is separate.</p>
    {stale&&<p role="alert" className="mt-2 text-sm text-red">A newer version exists. Your typing is kept here; reload saved words before continuing.</p>}
    {error&&<p role="alert" className="mt-3 text-sm text-red">{error}</p>}
    {message&&<p role="status" className="mt-3 text-sm text-text-2">{message}</p>}
    <fieldset disabled={busy||!saved} className="mt-4 min-w-0 space-y-4 disabled:opacity-60">
      <label className="block text-sm font-semibold">Idea<input className={FORM.field} maxLength={160} value={form.title} onChange={event=>setForm(current=>({...current,title:event.target.value}))}/></label>
      <label className="block text-sm font-semibold">{item.format==='story'?'Story words':'Caption'}<textarea className={FORM.area} rows={5} maxLength={saved?.channel==='linkedin'?3000:saved?.channel==='youtube'?4000:2200} value={form.caption} onChange={event=>setForm(current=>({...current,caption:event.target.value}))}/></label>
      {saved?.imageSupported&&<label className="block text-sm font-semibold">Picture idea<textarea className={FORM.area} rows={2} maxLength={800} value={form.mediaBrief} onChange={event=>setForm(current=>({...current,mediaBrief:event.target.value}))}/></label>}
      {saved?.description&&<p className="whitespace-pre-wrap text-sm">Description: {saved.description}</p>}
      {Boolean(saved?.script.length)&&<p className="whitespace-pre-wrap text-sm">Script: {saved!.script.join('\n')}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="min-h-11 rounded-full border border-line px-4 text-sm" disabled={busy||!saved} onClick={()=>void reloadSaved()}>Reload saved words</button>
        {dirty&&<p role="status" className="self-center text-sm text-text-2">Save these edits before confirming the words.</p>}
      </div>
      <label className="block text-sm font-semibold">Change idea<textarea className={FORM.area} rows={2} maxLength={800} placeholder="Make this about the new oat milk…" value={instruction} onChange={event=>setInstruction(event.target.value)}/></label>
      <p className="text-sm text-text-2">Save your edits first. Suggestions use no media credits and never replace saved words automatically.</p>
      <button type="button" className="min-h-11 rounded-full border border-line px-4 text-sm" disabled={dirty||stale||!instruction.trim()} onClick={()=>void run('suggest')}>Suggest changes</button>
      {proposal&&<div className="rounded-xl border border-line p-4"><h3 className="font-semibold">Suggested words — not saved</h3><p className="mt-2 font-semibold">{proposal.title}</p><p className="mt-2 whitespace-pre-wrap text-sm">{proposal.caption}</p><p className="mt-2 text-sm">{proposal.mediaBrief}</p>
        <button type="button" className="mt-3 min-h-11 px-3 text-sm underline" onClick={()=>{setForm(proposal);setProposal(null);}}>Use suggestion, then review and save</button>
        <button type="button" className="min-h-11 px-3 text-sm underline" onClick={()=>setProposal(null)}>Keep saved words</button></div>}
      {saved?.reviewed&&!dirty&&!stale&&<section className="rounded-xl border border-line p-4">
        <h3 className="font-semibold">2. {saved.imageSupported?'Make the picture':'Continue to final review'}</h3>
        {saved.imageSupported&&!saved.hasMedia?<><p className="mt-2 text-sm">One picture: {saved.credits} credits · {saved.remaining} remaining. Your saved caption will stay unchanged.</p>
          {!saved.entitled&&<p className="mt-2 text-sm">Your current plan does not include image generation. You can add your own image in the existing editor.</p>}
          <button type="button" className="voom-create-btn mt-3 min-h-11 rounded-full px-5 text-sm text-white disabled:opacity-60" disabled={!canMakePlanPicture(saved,form,baseVersion??0)} onClick={()=>void run('image')}>Make picture · {saved.credits} credits</button>
          <p className="mt-2 text-sm text-text-2">Or upload your own image below. Neither option grants final approval.</p>
        </>:<p className="mt-2 text-sm">{saved.channel==='linkedin'?'LinkedIn text needs no image. Review and approve it separately below.':saved.hasMedia?'The visual is ready for a separate final review.':'This format needs video, not a generated picture. Its existing editor handles video and consent. Video generation uses '+creditCostForMedia({mediaType:'video'})+' credits through the existing checks.'}</p>}
      </section>}
    </fieldset>
    {/* Existing platform editors retain approval, upload, scheduling and consent authority. */}
    {saved?.reviewed&&!dirty&&!stale&&<div className="mt-5"><h3 className="mb-3 font-semibold">3. Final post approval</h3><ul><PlanItemCard hideImageGeneration={saved.imageSupported} item={item} mode={mode} timeZone={timeZone} onChanged={onChanged}/></ul></div>}
  </li>;
}

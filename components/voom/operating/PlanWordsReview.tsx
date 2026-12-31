'use client';

import { TimingNote } from './TimingNote';
import { failureText } from "@/lib/voom/failure-text";
import { useCallback, useEffect, useRef, useState } from 'react';
import { FORM } from '@/components/voom/redesign/ui';
import { DisabledReason, ErrorNote, HoldButton } from '@/components/voom/interaction';
import { PlanItemCard, type PlanCardPrimaryAction } from './PlanItemCard';
import { PlanCaption } from './PlanPostPreview';
import { Icon } from '@/components/voom/icons';
import type { WorkflowSnapshot, WorkflowView } from '@/lib/voom/workflow/read';
import { canMakePlanPicture, wordsChanged, wordsForm, type PlanWords, type WordsForm } from '@/lib/voom/workflow/words';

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
  const [writing,setWriting]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [cardAction,setCardAction]=useState<PlanCardPrimaryAction>(null);
  // The words open by themselves only when they are the owner's next step.
  const [wordsOpen,setWordsOpen]=useState(item.wordsReviewPending===true);
  const first=useRef(true);
  // A new picture or video also makes a new version. Only changed words are a conflict with what the owner reads here.
  const readWords=useRef('');
  const readAt=useCallback((words:PlanWords)=>{readWords.current=words.fingerprint;setBaseVersion(words.version);},[]);
  const endpoint=`/api/plan/items/${encodeURIComponent(item.draftId)}/words`;
  useEffect(()=>{
    let active=true;
    void fetch(endpoint,{cache:'no-store',headers:{'X-VOOM-Owner':ownerId}}).then(async response=>{
      const body=await response.json();
      if(!active)return;
      if(!response.ok||body.ownerId!==ownerId||!body.words)throw new Error(body.error??'Words could not load.');
      setSaved(body.words);
      if(first.current){first.current=false;setForm(wordsForm(body.words));readAt(body.words);if(!body.words.reviewed)setWordsOpen(true);}
      else if(body.words.fingerprint===readWords.current)readAt(body.words);
    }).catch(reason=>{if(active)setError(reason.message??'Words could not load.');});
    return ()=>{active=false;};
  },[endpoint,ownerId,item.contentVersion,readAt]);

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
      if(body.words){setSaved(body.words);readAt(body.words);if(action==='save')setForm(wordsForm(body.words));}
      setMessage(body.message??'Saved.');
      if(action!=='suggest'){
        window.dispatchEvent(new Event('voom:data-changed'));
        const latest=await fetch('/api/plan',{cache:'no-store'});
        const value=await latest.json();if(latest.ok&&value.snapshot)onChanged(value.snapshot);
      }
    }catch(reason){setError(failureText(reason, 'That request failed. Your saved words and edits are kept.'));}
    finally{setBusy(false);}
  },[baseVersion,endpoint,form,instruction,onChanged,ownerId,readAt,saved]);
  useEffect(()=>{
    if(protectedItem||!saved){onPrimaryAction?.(protectedItem?cardAction:null);return;}
    const action:PlanWordsPrimaryAction=dirty
      ?{label:busy?'Saving…':'Save words',disabled:busy||stale,onClick:()=>void run('save')}
      :!saved.reviewed
        ?{label:busy?'Checking…':'Confirm words only',disabled:busy||stale,onClick:()=>void run('review')}
        :cardAction;
    onPrimaryAction?.(action);
  },[baseVersion,busy,cardAction,dirty,form,onPrimaryAction,protectedItem,run,saved,stale]);
  async function reloadSaved() {
    setBusy(true);
    try {
      const response=await fetch(endpoint,{cache:'no-store',headers:{'X-VOOM-Owner':ownerId}});
      const body=await response.json();
      if(!response.ok||body.ownerId!==ownerId||!body.words)throw new Error(body.error??'Saved words could not load.');
      setSaved(body.words);setForm(wordsForm(body.words));readAt(body.words);setProposal(null);setError('');
    }catch(reason){setError(failureText(reason, 'Your typing is kept; retry loading the saved words.'));}
    finally{setBusy(false);}
  }
  /** A whole new idea for this same post. An answer lost on the way back is looked up, never asked for twice. */
  async function newIdea() {
    if(!saved||baseVersion===null)return;
    setWriting(true);setBusy(true);setError('');setMessage('');
    const read=async()=>{
      const response=await fetch(endpoint,{cache:'no-store',headers:{'X-VOOM-Owner':ownerId}});
      const body=await response.json();
      if(!response.ok||body.ownerId!==ownerId||!body.words)throw new Error(body.error??'Saved words could not load.');
      return body.words as PlanWords;
    };
    try{
      let done='Here is MARA’s new idea. The earlier one is in your Library. Nothing is approved or published.';
      let failure:unknown=null;
      try{
        const response=await fetch(`/api/plan/items/${encodeURIComponent(item.draftId)}/new-idea`,{method:'POST',headers:{'Content-Type':'application/json','X-VOOM-Owner':ownerId},body:JSON.stringify({version:baseVersion})});
        const body=await response.json();
        if(!response.ok||body.ownerId!==ownerId)throw new Error(body.error??'MARA could not finish a new idea.');
        done=body.message??done;
      }catch(reason){failure=reason;}
      const words=await read();
      if(failure&&words.version===baseVersion)throw failure;
      setSaved(words);setForm(wordsForm(words));readAt(words);setProposal(null);setInstruction('');setWordsOpen(true);setMessage(done);
      window.dispatchEvent(new Event('voom:data-changed'));
      const latest=await fetch('/api/plan',{cache:'no-store'});
      const value=await latest.json();if(latest.ok&&value.snapshot)onChanged(value.snapshot);
    }catch(reason){setError(failureText(reason,'MARA could not finish a new idea. Your post is kept; refresh to check it before trying again.'));}
    finally{setBusy(false);setWriting(false);}
  }
  if(protectedItem)return <li className="min-w-0 list-none space-y-4"><TimingNote notes={item.timingNotes}/><PlanCaption text={item.caption}/><ul><PlanItemCard preview item={item} mode={mode} timeZone={timeZone} onChanged={onChanged} onPrimaryAction={setCardAction}/></ul></li>;
  const confirmed=saved?.reviewed===true&&!dirty&&!stale;
  const picture=confirmed&&saved.imageSupported&&!saved.hasMedia&&!['queued','generating','processing'].includes(item.mediaStatus??'');
  return <li className="min-w-0 list-none space-y-4">
    <TimingNote notes={item.timingNotes}/>
    {!wordsOpen&&<PlanCaption text={form.caption}/>}
    {error&&<ErrorNote>{error}</ErrorNote>}
    {message&&<p role="status" className="text-sm text-text-2">{message}</p>}
    {picture&&<section className="rounded-[16px] border border-line p-4">
      <h3 className="font-semibold">Make the picture</h3>
      <p className="mt-1 text-sm text-text-2">One picture: {saved.credits} credits · {saved.remaining} remaining. Your caption stays as it is.</p>
      {!saved.entitled&&<p className="mt-2 text-sm">Your current plan does not include image generation. You can add your own image instead.</p>}
      <HoldButton className="mt-3" cost={saved.credits} busy={busy} busyLabel="Waiting for MARA…" disabled={busy||!canMakePlanPicture(saved,form,baseVersion??0)} onConfirm={()=>run('image')}>Make picture</HoldButton>
      {saved.entitled&&saved.remaining<saved.credits&&<DisabledReason className="mt-2">{`You have ${saved.remaining} credits left and this picture needs ${saved.credits}. Upload your own below, or see plans in Settings.`}</DisabledReason>}
      <p className="mt-2 text-sm text-text-2">Or upload your own below. Neither one approves the post.</p>
    </section>}
    {/* Existing platform editors retain approval, upload, scheduling and consent authority. */}
    {confirmed&&<ul><PlanItemCard preview hideImageGeneration={saved.imageSupported} item={item} mode={mode} timeZone={timeZone} onChanged={onChanged} onPrimaryAction={setCardAction}/></ul>}
    <details open={wordsOpen} onToggle={event=>{if(event.target===event.currentTarget)setWordsOpen(event.currentTarget.open);}} data-plan-words="" className="group min-w-0 rounded-[16px] border border-line px-4">
    <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand [&::-webkit-details-marker]:hidden"><span>{confirmed?'Change the words':'Review the words'}</span><Icon name="chevD" size={14} className="shrink-0 transition group-open:rotate-180"/></summary>
    <div className="pb-4">
    <p className="text-sm text-text-2">{saved?.reviewed&&!dirty&&!stale?'Words confirmed':'Words need your review'} · Final approval is separate.</p>
    {stale&&<p role="alert" className="mt-2 text-sm text-red">A newer version exists. Your typing is kept here; reload saved words before continuing.</p>}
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
    </fieldset>
    </div></details>
    {saved&&!saved.hasMedia&&(!item.mediaStatus||item.mediaStatus==='failed')&&!item.mediaSubmissionUncertain&&<section data-plan-new-idea="" className="rounded-[16px] border border-line p-4">
      <h3 className="font-semibold">Want something different?</h3>
      <p className="mt-1 text-sm text-text-2">MARA writes a completely new idea for this same day, time and channel. Your current one moves to the Library. No credits are used and nothing is approved or published.</p>
      <HoldButton className="mt-3" tone="paid-quiet" busy={writing} busyLabel="MARA is writing…" disabled={busy||dirty||stale} onConfirm={()=>newIdea()}>New idea from MARA</HoldButton>
      {dirty&&<DisabledReason className="mt-2">Save your edits, or reload the saved words, before asking for a new idea.</DisabledReason>}
    </section>}
  </li>;
}

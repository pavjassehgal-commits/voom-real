import assert from 'node:assert/strict';import test from 'node:test';import {editor} from './helpers/editor-harness.mjs';
const FILE='components/voom/modals/TikTokVideoUpload.tsx';
const response=(body,status=200)=>new Response(JSON.stringify(body),{status});
const attached={id:'video-1',asset:{displayName:'clip.mp4',mimeType:'video/mp4',previewUrl:'https://example.invalid/private.mp4'}};
const input=ui=>ui.all().find(n=>n.type==='input'&&n.props['aria-label']==='Upload TikTok video');
const pick=(ui,file)=>{input(ui).props.onChange({currentTarget:{files:[file],value:'clip.mp4'}});ui.render();};
const file=()=>new File([new Uint8Array([1,2,3])],'clip.mp4',{type:'video/mp4'});
test('TikTok upload UI saves exactly once while pending and only reports an attached private draft',async()=>{
 let release;const requests=[],values=[],busy=[];const ui=editor(FILE,{draftId:'video-1',disabled:false,onAttached:x=>values.push(x),onBusy:x=>busy.push(x)},(url,init)=>{requests.push({url,init});return new Promise(r=>release=r);});
 pick(ui,file());pick(ui,file());assert.equal(requests.length,1);assert.equal(requests[0].url,'/api/posts/video-1/asset');assert.equal(requests[0].init.method,'POST');assert.ok(requests[0].init.body instanceof FormData);assert.equal(input(ui).props.disabled,true);
 release(response({draft:attached}));await ui.settle();assert.deepEqual(values,[attached]);assert.deepEqual(busy,[true,false]);assert.match(ui.text(),/nothing was published/);ui.unmount();
});
for(const invalid of [new File(['x'],'clip.mov'),new File([new Uint8Array(4*1024*1024+1)],'large.mp4'),new File([],'empty.mp4')])test('TikTok upload rejects invalid selection '+invalid.name,()=>{let calls=0;const ui=editor(FILE,{draftId:'video-1',disabled:false,onAttached(){},onBusy(){}},async()=>{calls++;return response({});});pick(ui,invalid);assert.equal(calls,0);assert.match(ui.text(),/MP4 up to 4 MB/);ui.unmount();});
test('unknown upload outcome blocks another POST and recovers through owner-scoped draft GET',async()=>{
 const calls=[],values=[];const ui=editor(FILE,{draftId:'video-1',disabled:false,onAttached:x=>values.push(x),onBusy(){}},async(url,init={})=>{calls.push({url,init});if(init.method==='POST')throw Error('ambiguous network');return response({draft:attached});});
 pick(ui,file());await ui.settle();assert.equal(input(ui).props.disabled,true);pick(ui,file());assert.equal(calls.length,1);assert.match(ui.text(),/Check the saved draft/);
 await ui.all().find(n=>n.props.onClick&&ui.text(n)==='Check saved draft').props.onClick();await ui.settle();assert.equal(calls[1].url,'/api/social-drafts/video-1');assert.equal(calls[1].init.cache,'no-store');assert.deepEqual(values,[attached]);assert.equal(input(ui).props.disabled,false);ui.unmount();
});
test('a TikTok attachment refreshes media/version without discarding unsaved caption; reopen renders the preview',async()=>{
 const initial={id:'video-1',channel:'tiktok',kind:'tiktok_video',title:'Clip',caption:'Saved caption',description:'',script:[],status:'draft',scheduledAt:null,contentVersion:1,publishStateLabel:'Draft',asset:null};
 let stored=initial;const ui=editor('components/voom/modals/SocialEditorModal.tsx',{draftId:initial.id},async()=>response({draft:stored}));await ui.settle();ui.change('Caption','Typing during upload');stored={...initial,...attached,contentVersion:2};
 ui.all().find(n=>n.props.onAttached).props.onAttached(stored);ui.render();assert.equal(ui.field('Caption').props.value,'Typing during upload');assert.equal(ui.all().find(n=>n.type==='video').props.src,attached.asset.previewUrl);ui.unmount();
 const reopened=editor('components/voom/modals/SocialEditorModal.tsx',{draftId:initial.id},async()=>response({draft:stored}));await reopened.settle();assert.equal(reopened.all().find(n=>n.type==='video').props.controls,true);assert.equal(reopened.field('Caption').props.value,'Saved caption');reopened.unmount();
});

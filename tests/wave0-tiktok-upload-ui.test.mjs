import assert from 'node:assert/strict';import test from 'node:test';import {editor} from './helpers/editor-harness.mjs';
const response=(body,status=200)=>new Response(JSON.stringify(body),{status});
const attached={id:'video-1',asset:{displayName:'clip.mp4',mimeType:'video/mp4',previewUrl:'https://example.invalid/private.mp4'}};
test('a TikTok attachment refreshes media/version without discarding unsaved caption; reopen renders the preview',async()=>{
 const initial={id:'video-1',channel:'tiktok',kind:'tiktok_video',title:'Clip',caption:'Saved caption',description:'',script:[],status:'draft',scheduledAt:null,contentVersion:1,publishStateLabel:'Draft',asset:null};
 let stored=initial;const ui=editor('components/voom/modals/SocialEditorModal.tsx',{draftId:initial.id},async()=>response({draft:stored}));await ui.settle();ui.change('Caption','Typing during upload');stored={...initial,...attached,contentVersion:2};
 ui.all().find(n=>n.props.onAttached).props.onAttached(stored);ui.render();assert.equal(ui.field('Caption').props.value,'Typing during upload');assert.equal(ui.all().find(n=>n.props.src&&n.props.preload==='metadata').props.src,attached.asset.previewUrl);ui.unmount();
 const reopened=editor('components/voom/modals/SocialEditorModal.tsx',{draftId:initial.id},async()=>response({draft:stored}));await reopened.settle();assert.equal(reopened.all().find(n=>n.props.preload==='metadata').props.src,stored.asset.previewUrl,'the playable preview returns');assert.equal(reopened.field('Caption').props.value,'Saved caption');reopened.unmount();
});

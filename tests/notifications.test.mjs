import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html=fs.readFileSync(new URL('../lib/tracker.html',import.meta.url),'utf8');
const script=html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
function section(start,end){return script.slice(script.indexOf(start),script.indexOf(end,script.indexOf(start)));}
test('notification navigation waits for permission-checked task and selects Management for closed tasks',async()=>{
 const id='10000000-0000-4000-8000-000000000001';const calls=[];
 const context={URL,location:{href:'https://taskflow.test/?task='+id},trackerApi:async p=>{calls.push(p);return{data:{id,status:'closed'}};},renderNav(){},async renderTab(){calls.push('render');},document:{getElementById(){return null;}},showError(message){throw Error(message);},syncNotifications(){}};
 vm.createContext(context);vm.runInContext(`let currentUser={id:'manager',role:'admin'},currentTab='tasks',viewingUserId,assignmentFilter='self',updateRecencyFilter='previous',statusTileFilter='open',expandedTaskId,editingTaskId;${section('async function openPendingTask(){',"window.addEventListener('focus'")}`,context);
 await vm.runInContext('openPendingTask()',context);
 assert.equal(vm.runInContext('expandedTaskId',context),id);assert.equal(vm.runInContext('currentTab',context),'management');assert.equal(vm.runInContext('assignmentFilter',context),'all');assert.equal(vm.runInContext('updateRecencyFilter',context),'all');assert.equal(calls[0].filters[0].v,id);assert.equal(calls[1],'render');
});
test('permission granted re-registers existing device for the current user without another prompt',async()=>{
 let subscribed=0,saved;const sub={toJSON:()=>({endpoint:'https://fcm.googleapis.com/example'})};
 const context={pushRegistration:{pushManager:{getSubscription:async()=>sub,subscribe:async()=>{subscribed++;}}},trackerApi:async p=>{saved=p;return{};}};
 vm.createContext(context);vm.runInContext(section('async function registerPushDevice(){','async function togglePushNotifications(){'),context);await context.registerPushDevice();assert.equal(subscribed,0);assert.equal(saved.action,'push_subscribe');
});
test('device alert navigation rejects outside origins and preserves task deep links',()=>{
 const context={self:{location:{origin:'https://taskflow.test'},addEventListener(){}}};vm.createContext(context);vm.runInContext(fs.readFileSync(new URL('../public/service-worker.js',import.meta.url),'utf8'),Object.assign(context,{URL}));assert.equal(context.safeTaskUrl('https://evil.test/'),' /'.trim());assert.equal(context.safeTaskUrl('/?task=abc'),'/?task=abc');
});
test('history API scopes both reads and read-state changes to authenticated recipient',()=>{
 const source=fs.readFileSync(new URL('../supabase/functions/taskflow-password-api/index.ts',import.meta.url),'utf8');
 for(const action of ['notifications','notification_read']){const block=source.slice(source.indexOf(`if(body.action==='${action}')`));assert.match(block.slice(0,block.indexOf('\n  }')),/eq\('recipient_id',user.id\)/);}
});
test('incoming unread notifications trigger browser notifications once without spamming initial history',async()=>{
 const shown=[];
 const store=new Map();
 let batch=[{id:'old-1',event_id:'ev-1',task_id:'task-1',title_text:'Old alert',body_text:'Already there',read_at:null}];
 function FakeNotification(title,opts){shown.push({title,opts});}
 FakeNotification.permission='granted';
 const badge={textContent:'0'};
 const btn={setAttribute(){}};
 const context={
  Notification:FakeNotification,
  localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,String(v))},
  document:{getElementById:id=>id==='notificationBadge'?badge:id==='notificationCenterBtn'?btn:null},
  trackerApi:async()=>({data:{items:batch,unread:batch.filter(n=>!n.read_at).length}}),
  encodeURIComponent,
  Date,
  Set,
 };
 vm.createContext(context);
 vm.runInContext(`let currentUser={id:'u1',role:'member'},pushRegistration=null;
${section('function browserAlertsStorageKey(){','async function initPushNotifications(){')}
${section('let notificationTimer=null','function openNotificationCenter(){')}
${section('function oneLineNotification(value){','function renderNotificationCenter(){')}`,context);
 await vm.runInContext('syncNotifications()',context);
 assert.equal(shown.length,0);
 batch=[{id:'new-2',event_id:'ev-2',task_id:'task-2',title_text:'Nevada assigned: Printer check',body_text:'Assigned to you',read_at:null},...batch];
 await vm.runInContext('syncNotifications()',context);
 assert.equal(shown.length,1);
 assert.equal(shown[0].title,'Nevada assigned: Printer check');
 assert.equal(shown[0].opts.body,'Assigned to you');
 await vm.runInContext('syncNotifications()',context);
 assert.equal(shown.length,1);
 vm.runInContext('setBrowserAlertsEnabled(false)',context);
 batch=[{id:'new-3',event_id:'ev-3',task_id:'task-3',title_text:'Paused alert',body_text:'Should not pop up',read_at:null},...batch];
 await vm.runInContext('syncNotifications()',context);
 assert.equal(shown.length,1);
});


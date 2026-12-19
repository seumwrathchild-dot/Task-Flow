self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
function safeTaskUrl(value){try{const u=new URL(value||'/',self.location.origin);return u.origin===self.location.origin?u.pathname+u.search:'/';}catch{return '/';}}
self.addEventListener('push',event=>{
 let data={};try{data=event.data?.json()||{};}catch{}
 event.waitUntil((async()=>{
  await self.registration.showNotification(String(data.title||'TaskFlow update'),{body:String(data.body||'A task you follow has changed.'),icon:'/icons/taskflow-192.png',badge:'/icons/taskflow-192.png',tag:String(data.tag||'taskflow-update'),data:{url:safeTaskUrl(data.url)}});
  const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true});clients.forEach(client=>client.postMessage({type:'TASKFLOW_NOTIFICATION'}));
 })());
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 event.waitUntil((async()=>{
  const url=safeTaskUrl(event.notification.data?.url);
  const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  for(const client of windows)if(new URL(client.url).origin===self.location.origin){await client.focus();client.postMessage({type:'TASKFLOW_OPEN_TASK',url});return;}
  await self.clients.openWindow(url);
 })());
});

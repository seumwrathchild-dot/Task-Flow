// @ts-nocheck
import {createClient} from 'npm:@supabase/supabase-js@2.57.0';
import {AccessError,isUuid,canAccessTask,requireAdmin,taskPatch,pushEndpointAllowed} from './policy.mjs';
import {reportArguments} from './report-policy.mjs';

const url=Deno.env.get('SUPABASE_URL')||'';
const secretKeys=JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS')||'{}');
const admin=createClient(url,secretKeys.default||Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'',{auth:{persistSession:false,autoRefreshToken:false}});
const PROFILE_FIELDS='id,name,login_id,role,created_at';
const TASK_FIELDS='id,code,name,assigned_to,created_by,status,created_at,completed_at,deadline,assignees,closed_at,details,hashtags,management_assigned';
const UPDATE_FIELDS='id,task_id,note,entry_date,created_by,created_at,attachment_url,attachment_name,grid_data,kind';
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Dhaka',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
async function hash(s){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),v=>v.toString(16).padStart(2,'0')).join('');}
function same(a,b){if(a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;}
async function result(query){const {data,error}=await query;if(error)throw new AccessError(error.code==='23505'?'That Login ID is already in use. Please use a unique ID.':error.message,400);return data;}
const uuid=v=>{if(!isUuid(v))throw new AccessError('Invalid record ID.',400);return v;};
async function taskFor(user,id){const task=await result(admin.from('tt_tasks').select(TASK_FIELDS).eq('id',uuid(id)).maybeSingle());if(!canAccessTask(user,task))throw new AccessError('Task not found or access denied.',404);return task;}
function safeProfile(p){return {id:p.id,name:p.name,role:p.role,login_id:p.login_id};}
async function createLogin(body){
 const loginId=String(body.login_id||'').trim(),password=String(body.password||'');
 if(!loginId||loginId.length>100||!password||password.length>1024)throw new AccessError('Enter your Login ID and password.',400);
 const permitted=await result(admin.rpc('tt_tracker_allow_login',{p_site_id:body.site_id,p_account_hash:await hash(loginId.toLowerCase()),p_ip_hash:await hash(String(body.client_ip||'unknown').slice(0,100))}));
 if(!permitted)throw new AccessError('Too many sign-in attempts. Please try again in 15 minutes.',429);
 const before=await result(admin.from('tt_profiles').select('id,auth_version').eq('login_id',loginId).maybeSingle());
 const verified=await result(admin.rpc('tt_verify_login',{p_login_id:loginId,p_password:password}));
 const found=Array.isArray(verified)?verified[0]:null;
 if(!found?.id)throw new AccessError('Incorrect Login ID or password.',401);
 const profile=await result(admin.from('tt_profiles').select(PROFILE_FIELDS+',auth_version').eq('id',found.id).single());
 if(!before||before.id!==profile.id||String(before.auth_version)!==String(profile.auth_version))throw new AccessError('Your password changed. Please sign in again.',401);
 const token=Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('');
 const expires=new Date(Date.now()+12*60*60*1000).toISOString();
 await result(admin.from('tt_tracker_sessions').delete().lt('expires_at',new Date().toISOString()));
 await result(admin.from('tt_tracker_sessions').insert({token_hash:await hash(token),site_id:body.site_id,profile_id:profile.id,auth_version:profile.auth_version,expires_at:expires}));
 return {profile:safeProfile(profile),session_token:token,expires_at:expires};
}
async function actorFor(body){
 const token=body.session_token;
 if(typeof token!=='string'||!/^[0-9a-f]{64}$/.test(token))throw new AccessError('Sign in with your tracker Login ID and password.',401);
 const session=await result(admin.from('tt_tracker_sessions').select('profile_id,auth_version').eq('token_hash',await hash(token)).eq('site_id',body.site_id).gt('expires_at',new Date().toISOString()).maybeSingle());
 if(!session)throw new AccessError('Your session has expired. Please sign in again.',401);
 const profile=await result(admin.from('tt_profiles').select(PROFILE_FIELDS+',auth_version').eq('id',session.profile_id).maybeSingle());
 if(!profile||String(profile.auth_version)!==String(session.auth_version))throw new AccessError('Your session has expired. Please sign in again.',401);
 return safeProfile(profile);
}
function applyFilters(q,filters,table){
 if(!Array.isArray(filters)||filters.length>10)throw new AccessError('Invalid filter.',400);
 const fields=table==='tt_task_updates'?['id','task_id']:table==='tt_tasks'?['id','status','assignees','assigned_to']:['id'];
 for(const f of filters){
  if(!fields.includes(f.c)||!['eq','in','contains'].includes(f.op))throw new AccessError('Unsupported filter.',400);
  if(f.op==='eq'){if(f.c!=='status')uuid(f.v);else if(!['open','in_progress','completed','closed','management_complete'].includes(f.v))throw new AccessError('Invalid status.',400);q=q.eq(f.c,f.v);}
  else {if(!Array.isArray(f.v)||f.v.length>1000)throw new AccessError('Invalid filter list.',400);for(const v of f.v)if(f.c==='status'){if(!['open','in_progress','completed','closed','management_complete'].includes(v))throw new AccessError('Invalid status.',400);}else uuid(v);if(f.op==='contains'&&f.c!=='assignees')throw new AccessError('Unsupported filter.',400);q=f.op==='in'?q.in(f.c,f.v):q.contains(f.c,f.v);}
 }
 return q;
}
async function selectRows(body,user){
 const {table}=body;
 if(!['tt_profiles','tt_tasks','tt_task_updates'].includes(table))throw new AccessError('Unsupported table.',400);
 let q=admin.from(table).select(table==='tt_profiles'?PROFILE_FIELDS:table==='tt_tasks'?TASK_FIELDS:UPDATE_FIELDS);
 if(table==='tt_tasks'&&user.role!=='admin')q=q.or(`assigned_to.eq.${user.id},assignees.cs.{${user.id}}`);
 if(table==='tt_task_updates'&&user.role!=='admin'){
  const tasks=await result(admin.from('tt_tasks').select('id').or(`assigned_to.eq.${user.id},assignees.cs.{${user.id}}`));
  if(!tasks?.length)return body.single?null:[];
  q=q.in('task_id',tasks.map(t=>t.id));
 }
 q=applyFilters(q,body.filters||[],table);
 const allowedOrder=table==='tt_profiles'?['role','name']:['created_at','entry_date','deadline','name'];
 for(const o of (body.orders||[]).slice(0,3)){if(!allowedOrder.includes(o.c))throw new AccessError('Unsupported sort.',400);q=q.order(o.c,{ascending:o.asc!==false});}
 if(table==='tt_task_updates')q=q.order('created_at',{ascending:false}).order('id',{ascending:false});
 let rows=await result(q.limit(Math.min(Number(body.limit)||1000,2000)));
 if(table==='tt_profiles'){
  rows=rows.map(p=>({...p,login_id:user.role==='admin'||p.id===user.id?p.login_id:''}));
 }
 if(table==='tt_tasks'){
  // Only IDs from the permission-checked task query can reach the summary RPC.
  const [names,recency]=await Promise.all([
   result(admin.from('tt_profiles').select('id,name')),
   rows.length?result(admin.rpc('tt_task_update_recency',{p_task_ids:rows.map(t=>t.id)})):Promise.resolve([])
  ]);
  const lastUpdateById=new Map(recency.map(r=>[r.task_id,r.last_update_at]));
  rows=rows.map(t=>({...t,assignee:names.find(p=>p.id===t.assigned_to)||null,last_update_at:lastUpdateById.get(t.id)||null}));
 }
 if(table==='tt_task_updates')rows=rows.map(u=>({...u,attachment_url:u.attachment_url?`/api/attachment?id=${u.id}`:null}));
 if(body.single)return rows[0]||null;
 return rows;
}
function recordId(body){const f=body.filters||[];if(f.length!==1||f[0].op!=='eq'||f[0].c!=='id')throw new AccessError('Select exactly one record.',400);return uuid(f[0].v);}
async function checkedAssignees(ids){if(!Array.isArray(ids)||!ids.length||ids.length>100)throw new AccessError('Select at least one assignee.',400);ids=[...new Set(ids.map(uuid))];const found=await result(admin.from('tt_profiles').select('id').in('id',ids));if(found.length!==ids.length)throw new AccessError('An assignee no longer exists.',400);return ids;}
function attachmentPath(value){
 if(!value)return null;
 try {const u=new URL(value);if(u.origin!==url)throw new Error();const match=u.pathname.match(/^\/storage\/v1\/object\/(?:public|sign)\/tt-attachments\/(.+)$/);if(!match)throw new Error();const path=decodeURIComponent(match[1]);if(path.includes('..'))throw new Error();return path;}catch{throw new AccessError('Invalid attachment reference.',400);}
}
function updateValues(input,taskId,user,isNew){
 const allowed=['note','entry_date','kind','grid_data','attachment_url','attachment_name'];
 if(Object.keys(input).some(k=>!allowed.includes(k)))throw new AccessError('Unsupported update field.',400);
 const patch={...input,last_changed_by:user.id};
 if('note'in patch&&(typeof patch.note!=='string'||!patch.note.trim()||patch.note.length>20000))throw new AccessError('Enter an update of up to 20,000 characters.',400);
 if('entry_date'in patch&&!/^\d{4}-\d{2}-\d{2}$/.test(patch.entry_date))throw new AccessError('Choose a valid update date.',400);
 if(patch.kind&&!['line','grid'].includes(patch.kind))throw new AccessError('Invalid update type.',400);
 if(patch.grid_data&&(!Array.isArray(patch.grid_data)||JSON.stringify(patch.grid_data).length>1000000))throw new AccessError('Grid is too large.',400);
 if(patch.attachment_url){const path=attachmentPath(patch.attachment_url);if(!path.startsWith(taskId+'/'))throw new AccessError('Attachment belongs to a different task.',400);}
 if(patch.attachment_name)patch.attachment_name=String(patch.attachment_name).slice(0,250);
 if(isNew){patch.task_id=taskId;patch.created_by=user.id;patch.entry_date||=today();patch.kind||='line';}
 return patch;
}
async function mutation(body,user){
 const {table,op}=body;const input=body.values||{};
 if(!input||Array.isArray(input)||typeof input!=='object')throw new AccessError('Invalid values.',400);
 if(table==='tt_tasks'){
  if(op==='insert'){
   const ids=user.role==='admin'?await checkedAssignees(input.assignees):[user.id];
   const clean=taskPatch(user,{assigned_to:user.id,assignees:[user.id],status:'open'},{name:input.name,details:input.details||null,deadline:input.deadline||null,...(input.hashtags===undefined?{}:{hashtags:input.hashtags})});
   return await result(admin.from(table).insert({...clean,code:'TSK-'+crypto.randomUUID().slice(0,8).toUpperCase(),assigned_to:ids[0],assignees:ids,created_by:user.id,last_changed_by:user.id,management_assigned:user.role==='admin',status:'open'}).select(TASK_FIELDS));
  }
  const id=recordId(body),task=await taskFor(user,id);
  if(op==='delete'){requireAdmin(user);await result(admin.from(table).update({last_changed_by:user.id}).eq('id',id));return await result(admin.from(table).delete().eq('id',id).select('id'));}
  const patch={...taskPatch(user,task,input),last_changed_by:user.id};
  if('assignees'in patch){patch.assignees=await checkedAssignees(patch.assignees);patch.assigned_to=patch.assignees[0];patch.management_assigned=true;}
  else if('assigned_to'in patch)throw new AccessError('Use the assignee list.',400);
  const changed=await result(admin.from(table).update(patch).eq('id',id).eq('status',task.status).select(TASK_FIELDS));
  if(!changed.length)throw new AccessError('Task changed while you were editing. Refresh and try again.',409);
  return changed;
 }
 if(table==='tt_task_updates'){
  if(op==='insert'){
   const task=await taskFor(user,uuid(input.task_id));
   if(['closed','management_complete'].includes(task.status)&&user.role!=='admin')throw new AccessError('Management has completed this task.');
   const {task_id,created_by,...values}=input;
   return await result(admin.from(table).insert(updateValues(values,task.id,user,true)).select('id'));
  }
  const id=recordId(body),old=await result(admin.from(table).select('id,task_id,created_by').eq('id',id).maybeSingle());
  if(!old)throw new AccessError('Update not found.',404);
  const task=await taskFor(user,old.task_id);
  if(user.role!=='admin'&&(old.created_by!==user.id||['closed','management_complete'].includes(task.status)))throw new AccessError('Only the author or management can change this update.');
  if(op==='delete')await result(admin.from(table).update({last_changed_by:user.id}).eq('id',id));
  return op==='delete'?await result(admin.from(table).delete().eq('id',id).select('id')):await result(admin.from(table).update(updateValues(input,old.task_id,user,false)).eq('id',id).select('id'));
 }
 if(table==='tt_profiles'){
  requireAdmin(user);const id=recordId(body);
  if(op==='delete'){
   if(id===user.id)throw new AccessError('You cannot remove your own account.',400);
   const assigned=await result(admin.from('tt_tasks').select('id').or(`assigned_to.eq.${id},assignees.cs.{${id}}`).limit(1));
   if(assigned.length)throw new AccessError('Reassign this member’s tasks before removing them.',400);
   return await result(admin.from(table).delete().eq('id',id).select('id'));
  }
  if(op!=='update'||Object.keys(input).some(k=>!['name','login_id','role'].includes(k)))throw new AccessError('Unsupported member change.',400);
  if(id===user.id&&input.role&&input.role!=='admin')throw new AccessError('You cannot remove your own management access.',400);
  if(input.role&&!['admin','member'].includes(input.role))throw new AccessError('Invalid member role.',400);
  if(input.name!==undefined&&(!String(input.name).trim()||String(input.name).length>200))throw new AccessError('Enter a valid member name.',400);
  if(input.login_id!==undefined&&(!String(input.login_id).trim()||String(input.login_id).length>100))throw new AccessError('Enter a valid member ID.',400);
  return await result(admin.from(table).update(input).eq('id',id).select(PROFILE_FIELDS));
 }
 throw new AccessError('Unsupported operation.',400);
}
async function rpc(body,user){
 requireAdmin(user);const p=body.args||{};
 if(body.fn==='sites_complete_task')throw new AccessError('Use the Management panel to review completed tasks.',400);
 if(body.fn==='bulk_close_tasks'){
  if(!Array.isArray(p.task_ids)||!p.task_ids.length||p.task_ids.length>200)throw new AccessError('Select between 1 and 200 completed tasks.',400);
  const ids=[...new Set(p.task_ids.map(uuid))];
  return await result(admin.rpc('tt_bulk_close_tasks',{p_task_ids:ids,p_actor:user.id,p_remarks:String(p.remarks||'').slice(0,10000)}));
 }
 if(body.fn==='review_task'){
  await taskFor(user,p.task_id);
  if(!['close','reassign'].includes(p.decision))throw new AccessError('Invalid review action.',400);
  const ids=p.decision==='reassign'?await checkedAssignees(p.assignees):null;
  return await result(admin.rpc('tt_review_task',{p_task_id:uuid(p.task_id),p_actor:user.id,p_reassign:p.decision==='reassign',p_assignees:ids,p_remarks:String(p.remarks||'').slice(0,10000)}));
 }
 if(body.fn==='tracker_add_member'){
  const name=String(p.p_name||'').trim(),login=String(p.p_login_id||'').trim(),password=String(p.p_password||'');
  if(!name||name.length>200||!login||login.length>100)throw new AccessError('Enter a valid name and Login ID.',400);
  if(password.length<8||new TextEncoder().encode(password).length>72)throw new AccessError('Use at least 8 characters and at most 72 bytes for the password.',400);
  if(!['admin','member'].includes(p.p_role))throw new AccessError('Invalid member role.',400);
  const id=await result(admin.rpc('tt_add_member',{p_name:name,p_login_id:login,p_password:password,p_role:p.p_role}));
  return {id};
 }
 if(body.fn==='tracker_reset_password'){
  const id=uuid(p.p_profile_id),password=String(p.p_new_password||'');
  if(password.length<8||new TextEncoder().encode(password).length>72)throw new AccessError('Use at least 8 characters and at most 72 bytes for the password.',400);
  await result(admin.rpc('tt_reset_password',{p_profile_id:id,p_new_password:password}));
  return {ok:true,sign_in_again:id===user.id};
 }
 throw new AccessError('Unsupported management action.',400);
}
Deno.serve(async req=>{
 if(req.method!=='POST')return json({error:{message:'POST required.'}},405);
 try{
  if(Number(req.headers.get('content-length')||0)>12000000)throw new AccessError('Request is too large.',413);
  const body=await req.json();
  if(typeof body.site_id!=='string'||body.site_id.length>100)throw new AccessError('Site configuration missing.',401);
  const config=await result(admin.from('tt_sites_config').select('gateway_hash').eq('site_id',body.site_id).maybeSingle());
  const supplied=req.headers.get('x-taskflow-gateway')||'';
  if(!config||!supplied||!same(await hash(supplied),config.gateway_hash))throw new AccessError('Unauthorized gateway.',401);
  if(body.action==='login')return json({data:await createLogin(body),error:null});
  if(body.action==='logout'){if(typeof body.session_token==='string'&&/^[0-9a-f]{64}$/.test(body.session_token))await result(admin.from('tt_tracker_sessions').delete().eq('token_hash',await hash(body.session_token)).eq('site_id',body.site_id));return json({data:{ok:true},error:null});}
  const user=await actorFor(body);
  if(body.action==='bootstrap')return json({data:user,error:null});
  if(body.action==='report')return json({data:await result(admin.rpc('tt_download_report',reportArguments(body,user))),error:null});
  if(body.action==='notification_settings'){
   requireAdmin(user);
   const templates=await result(admin.from('tt_notification_templates').select('*').order('event_type'));
   const history=await result(admin.from('tt_notification_template_audit').select('id,event_type,actor_name,action,created_at,title_template,body_template').order('created_at',{ascending:false}).limit(30));
   return json({data:{templates,history},error:null});
  }
  if(body.action==='notification_settings_save'){
   requireAdmin(user);
   if(typeof body.event_type!=='string'||typeof body.title_template!=='string'||typeof body.body_template!=='string'||!Number.isInteger(body.revision)||typeof body.reset!=='boolean')throw new AccessError('Invalid notification settings.',400);
   const saved=await result(admin.rpc('tt_save_notification_template',{p_actor:user.id,p_event:body.event_type,p_title:body.title_template,p_body:body.body_template,p_revision:body.revision,p_reset:body.reset}));
   return json({data:saved,error:null});
  }

  if(body.action==='notifications'){
   let q=admin.from('tt_notifications').select('*').eq('recipient_id',user.id).order('created_at',{ascending:false}).order('id',{ascending:false});
   if(body.before){if(!/^\d{4}-\d{2}-\d{2}T[0-9:.]+[+Z0-9:-]*$/.test(body.before.created_at))throw new AccessError('Invalid history cursor.',400);uuid(body.before.id);q=q.or(`created_at.lt.${body.before.created_at},and(created_at.eq.${body.before.created_at},id.lt.${body.before.id})`);}
   const rows=await result(q.limit(100));
   const count=await admin.from('tt_notifications').select('id',{count:'exact',head:true}).eq('recipient_id',user.id).is('read_at',null);
   if(count.error)throw new Error('Notification count unavailable');
   return json({data:{items:rows,unread:count.count||0},error:null});
  }
  if(body.action==='notification_read'){
   let q=admin.from('tt_notifications').update({read_at:body.unread?null:new Date().toISOString()}).eq('recipient_id',user.id);
   if(body.id)q=q.eq('id',uuid(body.id));else if(body.event_id)q=q.eq('event_id',uuid(body.event_id));else if(body.through)q=q.lte('created_at',String(body.through));else throw new AccessError('Select a notification.',400);
   await result(q);return json({data:{ok:true},error:null});
  }

  if(body.action==='query'){
   if(!['select','insert','update','delete'].includes(body.op))throw new AccessError('Unsupported operation.',400);
   return json({data:body.op==='select'?await selectRows(body,user):await mutation(body,user),error:null});
  }
  if(body.action==='rpc')return json({data:await rpc(body,user),error:null});
  if(body.action==='upload'){
   const task=await taskFor(user,uuid(body.task_id));if(['closed','management_complete'].includes(task.status)&&user.role!=='admin')throw new AccessError('Management has completed this task.');
   if(typeof body.base64!=='string'||body.base64.length>11200000)throw new AccessError('Attachments must be 8 MB or smaller.',400);
   const bytes=Uint8Array.from(atob(body.base64),c=>c.charCodeAt(0));if(bytes.length>8*1024*1024)throw new AccessError('Attachment is too large.',400);
   const name=String(body.name||'attachment').replace(/[^\p{L}\p{N}._ -]/gu,'_').slice(0,160)||'attachment';
   const path=`${task.id}/${crypto.randomUUID()}-${name}`;
   await result(admin.storage.from('tt-attachments').upload(path,bytes,{contentType:String(body.type||'application/octet-stream').slice(0,100),upsert:false}));
   return json({data:{url:`${url}/storage/v1/object/public/tt-attachments/${encodeURI(path)}`,name},error:null});
  }
  if(body.action==='attachment'){
   const update=await result(admin.from('tt_task_updates').select('task_id,attachment_url').eq('id',uuid(body.id)).maybeSingle());
   if(!update?.attachment_url)throw new AccessError('Attachment not found.',404);
   await taskFor(user,update.task_id);
   const signed=await result(admin.storage.from('tt-attachments').createSignedUrl(attachmentPath(update.attachment_url),300));
   return json({data:{url:signed.signedUrl},error:null});
  }
  if(body.action==='push_subscribe'){
   const sub=body.subscription;
   if(!pushEndpointAllowed(sub?.endpoint)||typeof sub?.keys?.p256dh!=='string'||typeof sub?.keys?.auth!=='string'||sub.keys.p256dh.length>200||sub.keys.auth.length>100)throw new AccessError('Invalid push subscription.',400);
   await result(admin.from('tt_push_subscriptions').upsert({endpoint:sub.endpoint,user_id:user.id,subscription:sub,updated_at:new Date().toISOString()},{onConflict:'endpoint'}));
   return json({data:{ok:true},error:null});
  }
  if(body.action==='push_unsubscribe'){
   await result(admin.from('tt_push_subscriptions').delete().eq('endpoint',String(body.endpoint||'')).eq('user_id',user.id));
   return json({data:{ok:true},error:null});
  }
  throw new AccessError('Unsupported action.',400);
 }catch(e){const status=e instanceof AccessError?e.status:500;if(status===500)console.error('TaskFlow gateway request failed',e?.message);return json({data:null,error:{message:status===500?'The tracker could not complete this request. Please try again.':e.message}},status);}
});


// Isolated preview data. The production build removes this development branch.
import {reportArguments} from '../supabase/functions/taskflow-password-api/report-policy.mjs';
const manager='00000000-0000-4000-8000-000000000001';
const member='00000000-0000-4000-8000-000000000002';
const members:Record<string,any>[]=[{id:manager,name:'Seum',login_id:'preview.admin',role:'admin'},{id:member,name:'Service team',login_id:'preview.member',role:'member'}];
const sessions=new Map<string,Record<string,any>>();
let tasks: Record<string,any>[]=[
 {id:'10000000-0000-4000-8000-000000000001',code:'TSK-1042',name:'Review field service backlog',details:'Confirm the service plan and assign follow-up actions.',status:'in_progress',assigned_to:member,assignees:[member],created_at:'2026-10-16T09:00:00Z',deadline:'2026-10-22'},
 {id:'10000000-0000-4000-8000-000000000002',code:'TSK-1043',name:'Approve spare parts buffer plan',details:'Team review complete. Awaiting management approval.',status:'closed',assigned_to:member,assignees:[member],created_at:'2026-10-15T09:00:00Z',deadline:'2026-10-20'},
 {id:'10000000-0000-4000-8000-000000000003',code:'TSK-1044',name:'Prepare the weekly service report',details:'Consolidate service point updates.',status:'open',assigned_to:manager,assignees:[manager,member],created_at:'2026-10-17T09:00:00Z',deadline:null},
];
let updates:Record<string,any>[]=[{id:'20000000-0000-4000-8000-000000000001',task_id:tasks[0].id,note:'Service points have submitted their latest updates.',entry_date:'2026-10-17',created_at:'2026-10-17T09:00:00Z',kind:'line',created_by:member}];
type Payload=Record<string,any>;
export function previewResponse(p:Payload):Response {
 let data:unknown=null;
 if(p.action==='login'){
  const profile=members.find(m=>m.login_id===p.login_id);
  if(!profile||p.password!=='preview-pass')return Response.json({data:null,error:{message:'Incorrect Login ID or password.'}},{status:401});
  const token=Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');sessions.set(token,profile);
  return Response.json({data:{profile,session_token:token},error:null});
 }
 if(p.action==='logout'){sessions.delete(p.session_token);return Response.json({data:{ok:true},error:null});}
 const profile=sessions.get(p.session_token);
 if(!profile)return Response.json({data:null,error:{message:'Sign in with your tracker Login ID and password.'}},{status:401});
 if(p.action==='bootstrap')data=profile;
 else if(p.action==='notifications')data={items:[],unread:0};
 else if(p.action==='report'){
  try{
   const args=reportArguments(p,profile),asOf=args.p_as_of||new Date().toISOString(),start=Date.parse(p.from+'T00:00:00+06:00'),end=Date.parse(p.to+'T00:00:00+06:00')+86400000;
   const assigned=(t:Payload)=>(t.assignees||[t.assigned_to]).map((id:string)=>members.find(m=>m.id===id)?.name||'Unassigned').join(', ');
   const activity=tasks.map((t,i)=>({id:'preview-task-'+i,task_id:t.id,task_code:t.code,task_name:t.name,assigned_names:assigned(t),event_type:'task_created',actor_name:'Seum',created_at:t.created_at,update_text:t.details,source_kind:'saved_record'}));
   activity.push({id:'preview-update',task_id:tasks[0].id,task_code:tasks[0].code,task_name:tasks[0].name,assigned_names:assigned(tasks[0]),event_type:'comment_insert',actor_name:'Service team',created_at:new Date(Date.now()-86400000).toISOString(),update_text:'Service points have submitted their latest updates.\nNext: confirm the follow-up schedule.',source_kind:'live'});
   const beforeEnd=activity.filter(a=>Date.parse(a.created_at)<end&&a.created_at<=asOf),inRange=beforeEnd.filter(a=>Date.parse(a.created_at)>=start);
   const rows=p.kind==='activity'?inRange.sort((a,b)=>b.created_at.localeCompare(a.created_at)):tasks.filter(t=>Date.parse(t.created_at)<end&&t.created_at<=asOf&&(p.include_closed!==false||!['closed','management_complete'].includes(t.status))&&!inRange.some(a=>a.task_id===t.id)).map(t=>({task_id:t.id,task_code:t.code,task_name:t.name,assigned_names:assigned(t),created_at:t.created_at,last_update_at:beforeEnd.filter(a=>a.task_id===t.id&&a.event_type!=='task_created').sort((a,b)=>b.created_at.localeCompare(a.created_at))[0]?.created_at||null}));
   data={rows:rows.slice(args.p_offset,args.p_offset+args.p_limit),total:rows.length,as_of:asOf,from:p.from,to:p.to,kind:p.kind,tracking_started_at:new Date().toISOString(),history_note:'Preview uses isolated sample tasks.'};
  }catch(error:any){return Response.json({data:null,error:{message:error.message}},{status:error.status||400});}
 }
 else if(p.action==='query'){
  const source=p.table==='tt_profiles'?members:p.table==='tt_tasks'?tasks:updates;
  let rows=source.filter(row=>(p.filters||[]).every((f:Payload)=>f.op==='eq'?row[f.c]===f.v:f.op==='in'?f.v.includes(row[f.c]):(row[f.c]||[]).some((v:string)=>f.v.includes(v))));
  if(p.op==='insert'){const row={...p.values,id:crypto.randomUUID(),created_at:new Date().toISOString(),entry_date:p.values.entry_date||'2026-10-17'};source.push(row);rows=[row];}
  if(p.op==='update')rows.forEach(row=>Object.assign(row,p.values));
  if(p.op==='delete'){if(p.table==='tt_tasks')tasks=tasks.filter(row=>!rows.includes(row));else updates=updates.filter(row=>!rows.includes(row));}
  const projected=rows.map(row=>({...row,...(p.table==='tt_tasks'?{assignee:members.find(m=>m.id===row.assigned_to),last_update_at:updates.filter(u=>u.task_id===row.id).map(u=>u.updated_at||u.created_at).sort().at(-1)||null}:{})}));
  data=p.single?projected[0]||null:projected.slice(0,p.limit||1000);
 }else if(p.action==='rpc'&&p.fn==='sites_complete_task'){
  const task=tasks.find(t=>t.id===p.args.task_id);if(task)Object.assign(task,{status:'management_complete',closed_at:new Date().toISOString()});data=task;
 }else return Response.json({data:null,error:{message:'This operation is unavailable in the isolated screen test.'}},{status:400});
 return Response.json({data,error:null});
}

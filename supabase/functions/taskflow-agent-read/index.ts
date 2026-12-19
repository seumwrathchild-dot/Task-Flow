import {createClient} from 'npm:@supabase/supabase-js@2.57.0';
import {validate} from './scope.mjs';

const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}');
const admin = createClient(Deno.env.get('SUPABASE_URL') || '', keys.default || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '', {auth:{persistSession:false,autoRefreshToken:false}});
const allowedSite = 'appgprj_6ad33eec580481919a4cca2ff2400c37';
const ownerLogin = 'NEVADA';
const pageSize = 25;
const fields='id,code,name,status,deadline,created_at,hashtags,assigned_to,assignees';
const headers = {'Cache-Control':'no-store'};
const hash = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))), x=>x.toString(16).padStart(2,'0')).join('');
function same(a: string,b: string) { if(a.length!==b.length)return false; let d=0; for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i); return d===0; }
const reply=(data:unknown,status=200)=>Response.json(data,{status,headers});
const fail=(status:number,message?:string)=>reply({error:message??(status===401?'Unauthorized':'TaskFlow unavailable')},status);
const visibleNote=(u:any)=>({date:u.entry_date,kind:u.kind,text:!u.kind||u.kind==='line'?String(u.note??'').slice(0,1000):null});
async function notes(id:string,limit:number) {
  const {data,error}=await admin.from('tt_task_updates').select('note,entry_date,kind').eq('task_id',id).order('entry_date',{ascending:false}).order('created_at',{ascending:false}).order('id',{ascending:false}).limit(limit);
  if(error) throw Error('Update lookup failed');
  return (data||[]).map(visibleNote);
}
Deno.serve(async request => {
  if(request.method!=='POST') return fail(405);
  const key=request.headers.get('x-taskflow-gateway') || '';
  if(!key || key.length>512) return fail(401);
  try {
    const raw=await request.text();
    if(raw.length>8192) return fail(400,'Invalid request');
    let body;
    try {body=JSON.parse(raw);} catch {return fail(400,'Invalid request');}
    if(!body || typeof body!=='object' || Array.isArray(body) || body.site_id!==allowedSite || Object.keys(body).some(k=>!['site_id','op','args'].includes(k))) return fail(400,'Invalid request');
    const {data:config,error:configError}=await admin.from('tt_sites_config').select('gateway_hash').eq('site_id',allowedSite).maybeSingle();
    if(configError) return fail(503);
    if(!config || !same(await hash(key),config.gateway_hash)) return fail(401);
    let a;
    try {a=validate(body.op,body.args);} catch {return fail(400,'Invalid TaskFlow operation or arguments');}
    const {data:user,error:userError}=await admin.from('tt_profiles').select('id,role').eq('login_id',ownerLogin).maybeSingle();
    if(userError) return fail(503);
    if(!user || user.role!=='admin' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(user.id)) return fail(401);
    if(body.op==='list_tasks'){
      let q=admin.from('tt_tasks').select(fields);
      if(a.mine_only) q=q.or(`assigned_to.eq.${user.id},assignees.cs.{${user.id}}`);
      if(a.status==='active') q=q.in('status',['open','in_progress']);
      else if(a.status!=='all') q=q.eq('status',a.status);
      if(a.hashtag) q=q.contains('hashtags',[a.hashtag]);
      const {data:rows,error}=await q.order('created_at',{ascending:false}).order('id',{ascending:false}).range(a.offset,a.offset+pageSize);
      if(error || !rows) return fail(503);
      const tasks=[];
      for(let start=0;start<Math.min(pageSize,rows.length);start+=5) {
        tasks.push(...await Promise.all(rows.slice(start,Math.min(pageSize,start+5)).map(async ({id,...task})=>({...task,latest_update:(await notes(id,1))[0]??null}))));
      }
      return reply({scope:a.mine_only?'my_assignments':'taskflow',tasks,next_offset:rows.length>pageSize?a.offset+pageSize:null});
    }
    const {data:task,error}=await admin.from('tt_tasks').select(fields+',details').eq('code',a.code).maybeSingle();
    if(error) return fail(503);
    if(!task) return fail(404,'Task not found');
    const {id,...record}=task;
    if(body.op==='get_task') return reply({task:{...record,updates:await notes(id,12)}});
    if(!['open','in_progress'].includes(task.status)) return fail(409,'Task is not active. Use TaskFlow to handle completed or closed work.');
    if(body.op==='update_task'){
      if(a.expected_status!==task.status) return fail(409,'Task status changed. Read it again before editing.');
      const p={...a.patch,last_changed_by:user.id};
      if('status' in p){p.completed_at=p.status==='completed'?new Date().toISOString():null;p.closed_at=null;}
      let q=admin.from('tt_tasks').update(p).eq('id',id).eq('status',a.expected_status);
      for(const key of ['name','details','deadline']) if(key in a.patch) q=task[key]===null?q.is(key,null):q.eq(key,task[key]);
      const {data:changed,error:changeError}=await q.select('code,name,status,deadline,details,hashtags').maybeSingle();
      if(changeError) return fail(503);
      if(!changed) return fail(409,'Task changed. Read it again before editing.');
      return reply({updated:true,task:changed});
    }
    if(body.op==='add_task_note'){
      const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Dhaka',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
      const {data:dup,error:dupError}=await admin.from('tt_task_updates').select('id').eq('task_id',id).eq('entry_date',date).eq('created_by',user.id).eq('kind','line').eq('note',a.note).limit(1).maybeSingle();
      if(dupError) return fail(503);
      if(dup) return reply({posted:false,already_exists:true,code:a.code,date});
      const {error:noteError}=await admin.from('tt_task_updates').insert({task_id:id,note:a.note,entry_date:date,kind:'line',created_by:user.id,last_changed_by:user.id});
      if(noteError) return fail(503);
      return reply({posted:true,code:a.code,date});
    }
    return fail(400,'Invalid TaskFlow operation');
  } catch { return fail(503); }
});

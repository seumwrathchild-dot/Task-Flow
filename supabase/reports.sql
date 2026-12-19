-- Durable report history. This does not send notifications or change task records.
begin;
create table if not exists public.tt_report_activity (
 id uuid primary key default gen_random_uuid(),
 source_key text unique,
 task_id uuid not null,
 task_code text,
 task_name text not null,
 assigned_names text not null default 'Unassigned',
 actor_name text not null default 'System',
 event_type text not null,
 update_text text not null,
 task_state jsonb,
 created_at timestamptz not null default now(),
 captured_at timestamptz not null default now(),
 source_kind text not null default 'live'
);
create index if not exists tt_report_activity_date on public.tt_report_activity(created_at desc,id desc);
create index if not exists tt_report_activity_task_date on public.tt_report_activity(task_id,created_at desc);
alter table public.tt_report_activity enable row level security;
revoke all on public.tt_report_activity from public,anon,authenticated;
grant select,insert on public.tt_report_activity to service_role;

create or replace function public.tt_report_update_text(r jsonb) returns text
language plpgsql immutable security invoker set search_path='' as $$
declare content text:=coalesce(r->>'note',''); grid_text text;
begin
 if jsonb_typeof(r->'grid_data')='array' then
  select string_agg(line,E'\n' order by rn) into grid_text from (
   select rn,string_agg(case when jsonb_typeof(cell)='object' then coalesce(cell->>'v','') else coalesce(cell#>>'{}','') end,' | ' order by cn) as line
   from jsonb_array_elements(r->'grid_data') with ordinality as rows(row_data,rn)
   cross join lateral jsonb_array_elements(case when jsonb_typeof(row_data)='array' then row_data else '[]'::jsonb end) with ordinality as cells(cell,cn)
   group by rn
  ) lines where trim(replace(line,'|',''))<>'';
  if nullif(grid_text,'') is not null then content:=concat_ws(E'\n',nullif(content,''),grid_text);end if;
 end if;
 if nullif(r->>'attachment_name','') is not null then content:=concat_ws(E'\n',nullif(content,''),'Attachment: '||(r->>'attachment_name'));end if;
 if nullif(r->>'entry_date','') is not null then content:=concat_ws(E'\n',nullif(content,''),'Entry date: '||(r->>'entry_date'));end if;
 return coalesce(nullif(content,''),'Update saved.');
end $$;
revoke all on function public.tt_report_update_text(jsonb) from public,anon,authenticated;
grant execute on function public.tt_report_update_text(jsonb) to service_role;

-- One historical event per change, regardless of notification recipient count.
insert into public.tt_report_activity(source_key,task_id,task_code,task_name,assigned_names,actor_name,event_type,update_text,task_state,created_at,source_kind)
select 'notification:'||n.event_id,n.task_id,t.code,n.task_name,
 coalesce((select string_agg(p.name,', ' order by p.name) from public.tt_profiles p where p.id=any(coalesce(t.assignees,'{}'::uuid[])||array[t.assigned_to])),'Unavailable (historical task)'),
 n.changer_name,n.event_type,n.change_details,to_jsonb(t),n.created_at,'history'
from (select distinct on(event_id) * from public.tt_notifications order by event_id,created_at,id) n
left join public.tt_tasks t on t.id=n.task_id
on conflict(source_key) do nothing;

-- Retain saved records from before activity notifications were introduced.
insert into public.tt_report_activity(source_key,task_id,task_code,task_name,assigned_names,actor_name,event_type,update_text,task_state,created_at,source_kind)
select 'task:'||t.id,t.id,t.code,t.name,
 coalesce((select string_agg(p.name,', ' order by p.name) from public.tt_profiles p where p.id=any(coalesce(t.assignees,'{}'::uuid[])||array[t.assigned_to])),'Unassigned'),
 coalesce((select name from public.tt_profiles where id=t.created_by),'System'),'task_created','Task created (saved task record).',to_jsonb(t),t.created_at,'saved_record'
from public.tt_tasks t where not exists(select 1 from public.tt_report_activity a where a.task_id=t.id and a.event_type='task_created')
on conflict(source_key) do nothing;

insert into public.tt_report_activity(source_key,task_id,task_code,task_name,assigned_names,actor_name,event_type,update_text,task_state,created_at,source_kind)
select 'update:'||u.id,t.id,t.code,t.name,
 coalesce((select string_agg(p.name,', ' order by p.name) from public.tt_profiles p where p.id=any(coalesce(t.assignees,'{}'::uuid[])||array[t.assigned_to])),'Unassigned'),
 coalesce((select name from public.tt_profiles where id=u.created_by),'System'),'comment_insert',public.tt_report_update_text(to_jsonb(u)),to_jsonb(t),u.created_at,'saved_record'
from public.tt_task_updates u join public.tt_tasks t on t.id=u.task_id
where not exists(select 1 from public.tt_report_activity a where a.task_id=u.task_id and a.event_type='comment_insert' and a.created_at=u.created_at)
on conflict(source_key) do nothing;

create or replace function public.tt_capture_report_activity() returns trigger
language plpgsql security invoker set search_path='' as $$
declare r jsonb; prev jsonb; t jsonb; actor uuid; changer text; names text; kind text; content text; k text;
begin
 r:=case when tg_op='DELETE' then to_jsonb(old) else to_jsonb(new) end;
 if tg_op='UPDATE' then
  prev:=to_jsonb(old);
  if (r-'last_changed_by') is not distinct from (prev-'last_changed_by') then return new;end if;
 end if;
 actor:=coalesce((r->>'last_changed_by')::uuid,(r->>'created_by')::uuid);
 select name into changer from public.tt_profiles where id=actor;
 if tg_table_name='tt_tasks' then
  t:=r;
  kind:=case when tg_op='INSERT' then 'task_created' when tg_op='DELETE' then 'task_deleted'
   when r->>'status' in ('closed','management_complete') and r->>'status' is distinct from prev->>'status' then 'management_approved'
   when r->'assignees' is distinct from prev->'assignees' then 'reassigned'
   when r->>'status' is distinct from prev->>'status' then 'status_changed' else 'task_updated' end;
  if tg_op='INSERT' then content:=coalesce(nullif(r->>'details',''),'Task created.');
  elsif tg_op='DELETE' then content:='Task deleted.';
  else
   content:='';
   foreach k in array array['name','status','deadline','details','assignees'] loop
    if r->k is distinct from prev->k then
     if k='assignees' then
      select string_agg(p.name,', ' order by p.name) into names from public.tt_profiles p
      where p.id in(select jsonb_array_elements_text(coalesce(r->'assignees','[]'::jsonb))::uuid);
      content:=content||'Assigned to: '||coalesce(names,'Unassigned')||E'\n';
     elsif k='details' then content:=content||'Task details: '||coalesce(r->>k,'Cleared')||E'\n';
     else content:=content||initcap(k)||': '||coalesce(prev->>k,'None')||' → '||coalesce(r->>k,'None')||E'\n';end if;
    end if;
   end loop;
  end if;
 else
  select to_jsonb(x) into t from public.tt_tasks x where id=(r->>'task_id')::uuid;
  if t is null then if tg_op='DELETE' then return old;else return new;end if;end if;
  kind:='comment_'||lower(tg_op);content:=public.tt_report_update_text(r);
 end if;
 select string_agg(p.name,', ' order by p.name) into names from public.tt_profiles p
 where p.id in(select jsonb_array_elements_text(coalesce(t->'assignees','[]'::jsonb))::uuid) or p.id=(t->>'assigned_to')::uuid;
 insert into public.tt_report_activity(task_id,task_code,task_name,assigned_names,actor_name,event_type,update_text,task_state)
 values((t->>'id')::uuid,t->>'code',t->>'name',coalesce(names,'Unassigned'),coalesce(changer,'System'),kind,coalesce(nullif(trim(content),''),'Task updated.'),t);
 if tg_op='DELETE' then return old;else return new;end if;
end $$;
revoke all on function public.tt_capture_report_activity() from public,anon,authenticated;
grant execute on function public.tt_capture_report_activity() to service_role;
drop trigger if exists tt_capture_report_tasks on public.tt_tasks;
create trigger tt_capture_report_tasks after insert or update or delete on public.tt_tasks for each row execute function public.tt_capture_report_activity();
drop trigger if exists tt_capture_report_updates on public.tt_task_updates;
create trigger tt_capture_report_updates after insert or update or delete on public.tt_task_updates for each row execute function public.tt_capture_report_activity();

-- Accessible only through the authenticated, management-only tracker gateway.
create or replace function public.tt_download_report(p_from date,p_to date,p_kind text,p_offset integer default 0,p_limit integer default 100,p_include_closed boolean default true,p_as_of timestamptz default null)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare start_at timestamptz; end_at timestamptz; snapshot_at timestamptz:=least(coalesce(p_as_of,now()),now()); items jsonb; total_rows bigint; history_at timestamptz;
begin
 if p_from is null or p_to is null or p_from>p_to then raise exception 'Choose a valid date range.';end if;
 if p_kind not in ('activity','no_update') or p_kind is null then raise exception 'Choose a report type.';end if;
 if p_offset is null or p_offset<0 or p_limit is null or p_limit<1 or p_limit>500 then raise exception 'Invalid report page.';end if;
 start_at:=p_from::timestamp at time zone 'Asia/Dhaka';end_at:=(p_to+1)::timestamp at time zone 'Asia/Dhaka';
 select min(captured_at) into history_at from public.tt_report_activity;
 if p_kind='activity' then
  select count(*) into total_rows from public.tt_report_activity where created_at>=start_at and created_at<end_at and created_at<=snapshot_at;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id desc),'[]'::jsonb) into items from (
   select id,task_id,coalesce(task_code,'Unavailable (deleted task)') as task_code,task_name,assigned_names,event_type,update_text,actor_name,created_at,source_kind
   from public.tt_report_activity where created_at>=start_at and created_at<end_at and created_at<=snapshot_at
   order by created_at desc,id desc limit p_limit offset p_offset
  ) x;
 else
  with eligible as (
   select t.*,a.task_state as report_state from public.tt_tasks t
   left join lateral(select task_state from public.tt_report_activity where task_id=t.id and created_at<end_at and created_at<=snapshot_at order by created_at desc,id desc limit 1) a on true
   where t.created_at<end_at and t.created_at<=snapshot_at
   and not exists(select 1 from public.tt_report_activity a where a.task_id=t.id and a.created_at>=start_at and a.created_at<end_at and a.created_at<=snapshot_at)
  ) select count(*) into total_rows from eligible where p_include_closed or coalesce(report_state->>'status',status) not in ('closed','management_complete');
  with eligible as (
   select t.*,a.task_state as report_state,a.assigned_names as report_names,
    (select max(created_at) from public.tt_report_activity where task_id=t.id and event_type<>'task_created' and created_at<end_at and created_at<=snapshot_at) as last_update_at
   from public.tt_tasks t
   left join lateral(select task_state,assigned_names from public.tt_report_activity where task_id=t.id and created_at<end_at and created_at<=snapshot_at order by created_at desc,id desc limit 1) a on true
   where t.created_at<end_at and t.created_at<=snapshot_at
   and not exists(select 1 from public.tt_report_activity a where a.task_id=t.id and a.created_at>=start_at and a.created_at<end_at and a.created_at<=snapshot_at)
  ) select coalesce(jsonb_agg(to_jsonb(x) order by coalesce(x.last_update_at,x.created_at),x.task_code),'[]'::jsonb) into items from (
   select id as task_id,coalesce(report_state->>'code',code) as task_code,coalesce(report_state->>'name',name) as task_name,
    coalesce(report_names,(select string_agg(p.name,', ' order by p.name) from public.tt_profiles p where p.id=any(coalesce(e.assignees,'{}'::uuid[])||array[e.assigned_to])),'Unassigned') as assigned_names,
    last_update_at,created_at
   from eligible e where p_include_closed or coalesce(report_state->>'status',status) not in ('closed','management_complete')
   order by coalesce(last_update_at,created_at),code limit p_limit offset p_offset
  ) x;
 end if;
 return jsonb_build_object('rows',items,'total',total_rows,'as_of',snapshot_at,'from',p_from,'to',p_to,'kind',p_kind,'tracking_started_at',history_at,
  'history_note',case when start_at<history_at then 'Older activity is reconstructed from saved records and notification history. Earlier edits or deletions may be unavailable, notification text may be shortened, and historical assignments may reflect saved task records.' else null end);
end $$;
revoke all on function public.tt_download_report(date,date,text,integer,integer,boolean,timestamptz) from public,anon,authenticated;
grant execute on function public.tt_download_report(date,date,text,integer,integer,boolean,timestamptz) to service_role;
commit;

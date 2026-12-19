begin;
alter table public.tt_tasks add column if not exists last_changed_by uuid;
alter table public.tt_task_updates add column if not exists last_changed_by uuid;
create table if not exists public.tt_notifications (
 id uuid primary key default gen_random_uuid(), event_id uuid not null,
 recipient_id uuid not null references public.tt_profiles(id) on delete cascade,
 task_id uuid not null, task_name text not null, changer_name text not null,
 contributor_names text not null, change_details text not null, event_type text not null,
 created_at timestamptz not null default now(), read_at timestamptz,
 unique(event_id,recipient_id)
);
create index if not exists tt_notifications_recipient_date on public.tt_notifications(recipient_id,created_at desc,id desc);
create index if not exists tt_notifications_unread on public.tt_notifications(recipient_id) where read_at is null;
alter table public.tt_notifications enable row level security;
revoke all on public.tt_notifications from public,anon,authenticated;
grant select,insert,update,delete on public.tt_notifications to service_role;
-- Retain all validation and atomic management approval behavior, adding actor attribution only.
do $$ declare definition text; begin
 select pg_get_functiondef(oid) into definition from pg_proc where pronamespace='public'::regnamespace and proname='tt_review_task';
 definition:=replace(definition,'set status=', 'set last_changed_by=p_actor,status=');
 execute definition;
end $$;
create or replace function public.tt_taskflow_push_trigger() returns trigger language plpgsql security definer set search_path='' as $$
declare
 t jsonb; r jsonb; prev jsonb; tid uuid; actor uuid; changer text; contributors text;
 recipients uuid[]; contributor_ids uuid[]; event uuid:=gen_random_uuid(); kind text; details text; k text;
 project_url text; webhook_secret text; body text; names text;
begin
 if tg_op='DELETE' then r:=to_jsonb(old); else r:=to_jsonb(new); end if;
 if tg_op='UPDATE' then
  prev:=to_jsonb(old);
  if (r-'last_changed_by') is not distinct from (prev-'last_changed_by') then return new; end if;
 end if;
 actor:=coalesce((r->>'last_changed_by')::uuid,auth.uid(),(r->>'created_by')::uuid);
 select name into changer from public.tt_profiles where id=actor;
 changer:=coalesce(changer,'System');
 if tg_table_name='tt_tasks' then
  t:=r;tid:=(r->>'id')::uuid;
  recipients:=coalesce(array(select jsonb_array_elements_text(r->'assignees')::uuid),array[]::uuid[]) || array[(r->>'assigned_to')::uuid,(r->>'created_by')::uuid];
  if tg_op='UPDATE' then recipients:=recipients || array(select jsonb_array_elements_text(prev->'assignees')::uuid) || array[(prev->>'assigned_to')::uuid,(prev->>'created_by')::uuid];end if;
  kind:=case when tg_op='INSERT' then 'task_created' when tg_op='DELETE' then 'task_deleted' when r->>'status' in ('closed','management_complete') and r->>'status' is distinct from prev->>'status' then 'management_approved' when r->'assignees' is distinct from prev->'assignees' then 'reassigned' when r->>'status' is distinct from prev->>'status' then 'status_changed' else 'task_updated' end;
  if tg_op='INSERT' then details:='Task created and assigned.';
  elsif tg_op='DELETE' then details:='Task deleted.';
  else
   details:='';
   foreach k in array array['name','status','deadline','details','assignees'] loop
    if r->k is distinct from prev->k then
     if k='assignees' then
      select string_agg(name,', ' order by name) into names from public.tt_profiles where id in (select jsonb_array_elements_text(r->'assignees')::uuid);
      details:=details||'Assigned to: '||coalesce(names,'None')||'. ';
     elsif k='details' then details:=details||'Task details updated: '||left(coalesce(r->>k,'Cleared'),1000)||'. ';
     else details:=details||initcap(k)||': '||coalesce(prev->>k,'None')||' → '||coalesce(r->>k,'None')||'. ';end if;
    end if;
   end loop;
   if kind='management_approved' then details:='Management approved closure. '||details;end if;
  end if;
 else
  tid:=(r->>'task_id')::uuid;
  select to_jsonb(x) into t from public.tt_tasks x where id=tid;
  -- Cascading task deletion is represented by the parent task event.
  if t is null then if tg_op='DELETE' then return old; else return new;end if;end if;
  recipients:=array(select jsonb_array_elements_text(t->'assignees')::uuid)||array[(t->>'assigned_to')::uuid,(t->>'created_by')::uuid,(r->>'created_by')::uuid];
  kind:='comment_'||lower(tg_op);
  details:=case tg_op when 'INSERT' then 'Comment / update added: ' when 'UPDATE' then 'Comment / update edited: ' else 'Comment / update removed: ' end || left(coalesce(r->>'note','Grid or attachment updated'),1500);
 end if;
 contributor_ids:=coalesce(recipients,array[]::uuid[])||array(select distinct created_by from public.tt_task_updates where task_id=tid);
 recipients:=contributor_ids||array(select id from public.tt_profiles where role='admin');
 select array_agg(distinct id) into recipients from public.tt_profiles where id=any(recipients);
 select string_agg(name,', ' order by name) into contributors from public.tt_profiles where id=any(contributor_ids);
 contributors:=coalesce(contributors,'None');
 insert into public.tt_notifications(event_id,recipient_id,task_id,task_name,changer_name,contributor_names,change_details,event_type)
 select event,id,tid,coalesce(t->>'name','Deleted task'),changer,contributors,coalesce(nullif(details,''),'Task updated.'),kind from unnest(recipients) id;
 select decrypted_secret into project_url from vault.decrypted_secrets where name='taskflow_supabase_url' limit 1;
 select decrypted_secret into webhook_secret from vault.decrypted_secrets where name='taskflow_push_webhook_secret' limit 1;
 body:='Changer: '||left(changer,100)||E'\nContributor(s): '||left(contributors,160)||E'\nTask: '||left(coalesce(t->>'name','Deleted task'),120)||E'\nChange: '||left(coalesce(details,'Task updated.'),350);
 if project_url is not null and webhook_secret is not null then
  perform net.http_post(url:=rtrim(project_url,'/')||'/functions/v1/taskflow-web-push',body:=jsonb_build_object('action','deliver','recipients',recipients,'event_id',event,'task_id',tid,'task_name',t->>'name','task_code',t->>'code','event_type',kind,'body',body),headers:=jsonb_build_object('Content-Type','application/json','x-taskflow-webhook-secret',webhook_secret),timeout_milliseconds:=5000);
 end if;
 if tg_op='DELETE' then return old;else return new;end if;
end $$;
revoke all on function public.tt_taskflow_push_trigger() from public,anon,authenticated;
commit;

alter table public.tt_tasks add column management_assigned boolean not null default false;
alter table public.tt_tasks disable trigger tt_taskflow_push_tasks;
update public.tt_tasks t set management_assigned=exists(select 1 from public.tt_profiles p where p.id=t.created_by and p.role='admin');
alter table public.tt_tasks enable trigger tt_taskflow_push_tasks;
create or replace function public.tt_review_task(p_task_id uuid,p_actor uuid,p_reassign boolean default false,p_assignees uuid[] default null,p_remarks text default '') returns jsonb language plpgsql security invoker set search_path=public as $$
declare t public.tt_tasks; ids uuid[];
begin
 if not exists(select 1 from public.tt_profiles where id=p_actor and role='admin') then raise exception 'Management permission required'; end if;
 select * into t from public.tt_tasks where id=p_task_id for update;
 if not found or t.status not in ('completed','closed','management_complete') then raise exception 'Only completed or closed tasks can be reviewed'; end if;
 if p_reassign then
  select array_agg(distinct x) into ids from unnest(p_assignees) x;
  if coalesce(cardinality(ids),0)=0 or cardinality(ids)>100 or exists(select 1 from unnest(ids) x where x is null or not exists(select 1 from public.tt_profiles where id=x)) then raise exception 'Select valid assignees'; end if;
  if length(trim(coalesce(p_remarks,'')))=0 then raise exception 'Reassignment instructions are required'; end if;
  update public.tt_tasks set status='in_progress',assigned_to=ids[1],assignees=ids,management_assigned=true,completed_at=null,closed_at=null where id=p_task_id returning * into t;
 else
  if t.status<>'completed' then raise exception 'Only a completed task can be closed'; end if;
  update public.tt_tasks set status='closed',closed_at=now() where id=p_task_id returning * into t;
 end if;
 insert into public.tt_task_updates(task_id,note,entry_date,created_by,kind) values(p_task_id,case when p_reassign then 'Management re-assigned to '||(select string_agg(name,', ') from public.tt_profiles where id=any(ids)) else 'Management approved and closed' end||case when length(trim(coalesce(p_remarks,'')))>0 then ' — '||left(trim(p_remarks),10000) else '' end,(now() at time zone 'Asia/Dhaka')::date,p_actor,'line');
 return to_jsonb(t);
end $$;
revoke all on function public.tt_review_task(uuid,uuid,boolean,uuid[],text) from public,anon,authenticated;
grant execute on function public.tt_review_task(uuid,uuid,boolean,uuid[],text) to service_role;

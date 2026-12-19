-- Progress-update recency, separate from creation and assignment activity.
begin;
create or replace function public.tt_task_update_recency(p_task_ids uuid[])
returns table(task_id uuid,last_update_at timestamptz)
language sql stable security invoker set search_path='' as $$
 select requested.id,max(changes.changed_at) as last_update_at
 from (select distinct id from unnest(p_task_ids) as ids(id)) requested
 left join lateral (
  select created_at as changed_at from public.tt_task_updates where task_id=requested.id
  union all
  select created_at from public.tt_report_activity where task_id=requested.id and event_type in ('comment_insert','comment_update','comment_delete')
 ) changes on true
 group by requested.id
$$;
revoke all on function public.tt_task_update_recency(uuid[]) from public,anon,authenticated;
grant execute on function public.tt_task_update_recency(uuid[]) to service_role;
commit;

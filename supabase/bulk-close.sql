create or replace function public.tt_bulk_close_tasks(p_task_ids uuid[],p_actor uuid,p_remarks text default '') returns integer language plpgsql security invoker set search_path=public as $$
declare ids uuid[]; task_id uuid; matched integer;
begin
 if not exists(select 1 from public.tt_profiles where id=p_actor and role='admin') then raise exception 'Management permission required'; end if;
 select array_agg(distinct x order by x) into ids from unnest(p_task_ids) x;
 if coalesce(cardinality(ids),0)=0 or cardinality(ids)>200 or array_position(ids,null) is not null then raise exception 'Select between 1 and 200 completed tasks'; end if;
 perform 1 from public.tt_tasks where id=any(ids) order by id for update;
 select count(*) into matched from public.tt_tasks where id=any(ids) and status='completed';
 if matched<>cardinality(ids) then raise exception 'Some selected tasks changed or are no longer completed. Refresh and select again'; end if;
 foreach task_id in array ids loop
  perform public.tt_review_task(task_id,p_actor,false,null,p_remarks);
 end loop;
 return cardinality(ids);
end $$;
revoke all on function public.tt_bulk_close_tasks(uuid[],uuid,text) from public,anon,authenticated;
grant execute on function public.tt_bulk_close_tasks(uuid[],uuid,text) to service_role;

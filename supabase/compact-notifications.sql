begin;
create or replace function public.tt_snapshot_notification_template() returns trigger language plpgsql security definer set search_path='' as $$
declare t public.tt_notification_templates; token text; value text; remaining text; rendered text; matches text[]; part text; other_contributors text;
begin
 select * into t from public.tt_notification_templates where event_type=new.event_type;
 if not found then return new;end if;
 -- Scan only template text so placeholder-like task names are kept literally.
 foreach part in array array['title','body'] loop
  remaining:=case part when 'title' then t.title_template else t.body_template end;rendered:='';
  loop
   matches:=regexp_match(remaining,'\{(Changer Name|Contributor Names|Task Name|Change Details)\}');
   exit when matches is null;
   token:='{'||matches[1]||'}';
   rendered:=rendered||split_part(remaining,token,1);
   remaining:=substr(remaining,strpos(remaining,token)+length(token));
   value:=case matches[1] when 'Changer Name' then new.changer_name when 'Contributor Names' then new.contributor_names when 'Task Name' then new.task_name else new.change_details end;
   rendered:=rendered||value;
  end loop;
  rendered:=rendered||remaining;
  if part='title' then new.title_text:=rendered;else new.body_text:=rendered;end if;
 end loop;
 if t.body_template='{Change Details}; With: {Contributor Names}' then
  select string_agg(trim(name), ', ' order by ord) into other_contributors
  from unnest(string_to_array(new.contributor_names, ',')) with ordinality as contributors(name,ord)
  where lower(trim(name))<>lower(trim(new.changer_name)) and lower(trim(name)) not in ('','none');
  new.body_text:=new.change_details||case when other_contributors is null or new.event_type='task_created' then '' else '; With: '||other_contributors end;
 end if;
 new.title_text:=regexp_replace(new.title_text,E'[\\r\\n]+','; ','g');
 new.body_text:=regexp_replace(new.body_text,E'[\\r\\n]+','; ','g');
 return new;
end $$;

-- Preserve recipient selection and actor attribution; shorten only event descriptions.
do $$ declare definition text; begin
 select pg_get_functiondef('public.tt_taskflow_push_trigger()'::regprocedure) into definition;
 if strpos(definition, 'Task created and assigned.')=0 then raise exception 'Unexpected task creation formatter';end if;
 definition:=replace(definition, 'if tg_op=''INSERT'' then details:=''Task created and assigned.'';', $patch$if tg_op='INSERT' then
  select string_agg(name, ', ' order by name) into names from public.tt_profiles
  where id in (select jsonb_array_elements_text(r->'assignees')::uuid) or id=(r->>'assigned_to')::uuid;
  details:='Assigned to '||coalesce(names,'Unassigned')||case when nullif(r->>'deadline','') is null then '' else '; Due: '||to_char((r->>'deadline')::date,'DD Mon YYYY') end;$patch$);
 definition:=replace(definition, '''Comment / update added: ''','''''');
 definition:=replace(definition, '''Comment / update edited: ''','''''');
 definition:=replace(definition, '''Comment / update removed: ''','''Removed: ''');
 execute definition;
end $$;
-- Install editable compact defaults; keep a record of the previous templates.
with compact as (
 select key as event_type,'{Changer Name} '||value||': {Task Name}' as title,'{Change Details}; With: {Contributor Names}' as body
 from jsonb_each_text('{"task_created":"added","task_updated":"modified","comment_insert":"updated","comment_update":"updated","comment_delete":"removed an update","assigned":"assigned","reassigned":"reassigned","status_changed":"changed status","management_approved":"approved closure","task_deleted":"deleted"}'::jsonb)
), logged as (
 insert into public.tt_notification_template_audit(event_type,actor_id,actor_name,action,previous_title,previous_body,title_template,body_template)
 select t.event_type,null,'TaskFlow configuration update','save',t.title_template,t.body_template,c.title,c.body
 from public.tt_notification_templates t join compact c using(event_type)
 returning event_type
)
update public.tt_notification_templates t set title_template=c.title,body_template=c.body,default_title=c.title,default_body=c.body,revision=t.revision+1,updated_at=now()
from compact c where t.event_type=c.event_type;
commit;

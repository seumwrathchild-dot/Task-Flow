begin;
create table public.tt_notification_templates (
 event_type text primary key, title_template text not null, body_template text not null,
 default_title text not null, default_body text not null,
 revision integer not null default 1, updated_by uuid, updated_at timestamptz not null default now()
);
create table public.tt_notification_template_audit (
 id uuid primary key default gen_random_uuid(),event_type text not null,actor_id uuid,actor_name text not null,
 action text not null,previous_title text not null,previous_body text not null,
 title_template text not null,body_template text not null,created_at timestamptz not null default now()
);
alter table public.tt_notification_templates enable row level security;
alter table public.tt_notification_template_audit enable row level security;
revoke all on public.tt_notification_templates,public.tt_notification_template_audit from public,anon,authenticated;
grant select,update on public.tt_notification_templates to service_role;
grant select,insert on public.tt_notification_template_audit to service_role;
insert into public.tt_notification_templates(event_type,title_template,body_template,default_title,default_body)
select key,value||' by {Changer Name} — {Task Name}',E'Contributor(s): {Contributor Names}\nChange: {Change Details}',value||' by {Changer Name} — {Task Name}',E'Contributor(s): {Contributor Names}\nChange: {Change Details}'
from jsonb_each_text('{"task_created":"New Task Added","task_updated":"Task Modified","comment_insert":"Task Updated","comment_update":"Task Updated","comment_delete":"Task Update Removed","assigned":"Task Assigned","reassigned":"Task Reassigned","status_changed":"Task Status Changed","management_approved":"Task Approved and Closed","task_deleted":"Task Deleted"}'::jsonb);
alter table public.tt_notifications add column title_text text, add column body_text text;
create function public.tt_snapshot_notification_template() returns trigger language plpgsql security definer set search_path='' as $$
declare t public.tt_notification_templates; token text; value text; remaining text; rendered text; matches text[]; part text;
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
 return new;
end $$;
revoke all on function public.tt_snapshot_notification_template() from public,anon,authenticated;
create trigger tt_notification_template_snapshot before insert on public.tt_notifications for each row execute function public.tt_snapshot_notification_template();
create function public.tt_save_notification_template(p_actor uuid,p_event text,p_title text,p_body text,p_revision integer,p_reset boolean default false) returns jsonb language plpgsql set search_path='' as $$
declare t public.tt_notification_templates; actor text; token text;
begin
 select name into actor from public.tt_profiles where id=p_actor and role='admin';
 if actor is null then raise exception 'Management permission required';end if;
 select * into t from public.tt_notification_templates where event_type=p_event for update;
 if not found then raise exception 'Unknown notification event';end if;
 if t.revision<>p_revision then raise exception 'These settings changed. Reload before saving';end if;
 if p_reset then p_title:=t.default_title;p_body:=t.default_body;end if;
 if p_title is null or p_body is null or length(trim(p_title))=0 or length(p_title)>600 or length(trim(p_body))=0 or length(p_body)>2000 then raise exception 'Enter a title up to 600 characters and body up to 2000 characters';end if;
 if strpos(p_title,'{Changer Name}')=0 or strpos(p_title,'{Task Name}')=0 or strpos(p_body,'{Contributor Names}')=0 or strpos(p_body,'{Change Details}')=0 then raise exception 'Keep Changer Name and Task Name in the title; Contributor Names and Change Details in the body';end if;
 token:=regexp_replace(p_title||p_body,'\{(Changer Name|Contributor Names|Task Name|Change Details)\}','','g');
 if token ~ '[{}]' then raise exception 'Use only the four supported placeholders';end if;
 update public.tt_notification_templates set title_template=p_title,body_template=p_body,revision=revision+1,updated_by=p_actor,updated_at=now() where event_type=p_event;
 insert into public.tt_notification_template_audit(event_type,actor_id,actor_name,action,previous_title,previous_body,title_template,body_template) values(p_event,p_actor,actor,case when p_reset then 'reset' else 'save' end,t.title_template,t.body_template,p_title,p_body);
 return jsonb_build_object('ok',true);
end $$;
revoke all on function public.tt_save_notification_template(uuid,text,text,text,integer,boolean) from public,anon,authenticated;
grant execute on function public.tt_save_notification_template(uuid,text,text,text,integer,boolean) to service_role;
commit;

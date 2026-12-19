-- Applied during cutover only after the protected Sites deployment is verified.
-- Records stay in place. Clients must use the authenticated Sites gateway.
REVOKE ALL ON public.tt_profiles,public.tt_tasks,public.tt_task_updates,public.tt_daily_grids FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.tt_profiles,public.tt_tasks,public.tt_task_updates,public.tt_daily_grids TO service_role;
REVOKE ALL ON FUNCTION public.tt_verify_login(text,text),public.tt_add_member(text,text,text,text),public.tt_reset_password(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tt_verify_login(text,text),public.tt_add_member(text,text,text,text),public.tt_reset_password(uuid,text) TO service_role;
DROP POLICY IF EXISTS "anon full access - tt_profiles" ON public.tt_profiles;
DROP POLICY IF EXISTS "anon full access - tt_tasks" ON public.tt_tasks;
DROP POLICY IF EXISTS "anon full access - tt_task_updates" ON public.tt_task_updates;
DROP POLICY IF EXISTS "tt anon read attachments" ON storage.objects;
DROP POLICY IF EXISTS "tt anon upload attachments" ON storage.objects;
DROP POLICY IF EXISTS "tt anon delete attachments" ON storage.objects;
UPDATE storage.buckets SET public=false,file_size_limit=8388608 WHERE id='tt-attachments';

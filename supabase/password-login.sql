ALTER TABLE public.tt_profiles ADD COLUMN IF NOT EXISTS auth_version bigint NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS public.tt_tracker_sessions (
 token_hash text PRIMARY KEY CHECK(length(token_hash)=64),
 site_id text NOT NULL REFERENCES public.tt_sites_config(site_id) ON DELETE CASCADE,
 profile_id uuid NOT NULL REFERENCES public.tt_profiles(id) ON DELETE CASCADE,
 auth_version bigint NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS tt_tracker_sessions_profile_idx ON public.tt_tracker_sessions(profile_id);
CREATE INDEX IF NOT EXISTS tt_tracker_sessions_expiry_idx ON public.tt_tracker_sessions(expires_at);
CREATE TABLE IF NOT EXISTS public.tt_tracker_login_attempts (
 site_id text NOT NULL REFERENCES public.tt_sites_config(site_id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('account','ip')),
 key_hash text NOT NULL,
 window_start bigint NOT NULL,
 attempts integer NOT NULL DEFAULT 1,
 PRIMARY KEY(site_id,kind,key_hash,window_start)
);
ALTER TABLE public.tt_tracker_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tt_tracker_login_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tt_tracker_sessions,public.tt_tracker_login_attempts FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.tt_tracker_sessions,public.tt_tracker_login_attempts TO service_role;
CREATE OR REPLACE FUNCTION public.tt_tracker_allow_login(p_site_id text,p_account_hash text,p_ip_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE win bigint:=floor(extract(epoch FROM now())/900)::bigint; n integer;
BEGIN
 DELETE FROM public.tt_tracker_login_attempts WHERE window_start<win-96;
 INSERT INTO public.tt_tracker_login_attempts(site_id,kind,key_hash,window_start) VALUES(p_site_id,'ip',p_ip_hash,win)
 ON CONFLICT(site_id,kind,key_hash,window_start) DO UPDATE SET attempts=tt_tracker_login_attempts.attempts+1 RETURNING attempts INTO n;
 IF n>80 THEN RETURN false; END IF;
 INSERT INTO public.tt_tracker_login_attempts(site_id,kind,key_hash,window_start) VALUES(p_site_id,'account',p_account_hash,win)
 ON CONFLICT(site_id,kind,key_hash,window_start) DO UPDATE SET attempts=tt_tracker_login_attempts.attempts+1 RETURNING attempts INTO n;
 RETURN n<=10;
END $$;
REVOKE ALL ON FUNCTION public.tt_tracker_allow_login(text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tt_tracker_allow_login(text,text,text) TO service_role;
CREATE OR REPLACE FUNCTION public.tt_reset_password(p_profile_id uuid,p_new_password text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,extensions AS $$
BEGIN
 IF length(p_new_password)<8 OR length(p_new_password)>1024 THEN RAISE EXCEPTION 'Use a password of 8 to 1024 characters'; END IF;
 UPDATE public.tt_profiles SET password_hash=crypt(p_new_password,gen_salt('bf')),auth_version=auth_version+1 WHERE id=p_profile_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Member not found'; END IF;
 DELETE FROM public.tt_tracker_sessions WHERE profile_id=p_profile_id;
END $$;
REVOKE ALL ON FUNCTION public.tt_reset_password(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tt_reset_password(uuid,text) TO service_role;

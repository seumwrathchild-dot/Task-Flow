import { createClient } from 'npm:@supabase/supabase-js@2.57.0';
import webpush from 'npm:web-push@3.6.7';

const corsHeaders = {
  // supabase-js adds x-client-info to browser function requests. Allowing only
  // the standard auth headers makes the browser reject the OPTIONS preflight.
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-supabase-api-version',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body, status = 200, origin = '*') {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Access-Control-Allow-Origin': origin, 'Content-Type': 'application/json' },
  });
}

function sameSecret(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const allowedOrigin = 'https://wtasktracker.netlify.app';
const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

async function taskflowSecrets() {
  const { data, error } = await admin.rpc('tt_taskflow_push_secrets');
  if (error || !data || typeof data !== 'object') throw new Error('Push secrets are not configured.');
  return data as Record<string, string>;
}

async function createSession(body) {
  const loginId = String(body.login_id ?? '').trim();
  const password = String(body.password ?? '');
  if (!loginId || !password) return { status: 400, body: { ok: false, error: 'Login ID and password are required.' } };
  const { data, error } = await admin.rpc('tt_verify_login', {
    p_login_id: loginId,
    p_password: password,
  });
  const profile = !error && data ? (Array.isArray(data) ? data[0] ?? null : data) : null;
  if (!profile?.id) return { status: 401, body: { ok: false, error: 'TaskFlow sign-in could not be verified.' } };

  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  const tokenHash = await hashSessionToken(token);
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  await admin.from('tt_push_sessions').delete().lt('expires_at', new Date().toISOString());
  const { error: insertError } = await admin.from('tt_push_sessions').insert({ token_hash: tokenHash, user_id: profile.id, expires_at: expiresAt });
  if (insertError) return { status: 500, body: { ok: false, error: 'Could not create a secure device session.' } };
  return { status: 200, body: { ok: true, profile, session_token: token } };
}

async function hashSessionToken(token: string) {
  const bytes = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function authenticatedProfile(token: string) {
  if (!token) return null;
  const { data, error } = await admin.from('tt_push_sessions').select('user_id')
    .eq('token_hash', await hashSessionToken(token)).gt('expires_at', new Date().toISOString()).maybeSingle();
  return error || !data?.user_id ? null : { id: data.user_id };
}

async function revokeSession(body) {
  const token = String(body.session_token ?? '');
  if (!token) return { status: 400, body: { ok: false, error: 'The device session is missing.' } };
  const { error } = await admin.from('tt_push_sessions').delete().eq('token_hash', await hashSessionToken(token));
  if (error) return { status: 500, body: { ok: false, error: 'Could not end this device session.' } };
  return { status: 200, body: { ok: true } };
}

async function subscribe(body) {
  const profile = await authenticatedProfile(String(body.session_token ?? ''));
  if (!profile?.id) return { status: 401, body: { ok: false, error: 'Your TaskFlow session expired. Sign in again.' } };

  const subscription = body.subscription;
  const endpoint = typeof subscription?.endpoint === 'string' ? subscription.endpoint : '';
  const keys = subscription?.keys;
  if (!endpoint.startsWith('https://') || typeof keys?.p256dh !== 'string' || typeof keys?.auth !== 'string') {
    return { status: 400, body: { ok: false, error: 'The browser returned an invalid push subscription.' } };
  }

  const { error } = await admin.from('tt_push_subscriptions').upsert({
    endpoint,
    user_id: profile.id,
    subscription,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'endpoint' });
  if (error) return { status: 500, body: { ok: false, error: 'Could not save this device subscription.' } };
  return { status: 200, body: { ok: true } };
}

async function unsubscribe(body) {
  const endpoint = String(body.endpoint ?? '');
  const profile = await authenticatedProfile(String(body.session_token ?? ''));
  if (!profile?.id) return { status: 401, body: { ok: false, error: 'TaskFlow sign-in could not be verified.' } };
  if (!endpoint.startsWith('https://')) return { status: 400, body: { ok: false, error: 'The browser subscription is invalid.' } };

  const { error } = await admin.from('tt_push_subscriptions')
    .delete().eq('endpoint', endpoint).eq('user_id', profile.id);
  if (error) return { status: 500, body: { ok: false, error: 'Could not remove this device subscription.' } };
  return { status: 200, body: { ok: true } };
}

function oneLineNotification(value){return String(value||'').trim().replace(/\s*[\r\n]+\s*/g,'; ');}
function notificationHeadline(event){
 const actions={task_created:'New Task Added',task_updated:'Task Modified',comment_insert:'Task Updated',comment_update:'Task Updated',comment_delete:'Task Update Removed',assigned:'Task Assigned',reassigned:'Task Reassigned',status_changed:'Task Status Changed',management_approved:'Task Approved and Closed',task_deleted:'Task Deleted'};
 const action=actions[event.event_type]||'Task Updated';
 return `${action} by ${event.changer_name||'System'} — ${event.task_name||'Task'}`;
}

function pushText(value,maxBytes){let result='',size=0;for(const character of oneLineNotification(value)){const bytes=new TextEncoder().encode(character).length;if(size+bytes>maxBytes)break;size+=bytes;result+=character;}return result;}

async function deliver(body, supplied, secrets) {
  const expected = secrets.taskflow_push_webhook_secret ?? '';
  if (!expected || typeof supplied !== 'string' || !sameSecret(supplied, expected)) {
    return { status: 401, body: { ok: false, error: 'Invalid delivery secret.' } };
  }

  const publicKey = secrets.taskflow_vapid_public_key ?? '';
  const privateKey = secrets.taskflow_vapid_private_key ?? '';
  const subject = secrets.taskflow_vapid_subject ?? '';
  if (!publicKey || !privateKey || !subject) {
    return { status: 503, body: { ok: false, error: 'Web push server keys are not configured.' } };
  }

  const recipients = Array.isArray(body.recipients)
    ? [...new Set(body.recipients.filter(id => typeof id === 'string'))]
    : [];
  if (!recipients.length) return { status: 200, body: { ok: true, sent: 0 } };

  const { data: devices, error } = await admin.from('tt_push_subscriptions')
    .select('endpoint,user_id,subscription').in('user_id', recipients);
  if (error) return { status: 500, body: { ok: false, error: 'Could not load push subscriptions.' } };
  if (!devices?.length) return { status: 200, body: { ok: true, sent: 0 } };

  webpush.setVapidDetails(subject, publicKey, privateKey);
  // Use the saved event so push and synchronized history have identical attribution.
  let event={event_type:body.event_type,task_name:body.task_name,changer_name:String(body.body||'').match(/^Changer: ([^\n]+)/)?.[1]||'System'};
  if(body.event_id){
    const {data:saved,error:eventError}=await admin.from('tt_notifications').select('event_type,task_name,changer_name,title_text,body_text').eq('event_id',body.event_id).limit(1).maybeSingle();
    if(eventError)return {status:500,body:{ok:false,error:'Could not load notification details.'}};
    if(saved)event=saved;
  }
  const payload = JSON.stringify({
    title: pushText(event.title_text||notificationHeadline(event),800),
    body: pushText(event.body_text||body.body||'A task you follow has changed. Open TaskFlow to review it.',2400),
    url: body.task_id ? '/?task='+encodeURIComponent(body.task_id)+(body.event_id?'&event='+encodeURIComponent(body.event_id):'') : '/',
    notification_id: body.notification_id,
    tag: `taskflow-${String(body.event_id ?? body.task_code ?? 'update')}`,
  });

  let sent = 0;
  await Promise.all(devices.map(async device => {
    try {
      await webpush.sendNotification(device.subscription, payload, { TTL: 3600 });
      sent++;
    } catch (err) {
      const statusCode = Number(err?.statusCode ?? 0);
      if (statusCode === 404 || statusCode === 410) {
        await admin.from('tt_push_subscriptions').delete().eq('endpoint', device.endpoint);
      }
    }
  }));
  return { status: 200, body: { ok: true, sent } };
}

Deno.serve(async req => {
  const origin = req.headers.get('origin') ?? '';
  const responseOrigin = allowedOrigin || '*';
  if (req.method === 'OPTIONS') return new Response('ok', { headers: { ...corsHeaders, 'Access-Control-Allow-Origin': responseOrigin } });
  if (req.method !== 'POST') return json({ ok: false, error: 'POST required.' }, 405, responseOrigin);
  if (!supabaseUrl || !serviceKey) return json({ ok: false, error: 'Supabase function secrets are missing.' }, 503, responseOrigin);

  let body;
  try { body = await req.json(); }
  catch { return json({ ok: false, error: 'Invalid JSON body.' }, 400, responseOrigin); }
  if (body.action !== 'deliver' && origin !== allowedOrigin) return json({ ok: false, error: 'Origin not allowed.' }, 403, responseOrigin);

  try {
    const secrets = await taskflowSecrets();
    let result;
    if (body.action === 'create_session') result = await createSession(body);
    else if (body.action === 'revoke_session') result = await revokeSession(body);
    else if (body.action === 'subscribe') result = await subscribe(body);
    else if (body.action === 'unsubscribe') result = await unsubscribe(body);
    else if (body.action === 'deliver') result = await deliver(body, req.headers.get('x-taskflow-webhook-secret'), secrets);
    else return json({ ok: false, error: 'Unknown action.' }, 400, responseOrigin);
    return json(result.body, result.status, responseOrigin);
  } catch (error) {
    console.error('TaskFlow web-push request failed:', error);
    return json({ ok: false, error: 'Web push request failed.' }, 500, responseOrigin);
  }
});


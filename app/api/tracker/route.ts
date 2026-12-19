import { gateway, validSameOrigin } from '../../../lib/gateway.ts';

export const dynamic = 'force-dynamic';

const ALLOWED_ACTIONS = new Set([
  'report',
  'notification_settings',
  'notification_settings_save',
  'notifications',
  'notification_read',
  'bootstrap',
  'update_credentials',
  'query',
  'rpc',
  'upload',
  'push_subscribe',
  'push_unsubscribe',
]);

export async function POST(request: Request) {
  if (!validSameOrigin(request)) {
    return Response.json({ error: { message: 'Request origin is not allowed.' } }, { status: 403 });
  }
  if (!request.headers.get('content-type')?.includes('application/json')) {
    return Response.json({ error: { message: 'JSON required.' } }, { status: 415 });
  }
  if (Number(request.headers.get('content-length') || 0) > 12000000) {
    return Response.json({ error: { message: 'Attachment is too large.' } }, { status: 413 });
  }

  let body: unknown;
  try {
    const raw = await request.text();
    if (raw.length > 12000000) {
      return Response.json({ error: { message: 'Attachment is too large.' } }, { status: 413 });
    }
    body = JSON.parse(raw);
  } catch {
    return Response.json({ error: { message: 'Invalid request.' } }, { status: 400 });
  }

  if (!body || Array.isArray(body) || typeof body !== 'object') {
    return Response.json({ error: { message: 'Invalid request.' } }, { status: 400 });
  }

  const payload = body as Record<string, unknown>;
  if (!ALLOWED_ACTIONS.has(String(payload.action))) {
    return Response.json({ error: { message: 'Unsupported action.' } }, { status: 400 });
  }

  return gateway(payload, request);
}

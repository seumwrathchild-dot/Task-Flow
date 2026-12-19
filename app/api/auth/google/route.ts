import { isHttpsRequest, validSameOrigin } from '../../../../lib/gateway.ts';
import { responseSessionCookie } from '../../../../lib/session-cookie.mjs';
import { handleGoogleTokenSignIn } from '../../../../lib/taskflow-store.ts';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  if (!validSameOrigin(request)) {
    return Response.json({ error: { message: 'Request origin is not allowed.' } }, { status: 403 });
  }
  if (!request.headers.get('content-type')?.includes('application/json')) {
    return Response.json({ error: { message: 'JSON required.' } }, { status: 415 });
  }
  if (Number(request.headers.get('content-length') || 0) > 16384) {
    return Response.json({ error: { message: 'Invalid Google sign-in request.' } }, { status: 413 });
  }

  let body: { id_token?: unknown };
  try {
    const raw = await request.text();
    if (raw.length > 16384) {
      return Response.json({ error: { message: 'Invalid Google sign-in request.' } }, { status: 413 });
    }
    body = JSON.parse(raw) as { id_token?: unknown };
  } catch {
    return Response.json({ error: { message: 'Invalid Google sign-in request.' } }, { status: 400 });
  }

  if (!body || typeof body.id_token !== 'string' || !body.id_token.trim()) {
    return Response.json({ error: { message: 'Google sign-in token required.' } }, { status: 400 });
  }

  const result = await handleGoogleTokenSignIn(body.id_token.trim());
  if (!result.ok || !result.session_token || !result.profile) {
    return Response.json(
      { data: null, error: { message: result.error || 'Google sign-in failed.' } },
      { status: result.status || 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  return Response.json(
    { data: result.profile, error: null },
    {
      headers: {
        'Set-Cookie': responseSessionCookie(result.session_token, {
          clear: false,
          isHttps: isHttpsRequest(request),
          preview: false,
        }),
        'Cache-Control': 'no-store',
      },
    },
  );
}

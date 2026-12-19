import { gateway, isHttpsRequest, validSameOrigin } from '../../../../lib/gateway.ts';
import { responseSessionCookie } from '../../../../lib/session-cookie.mjs';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  if (!validSameOrigin(request)) {
    return Response.json({ error: { message: 'Request origin is not allowed.' } }, { status: 403 });
  }
  if (!request.headers.get('content-type')?.includes('application/json')) {
    return Response.json({ error: { message: 'JSON required.' } }, { status: 415 });
  }
  if (Number(request.headers.get('content-length') || 0) > 8192) {
    return Response.json({ error: { message: 'Invalid sign-in request.' } }, { status: 413 });
  }

  let body: { login_id?: unknown; password?: unknown };
  try {
    const raw = await request.text();
    if (raw.length > 8192) {
      return Response.json({ error: { message: 'Invalid sign-in request.' } }, { status: 413 });
    }
    body = JSON.parse(raw) as { login_id?: unknown; password?: unknown };
  } catch {
    return Response.json({ error: { message: 'Invalid sign-in request.' } }, { status: 400 });
  }

  if (!body || typeof body.login_id !== 'string' || typeof body.password !== 'string') {
    return Response.json({ error: { message: 'Enter your Login ID and password.' } }, { status: 400 });
  }

  const response = await gateway(
    { action: 'login', login_id: body.login_id, password: body.password },
    request,
  );
  const result = (await response.json()) as {
    data?: { profile?: unknown; session_token?: string };
    error?: { message?: string };
  };

  if (!response.ok || !result.data?.session_token) {
    return Response.json(
      { data: null, error: result.error || { message: 'Sign-in failed.' } },
      { status: response.status === 200 ? 500 : response.status, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  return Response.json(
    { data: result.data.profile, error: null },
    {
      headers: {
        'Set-Cookie': responseSessionCookie(result.data.session_token, {
          clear: false,
          isHttps: isHttpsRequest(request),
          preview: false,
        }),
        'Cache-Control': 'no-store',
      },
    },
  );
}

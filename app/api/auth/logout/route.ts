import { gateway, isHttpsRequest, validSameOrigin } from '../../../../lib/gateway.ts';
import { responseSessionCookie } from '../../../../lib/session-cookie.mjs';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  if (!validSameOrigin(request)) {
    return Response.json({ error: { message: 'Request origin is not allowed.' } }, { status: 403 });
  }

  const response = await gateway({ action: 'logout' }, request);
  const value = await response.json();

  return Response.json(value, {
    status: response.status,
    headers: {
      'Set-Cookie': responseSessionCookie('', {
        clear: true,
        isHttps: isHttpsRequest(request),
        preview: false,
      }),
      'Cache-Control': 'no-store',
    },
  });
}

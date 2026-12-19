import { postgresTaskflowGateway } from './taskflow-store.ts';

export function isHttpsRequest(request: Request): boolean {
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (forwardedProto) return forwardedProto === 'https';
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return false;
  }
}

function getExpectedOrigin(request: Request): string {
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const host = forwardedHost || request.headers.get('host')?.trim();
  if (host) {
    const proto = forwardedProto || (request.url.startsWith('https://') ? 'https' : 'http');
    return `${proto}://${host}`;
  }
  return new URL(request.url).origin;
}

export async function gateway(payload: Record<string, unknown>, request: Request): Promise<Response> {
  return postgresTaskflowGateway(payload, request);
}

export function validSameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  if (site === 'cross-site') return false;
  if (!origin) return true;
  const expectedOrigin = getExpectedOrigin(request);
  if (origin === expectedOrigin) return true;
  try {
    return origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

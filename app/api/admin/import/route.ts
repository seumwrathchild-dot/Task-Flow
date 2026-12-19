import { validSameOrigin } from '../../../../lib/gateway.ts';
import { importTaskflowSnapshot } from '../../../../lib/snapshot-import.ts';
import { getAuthenticatedUser } from '../../../../lib/taskflow-store.ts';

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function POST(request: Request): Promise<Response> {
  if (!validSameOrigin(request)) {
    return json({ error: { message: 'Invalid request origin.' } }, 403);
  }

  const contentType = request.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return json({ error: { message: 'Expected application/json snapshot payload.' } }, 415);
  }

  const user = await getAuthenticatedUser(request);
  if (!user) {
    return json({ error: { message: 'Authentication required.' } }, 401);
  }
  if (user.role !== 'admin') {
    return json({ error: { message: 'Only administrators can import TaskFlow snapshots.' } }, 403);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return json({ error: { message: 'Snapshot payload must be a JSON object.' } }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: { message: 'Malformed JSON snapshot payload.' } }, 400);
  }

  const url = new URL(request.url);
  const queryDryRun = url.searchParams.get('dry_run');
  const dryRunOverride =
    queryDryRun === '1' || queryDryRun === 'true'
      ? true
      : queryDryRun === '0' || queryDryRun === 'false'
        ? false
        : undefined;

  try {
    // Never pass attachmentsDir from HTTP requests — binary attachments over HTTP must arrive via data_base64.
    const summary = await importTaskflowSnapshot(body, user, {
      dryRun: dryRunOverride,
    });
    return json({ data: summary, error: null }, 200);
  } catch (error) {
    console.error('TaskFlow snapshot import failed:', error);
    const message = error instanceof Error ? error.message : 'Snapshot import failed.';
    return json({ data: null, error: { message } }, 400);
  }
}

import { getAttachmentBinary } from '../../../lib/taskflow-store.ts';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get('id') || '';
  const file = await getAttachmentBinary(id, request);
  if (file.status !== 200 || !file.data) {
    return Response.json(
      { error: file.error || 'Attachment unavailable.' },
      { status: file.status, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const safeName = (file.name || 'attachment').replace(/[^\w.\- ()]/g, '_');
  return new Response(new Uint8Array(file.data), {
    status: 200,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${safeName}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

export const dynamic = 'force-dynamic';

export async function POST() {
  return Response.json(
    {
      error: {
        message: 'External Supabase MCP gateway is disabled on this Cloud SQL clone.',
      },
    },
    { status: 501, headers: { 'Cache-Control': 'no-store' } },
  );
}

// TaskFlow uses Supabase via the server-side gateway (lib/gateway.ts), not Cloudflare D1.
export function getDb(): never {
  throw new Error(
    'Cloudflare D1 is not used in the AI Studio Node.js runtime. TaskFlow persists data via the Supabase gateway in lib/gateway.ts.',
  );
}

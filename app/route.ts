import html from '../lib/tracker.html?raw';
export const dynamic='force-dynamic';
export async function GET(request:Request) {
  if(import.meta.env.DEV&&new URL(request.url).searchParams.get('qa')==='mobile')return new Response('<!doctype html><html><head><title>TaskFlow mobile screen check</title></head><body style="margin:0;background:#d8d4ca;padding:20px"><iframe title="390px mobile screen" src="/" style="width:390px;height:844px;border:0;background:white"></iframe></body></html>',{headers:{'Content-Type':'text/html'}});
  return new Response(html,{headers:{
    'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin',
    'X-Robots-Tag':'noindex, nofollow',
    'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https://waltonbd.com; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'",
  }});
}

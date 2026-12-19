import 'dotenv/config';
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { POST as handleLogin } from './app/api/auth/login/route.ts';
import { POST as handleGoogleLogin } from './app/api/auth/google/route.ts';
import { POST as handleLogout } from './app/api/auth/logout/route.ts';
import { POST as handleTracker } from './app/api/tracker/route.ts';
import { GET as handleAttachment } from './app/api/attachment/route.ts';
import { POST as handleAdminImport } from './app/api/admin/import/route.ts';
import { POST as handleMcp } from './app/mcp/route.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TRACKER_HTML_PATH = path.resolve(__dirname, 'lib', 'tracker.html');
const PUBLIC_DIR = path.resolve(__dirname, 'public');
const DIST_DIR = path.resolve(__dirname, 'dist');
const IS_PROD = process.env.NODE_ENV === 'production' || Boolean(process.env.K_SERVICE);

// CSP permits optional Firebase Google Sign-In popup alongside same-origin Cloud SQL API routes
const TRACKER_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' https://apis.google.com https://accounts.google.com https://*.firebaseapp.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https://waltonbd.com https://*.googleusercontent.com; connect-src 'self' https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://*.firebaseapp.com https://accounts.google.com https://apis.google.com; frame-src 'self' https://*.firebaseapp.com https://accounts.google.com; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";

function toWebRequest(req: express.Request, rawBody?: Buffer): Request {
  const forwardedProto = req.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const proto = forwardedProto || req.protocol || 'http';
  const host = req.get('x-forwarded-host')?.split(',')[0]?.trim() || req.get('host') || 'localhost:3000';
  const url = `${proto}://${host}${req.originalUrl}`;

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const v of value) headers.append(key, v);
    } else {
      headers.set(key, value);
    }
  }
  if (!headers.has('x-forwarded-for') && req.ip) {
    headers.set('x-forwarded-for', req.ip);
  }

  const init: RequestInit = {
    method: req.method,
    headers,
  };

  if (req.method !== 'GET' && req.method !== 'HEAD' && rawBody !== undefined) {
    init.body = new Uint8Array(rawBody);
  }

  return new Request(url, init);
}

async function sendWebResponse(res: express.Response, webRes: Response): Promise<void> {
  res.status(webRes.status);
  webRes.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') {
      res.append('Set-Cookie', value);
    } else {
      res.setHeader(key, value);
    }
  });
  const arrayBuffer = await webRes.arrayBuffer();
  res.send(Buffer.from(arrayBuffer));
}

function adaptRouteHandler(handler: (request: Request) => Promise<Response>) {
  return async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    try {
      const rawBody = Buffer.isBuffer(req.body) ? req.body : undefined;
      const webRes = await handler(toWebRequest(req, rawBody));
      await sendWebResponse(res, webRes);
    } catch (err) {
      next(err);
    }
  };
}

let cachedProdBridgePath: string | null = null;

async function resolveBridgeScriptPath(): Promise<string> {
  if (!IS_PROD) return '/src/firebase/bridge.ts';
  if (cachedProdBridgePath) return cachedProdBridgePath;
  try {
    const manifestRaw = await fs.readFile(path.join(DIST_DIR, '.vite', 'manifest.json'), 'utf-8');
    const manifest = JSON.parse(manifestRaw) as Record<string, { file?: string }>;
    const entry = manifest['src/firebase/bridge.ts'];
    if (entry?.file) {
      cachedProdBridgePath = '/' + entry.file.replace(/^\/+/, '');
      return cachedProdBridgePath;
    }
  } catch {
    // Fallback to dev path if manifest is absent
  }
  return '/src/firebase/bridge.ts';
}

async function renderTrackerHtml(req: express.Request, res: express.Response): Promise<void> {
  if (!IS_PROD && req.query.qa === 'mobile') {
    res
      .status(200)
      .setHeader('Content-Type', 'text/html; charset=utf-8')
      .send(
        '<!doctype html><html><head><title>TaskFlow mobile screen check</title></head><body style="margin:0;background:#d8d4ca;padding:20px"><iframe title="390px mobile screen" src="/" style="width:390px;height:844px;border:0;background:white"></iframe></body></html>',
      );
    return;
  }

  let html = await fs.readFile(TRACKER_HTML_PATH, 'utf-8');
  const bridgeSrc = await resolveBridgeScriptPath();
  if (bridgeSrc !== '/src/firebase/bridge.ts') {
    html = html.replace('/src/firebase/bridge.ts', bridgeSrc);
  }

  res
    .status(200)
    .setHeader('Content-Type', 'text/html; charset=utf-8')
    .setHeader('Cache-Control', 'no-store')
    .setHeader('X-Content-Type-Options', 'nosniff')
    .setHeader('Referrer-Policy', 'same-origin')
    .setHeader('X-Robots-Tag', 'noindex, nofollow')
    .setHeader('Content-Security-Policy', TRACKER_CSP)
    .send(html);
}

async function startServer() {
  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');

  app.get('/service-worker.js', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(PUBLIC_DIR, 'service-worker.js'));
  });

  app.use(express.static(PUBLIC_DIR, { index: false }));

  if (IS_PROD) {
    app.use(express.static(DIST_DIR, { index: false }));
  }

  const smallRawBody = express.raw({ type: '*/*', limit: '16kb' });
  const trackerRawBody = express.raw({ type: '*/*', limit: '12mb' });
  const importRawBody = express.raw({ type: '*/*', limit: '64mb' });

  app.get(['/', '/login'], (req, res, next) => {
    renderTrackerHtml(req, res).catch(next);
  });

  app.post('/api/auth/login', smallRawBody, adaptRouteHandler(handleLogin));
  app.post('/api/auth/google', smallRawBody, adaptRouteHandler(handleGoogleLogin));
  app.post('/api/auth/logout', adaptRouteHandler(handleLogout));
  app.post('/api/tracker', trackerRawBody, adaptRouteHandler(handleTracker));
  app.post('/api/admin/import', importRawBody, adaptRouteHandler(handleAdminImport));
  app.get('/api/attachment', adaptRouteHandler(handleAttachment));
  app.post('/mcp', smallRawBody, adaptRouteHandler(handleMcp));

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom',
    });
    app.use(vite.middlewares);
  }

  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err?.type === 'entity.too.large') {
      res.status(413).json({ error: { message: 'Request is too large.' } });
      return;
    }
    console.error('TaskFlow server error:', err?.message || err);
    res.status(500).json({ error: { message: 'Internal server error.' } });
  });

  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`TaskFlow CSM server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();

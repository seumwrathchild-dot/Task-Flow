import crypto from 'node:crypto';
import { and, desc, eq, inArray, lt, lte, ne, or, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  activityEvents,
  attachments,
  dailyGrids,
  notificationTemplateAudit,
  notificationTemplates,
  notifications,
  profiles,
  sessions,
  taskUpdates,
  tasks,
} from '../src/db/schema.ts';
import { adminAuth } from '../src/lib/firebase-admin.ts';
import { SESSION_SECONDS, readRequestSessionCookie } from './session-cookie.mjs';
import { isHttpsRequest } from './gateway.ts';

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB per object in PostgreSQL bytea
const BOOTSTRAPPED_ADMIN_EMAIL = 'seumwrathchild@gmail.com';

interface SeedMember {
  id: string;
  name: string;
  loginId: string;
  role: 'admin' | 'member';
  email: string | null;
}

export const INITIAL_MEMBERS: SeedMember[] = [
  { id: 'usr_nevada', name: 'Seum', loginId: 'NEVADA', role: 'admin', email: BOOTSTRAPPED_ADMIN_EMAIL },
  { id: 'usr_arif', name: 'Arif', loginId: 'Arif', role: 'member', email: null },
  { id: 'usr_habibur', name: 'Habibur Rahman', loginId: 'HabiburRahman', role: 'member', email: null },
  { id: 'usr_kazi', name: 'Kazi', loginId: 'Kazi', role: 'member', email: null },
  { id: 'usr_moktar', name: 'Moktar', loginId: 'Moktar', role: 'member', email: null },
  { id: 'usr_munzurul', name: 'Munzurul', loginId: 'Munzurul', role: 'member', email: null },
  { id: 'usr_shankar', name: 'Shankar', loginId: 'Shankar', role: 'member', email: null },
  { id: 'usr_shariful', name: 'Shariful', loginId: 'Shariful', role: 'member', email: null },
  { id: 'usr_skmustafy', name: 'SKMustafy', loginId: 'SKMustafy', role: 'member', email: null },
  { id: 'usr_tonmoy', name: 'Tonmoy', loginId: 'Tonmoy', role: 'member', email: null },
  { id: 'usr_towfik', name: 'Towfik', loginId: 'Towfik', role: 'member', email: null },
];

const DEFAULT_TEMPLATES = [
  {
    event_type: 'task_created',
    title_template: '{Changer Name} assigned a new task',
    body_template: '{Task Name} — {Change Details}',
    revision: 0,
  },
  {
    event_type: 'comment_insert',
    title_template: '{Changer Name} posted an update',
    body_template: '{Task Name}: {Change Details}',
    revision: 0,
  },
  {
    event_type: 'status_changed',
    title_template: '{Changer Name} updated task status',
    body_template: '{Task Name} — {Change Details}',
    revision: 0,
  },
  {
    event_type: 'management_approved',
    title_template: '{Changer Name} closed task',
    body_template: '{Task Name} — {Change Details}',
    revision: 0,
  },
  {
    event_type: 'reassigned',
    title_template: '{Changer Name} reassigned a task',
    body_template: '{Task Name} ({Contributor Names}) — {Change Details}',
    revision: 0,
  },
];

export interface PublicProfile {
  id: string;
  name: string;
  login_id: string;
  email: string | null;
  role: 'admin' | 'member';
  created_at: string;
}

const loginFailures = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(key: string): boolean {
  const now = Date.now();
  const entry = loginFailures.get(key);
  if (!entry || now > entry.resetAt) return true;
  return entry.count < 15;
}

function recordLoginFailure(key: string): void {
  const now = Date.now();
  const entry = loginFailures.get(key);
  if (!entry || now > entry.resetAt) {
    loginFailures.set(key, { count: 1, resetAt: now + 15 * 60 * 1000 });
  } else {
    entry.count += 1;
  }
}

function clearLoginFailure(key: string): void {
  loginFailures.delete(key);
}

export function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(plain: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(plain, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`.slice(0, 64);
}

function todayDhaka(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function sanitizeHashtags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const unique = new Set<string>();
  for (const t of tags) {
    const clean = String(t || '')
      .trim()
      .replace(/^#+/, '')
      .toLowerCase()
      .slice(0, 64);
    if (clean) unique.add(clean);
    if (unique.size >= 20) break;
  }
  return Array.from(unique);
}

function dateToIso(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

let seedPromise: Promise<void> | null = null;
let seededDone = false;

export async function ensureSeeded(): Promise<void> {
  if (seededDone) return;
  if (seedPromise) return seedPromise;
  seedPromise = (async () => {
    try {
      const existing = await db.select({ id: profiles.id }).from(profiles).limit(1);
      if (existing.length === 0) {
        const now = new Date();
        const adminEnvPw = process.env['TASKFLOW_ADMIN_PASSWORD']?.trim();
        await db
          .insert(profiles)
          .values(
            INITIAL_MEMBERS.map((m) => ({
              id: m.id,
              name: m.name,
              loginId: m.loginId,
              email: m.email,
              role: m.role,
              passwordHash: hashPassword(m.role === 'admin' && adminEnvPw ? adminEnvPw : m.loginId),
              createdAt: now,
              updatedAt: now,
            })),
          )
          .onConflictDoNothing();
      }
      seededDone = true;
    } catch (error) {
      seedPromise = null;
      console.error('Database seed failed:', error);
      throw new Error('Database initialization failed. Please try again later.', { cause: error });
    }
  })();
  return seedPromise;
}

function toPublicProfile(row: typeof profiles.$inferSelect): PublicProfile {
  return {
    id: row.id,
    name: row.name,
    login_id: row.loginId,
    email: row.email ?? null,
    role: row.role === 'admin' ? 'admin' : 'member',
    created_at: dateToIso(row.createdAt) || new Date().toISOString(),
  };
}

async function createSession(userId: string): Promise<string> {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_SECONDS * 1000);
  await db.delete(sessions).where(lt(sessions.expiresAt, now));
  await db.insert(sessions).values({
    tokenHash,
    userId,
    expiresAt,
    createdAt: now,
  });
  return token;
}

export async function getAuthenticatedUser(request: Request): Promise<PublicProfile | null> {
  const token = readRequestSessionCookie(request.headers.get('cookie') || '', {
    isHttps: isHttpsRequest(request),
    preview: false,
  });
  if (!token) return null;
  await ensureSeeded();
  const tokenHash = sha256Hex(token);
  const rows = await db
    .select({
      profile: profiles,
      expiresAt: sessions.expiresAt,
    })
    .from(sessions)
    .innerJoin(profiles, eq(profiles.id, sessions.userId))
    .where(eq(sessions.tokenHash, tokenHash))
    .limit(1);

  const match = rows[0];
  if (!match) return null;
  if (match.expiresAt.getTime() < Date.now()) {
    await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
    return null;
  }
  return toPublicProfile(match.profile);
}

async function getDirectoryMap(): Promise<Map<string, { id: string; name: string; role: 'admin' | 'member' }>> {
  const rows = await db
    .select({ id: profiles.id, name: profiles.name, role: profiles.role })
    .from(profiles);
  return new Map(
    rows.map((r) => [r.id, { id: r.id, name: r.name, role: r.role === 'admin' ? 'admin' : 'member' }]),
  );
}

async function assignedNamesFor(assignees: string[], fallbackUid?: string): Promise<string> {
  const dir = await getDirectoryMap();
  const ids = assignees.length ? assignees : fallbackUid ? [fallbackUid] : [];
  return ids.map((id) => dir.get(id)?.name || 'Team member').join(', ').slice(0, 1000) || 'Unassigned';
}

async function getAllAdminIds(): Promise<string[]> {
  const rows = await db
    .select({ id: profiles.id })
    .from(profiles)
    .where(eq(profiles.role, 'admin'));
  return rows.map((r) => r.id);
}

function serializeTask(
  row: typeof tasks.$inferSelect,
  dir: Map<string, { id: string; name: string; role: string }>,
) {
  const assignees = Array.isArray(row.assignees) && row.assignees.length ? row.assignees : [row.assignedTo];
  const assignedTo = row.assignedTo || assignees[0] || '';
  const assignee = dir.get(assignedTo);
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    details: row.details ?? null,
    status: row.status,
    assigned_to: assignedTo,
    assignees,
    assignee: assignee ? { id: assignee.id, name: assignee.name } : null,
    created_by: row.createdBy ?? '',
    management_assigned: Boolean(row.managementAssigned),
    hashtags: Array.isArray(row.hashtags) ? row.hashtags : [],
    deadline: row.deadline ?? null,
    created_at: dateToIso(row.createdAt) || new Date().toISOString(),
    updated_at: dateToIso(row.updatedAt) || new Date().toISOString(),
    completed_at: dateToIso(row.completedAt),
    closed_at: dateToIso(row.closedAt),
    last_update_at: dateToIso(row.lastUpdateAt),
  };
}

function serializeUpdate(row: typeof taskUpdates.$inferSelect) {
  return {
    id: row.id,
    task_id: row.taskId,
    note: row.note,
    entry_date: row.entryDate,
    kind: row.kind,
    grid_data: row.gridData ?? null,
    attachment_url: row.attachmentId ? `/api/attachment?id=${encodeURIComponent(row.attachmentId)}` : null,
    attachment_name: row.attachmentName ?? null,
    created_by: row.createdBy ?? '',
    created_at: dateToIso(row.createdAt) || new Date().toISOString(),
    updated_at: dateToIso(row.updatedAt) || new Date().toISOString(),
  };
}

function applyClientFilters<T extends Record<string, any>>(
  rows: T[],
  filters: Array<{ c: string; op: string; v: any }> = [],
  orders: Array<{ c: string; asc?: boolean }> = [],
  maxLimit = 1000,
): T[] {
  let out = rows.filter((row) =>
    filters.every((f) => {
      if (f.op === 'eq') return row[f.c] === f.v;
      if (f.op === 'in') return Array.isArray(f.v) && f.v.includes(row[f.c]);
      if (f.op === 'contains') {
        const arr = Array.isArray(row[f.c]) ? row[f.c] : [];
        const needle = Array.isArray(f.v) ? f.v : [f.v];
        return needle.some((v) => arr.includes(v));
      }
      return true;
    }),
  );

  for (let i = orders.length - 1; i >= 0; i--) {
    const o = orders[i];
    const dir = o.asc === false ? -1 : 1;
    out = [...out].sort((a, b) => String(a[o.c] ?? '').localeCompare(String(b[o.c] ?? '')) * dir);
  }
  return out.slice(0, maxLimit);
}

async function logActivity(
  actor: PublicProfile,
  params: {
    task_id: string;
    task_code: string;
    task_name: string;
    assignees: string[];
    event_type: string;
    update_text: string;
  },
): Promise<void> {
  const assignedNames = await assignedNamesFor(params.assignees);
  const now = new Date();
  await db.insert(activityEvents).values({
    id: makeId('evt'),
    taskId: params.task_id,
    taskCode: params.task_code.slice(0, 40),
    taskName: params.task_name.slice(0, 500),
    assignedNames,
    eventType: params.event_type,
    actorId: actor.id,
    actorName: actor.name.slice(0, 200),
    updateText: String(params.update_text || '').slice(0, 20000),
    sourceKind: 'live',
    createdAt: now,
    capturedAt: now,
  });
}

async function notifyUsers(
  actor: PublicProfile,
  params: {
    task_id: string;
    task_code: string;
    task_name: string;
    event_type: string;
    title: string;
    body: string;
    recipients: string[];
  },
): Promise<void> {
  const eventId = makeId('nevt');
  const uniqueRecipients = Array.from(new Set(params.recipients)).filter((id) => id && id !== actor.id);
  if (!uniqueRecipients.length) return;
  const now = new Date();
  await db.insert(notifications).values(
    uniqueRecipients.slice(0, 50).map((recipientId) => ({
      id: makeId('ntf'),
      eventId,
      recipientId,
      taskId: params.task_id,
      taskCode: params.task_code.slice(0, 40),
      taskName: params.task_name.slice(0, 500),
      eventType: params.event_type.slice(0, 64),
      title: params.title.slice(0, 300),
      body: params.body.slice(0, 1000),
      actorId: actor.id,
      actorName: actor.name.slice(0, 200),
      readAt: null,
      createdAt: now,
    })),
  );
}

function isTaskAssignee(row: typeof tasks.$inferSelect, uid: string): boolean {
  const list = Array.isArray(row.assignees) ? row.assignees : [];
  return row.assignedTo === uid || list.includes(uid);
}

function jsonResp(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function handleGoogleTokenSignIn(idToken: string): Promise<{
  ok: boolean;
  status: number;
  profile?: PublicProfile;
  session_token?: string;
  error?: string;
}> {
  if (!idToken || idToken.length > 8192) {
    return { ok: false, status: 400, error: 'Missing Google sign-in token.' };
  }

  let decoded;
  try {
    decoded = await adminAuth.verifyIdToken(idToken);
  } catch (error) {
    console.error('Firebase ID token verification failed:', error);
    return { ok: false, status: 401, error: 'Google sign-in token could not be verified.' };
  }

  const email = String(decoded.email || '').trim().toLowerCase();
  if (!email || !decoded.email_verified) {
    return { ok: false, status: 403, error: 'A verified Google email address is required.' };
  }

  try {
    await ensureSeeded();
    const matched = await db
      .select()
      .from(profiles)
      .where(sql`lower(${profiles.email}) = ${email}`)
      .limit(1);

    const row = matched[0];
    if (!row) {
      return {
        ok: false,
        status: 403,
        error: `No TaskFlow member account is linked to ${email}. Sign in with your Login ID and password instead.`,
      };
    }

    if (row.firebaseUid !== decoded.uid) {
      await db
        .update(profiles)
        .set({ firebaseUid: decoded.uid, updatedAt: new Date() })
        .where(eq(profiles.id, row.id));
    }

    const session_token = await createSession(row.id);
    return { ok: true, status: 200, profile: toPublicProfile(row), session_token };
  } catch (error) {
    console.error('Google sign-in DB lookup failed:', error);
    return { ok: false, status: 500, error: 'Sign-in service temporarily unavailable.' };
  }
}

export async function getAttachmentBinary(
  attachmentId: string,
  request: Request,
): Promise<{ status: number; error?: string; name?: string; mime_type?: string; data?: Buffer }> {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return { status: 401, error: 'Sign in required.' };
    if (!attachmentId || attachmentId.length > 200) return { status: 400, error: 'Invalid attachment ID.' };

    let rows = await db
      .select()
      .from(attachments)
      .where(or(eq(attachments.id, attachmentId), eq(attachments.updateId, attachmentId)))
      .limit(1);
    let att = rows[0];

    // Fallback: if caller passed a task_updates.id whose attachment was linked via attachment_id or attachment_storage_path
    if (!att) {
      const updRows = await db
        .select({
          attachmentId: taskUpdates.attachmentId,
          attachmentStoragePath: taskUpdates.attachmentStoragePath,
        })
        .from(taskUpdates)
        .where(eq(taskUpdates.id, attachmentId))
        .limit(1);
      const upd = updRows[0];
      if (upd?.attachmentId) {
        rows = await db.select().from(attachments).where(eq(attachments.id, upd.attachmentId)).limit(1);
        att = rows[0];
      } else if (upd?.attachmentStoragePath) {
        rows = await db
          .select()
          .from(attachments)
          .where(eq(attachments.storagePath, upd.attachmentStoragePath))
          .limit(1);
        att = rows[0];
      }
    }

    if (!att) return { status: 404, error: 'Attachment not found.' };

    if (user.role !== 'admin' && att.uploadedBy !== user.id) {
      let taskId = att.taskId;
      if (!taskId) {
        const linked = await db
          .select({ taskId: taskUpdates.taskId })
          .from(taskUpdates)
          .where(or(eq(taskUpdates.attachmentId, att.id), eq(taskUpdates.id, att.updateId || '')))
          .limit(1);
        taskId = linked[0]?.taskId ?? null;
      }
      if (!taskId) return { status: 403, error: 'Access denied.' };
      const taskRows = await db.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
      const task = taskRows[0];
      if (!task || !isTaskAssignee(task, user.id)) {
        return { status: 403, error: 'Access denied.' };
      }
    }

    return {
      status: 200,
      name: att.name,
      mime_type: att.mimeType,
      data: Buffer.isBuffer(att.data) ? att.data : Buffer.from(att.data),
    };
  } catch (error) {
    console.error('Attachment fetch failed:', error);
    return { status: 500, error: 'Attachment could not be loaded.' };
  }
}

export async function postgresTaskflowGateway(
  payload: Record<string, unknown>,
  request: Request,
): Promise<Response> {
  try {
    await ensureSeeded();
    const action = String(payload.action || '');

    // ---------- AUTH: LOGIN ----------
    if (action === 'login') {
      const loginId = String(payload.login_id || '').trim();
      const password = String(payload.password || '');
      const clientIp =
        request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
        request.headers.get('cf-connecting-ip')?.trim() ||
        'local';
      const rateKey = `${clientIp}:${loginId.toLowerCase()}`;

      if (!checkRateLimit(rateKey)) {
        return jsonResp(
          { data: null, error: { message: 'Too many failed sign-in attempts. Try again in 15 minutes.' } },
          429,
        );
      }

      if (!loginId || !password) {
        return jsonResp({ data: null, error: { message: 'Enter your Login ID and password.' } }, 400);
      }

      const found = await db
        .select()
        .from(profiles)
        .where(sql`lower(${profiles.loginId}) = ${loginId.toLowerCase()}`)
        .limit(1);
      const userRow = found[0];

      if (!userRow || !verifyPassword(password, userRow.passwordHash)) {
        recordLoginFailure(rateKey);
        return jsonResp({ data: null, error: { message: 'Incorrect Login ID or password.' } }, 401);
      }

      clearLoginFailure(rateKey);
      const sessionToken = await createSession(userRow.id);
      return jsonResp({
        data: {
          profile: toPublicProfile(userRow),
          session_token: sessionToken,
        },
        error: null,
      });
    }

    // ---------- AUTH: LOGOUT ----------
    if (action === 'logout') {
      const token = readRequestSessionCookie(request.headers.get('cookie') || '', {
        isHttps: isHttpsRequest(request),
        preview: false,
      });
      if (token) {
        await db.delete(sessions).where(eq(sessions.tokenHash, sha256Hex(token)));
      }
      return jsonResp({ data: { ok: true }, error: null });
    }

    // ---------- REQUIRE AUTH FOR ALL OTHER ACTIONS ----------
    const user = await getAuthenticatedUser(request);
    if (!user) {
      return jsonResp({ data: null, error: { message: 'Please sign in to continue.' } }, 401);
    }
    const isAdmin = user.role === 'admin';

    // ---------- BOOTSTRAP ----------
    if (action === 'bootstrap') {
      return jsonResp({ data: user, error: null });
    }

    // ---------- UPDATE OWN CREDENTIALS ----------
    if (action === 'update_credentials') {
      const cleanName = String(payload.name || '').trim().slice(0, 200);
      const cleanLogin = String(payload.login_id || '').trim().slice(0, 100);
      const currentPassword = String(payload.current_password || '');
      const newPassword = String(payload.new_password || '');

      if (!cleanName || !cleanLogin) {
        return jsonResp({ data: null, error: { message: 'Display name and Login ID are required.' } }, 400);
      }

      const existingRows = await db.select().from(profiles).where(eq(profiles.id, user.id)).limit(1);
      const existing = existingRows[0];
      if (!existing) return jsonResp({ data: null, error: { message: 'Account not found.' } }, 404);

      const conflicts = await db
        .select({ id: profiles.id })
        .from(profiles)
        .where(and(sql`lower(${profiles.loginId}) = ${cleanLogin.toLowerCase()}`, ne(profiles.id, user.id)))
        .limit(1);
      if (conflicts.length > 0) {
        return jsonResp({ data: null, error: { message: 'That Login ID is already used by another member.' } }, 409);
      }

      let nextHash = existing.passwordHash;
      if (newPassword) {
        if (newPassword.length < 4 || newPassword.length > 128) {
          return jsonResp({ data: null, error: { message: 'New password must be 4 to 128 characters.' } }, 400);
        }
        if (!currentPassword || !verifyPassword(currentPassword, existing.passwordHash)) {
          return jsonResp({ data: null, error: { message: 'Current password is incorrect.' } }, 403);
        }
        nextHash = hashPassword(newPassword);
      }

      const updatedRows = await db
        .update(profiles)
        .set({
          name: cleanName,
          loginId: cleanLogin,
          passwordHash: nextHash,
          updatedAt: new Date(),
        })
        .where(eq(profiles.id, user.id))
        .returning();

      return jsonResp({ data: toPublicProfile(updatedRows[0]), error: null });
    }

    // ---------- UPLOAD ATTACHMENT (PostgreSQL bytea) ----------
    if (action === 'upload') {
      const base64 = String(payload.base64 || '');
      const buf = Buffer.from(base64, 'base64');
      if (!buf.length || buf.length > MAX_ATTACHMENT_BYTES) {
        return jsonResp({ data: null, error: { message: 'Attachment must be between 1 byte and 10 MB.' } }, 400);
      }
      const name = String(payload.name || 'attachment').replace(/[\r\n"]/g, '_').slice(0, 250);
      const mime = String(payload.type || 'application/octet-stream')
        .replace(/[^a-zA-Z0-9/+.-]/g, '')
        .slice(0, 100);
      const attId = makeId('att');
      await db.insert(attachments).values({
        id: attId,
        taskId: null,
        updateId: null,
        uploadedBy: user.id,
        storagePath: null,
        name,
        mimeType: mime,
        sizeBytes: buf.length,
        data: buf,
        createdAt: new Date(),
      });
      return jsonResp({ data: { url: `/api/attachment?id=${encodeURIComponent(attId)}`, name }, error: null });
    }

    // ---------- QUERY ----------
    if (action === 'query') {
      const table = String(payload.table || '');
      const op = String(payload.op || 'select');
      const filters = (Array.isArray(payload.filters) ? payload.filters : []) as Array<{ c: string; op: string; v: any }>;
      const orders = (Array.isArray(payload.orders) ? payload.orders : []) as Array<{ c: string; asc?: boolean }>;
      const values = (payload.values && typeof payload.values === 'object' ? payload.values : {}) as Record<string, any>;
      const single = Boolean(payload.single);
      const maxLimit = Math.min(Number(payload.limit) || 500, 1000);

      // ----- tt_profiles -----
      if (table === 'tt_profiles') {
        if (op === 'select') {
          const allRows = await db.select().from(profiles);
          const projected = allRows.map((r) => ({
            id: r.id,
            name: r.name,
            login_id: isAdmin || r.id === user.id ? r.loginId : '',
            email: isAdmin || r.id === user.id ? (r.email ?? null) : null,
            role: r.role === 'admin' ? 'admin' : 'member',
            created_at: dateToIso(r.createdAt) || new Date().toISOString(),
          }));
          const filtered = applyClientFilters(projected, filters, orders, maxLimit);
          return jsonResp({ data: single ? filtered[0] || null : filtered, error: null });
        }

        if (op === 'update') {
          if (!isAdmin) return jsonResp({ data: null, error: { message: 'Only admins can update members.' } }, 403);
          const targetId = String(filters.find((f) => f.c === 'id')?.v || '');
          if (!targetId) return jsonResp({ data: null, error: { message: 'Member ID required.' } }, 400);
          if (targetId === user.id && values.role && values.role !== 'admin') {
            return jsonResp({ data: null, error: { message: 'You cannot remove your own admin access.' } }, 400);
          }
          const cleanName = String(values.name || '').trim().slice(0, 200);
          const cleanLogin = String(values.login_id || '').trim().slice(0, 100);
          const nextRole: 'admin' | 'member' = values.role === 'admin' ? 'admin' : 'member';
          if (!cleanName || !cleanLogin) {
            return jsonResp({ data: null, error: { message: 'Name and Login ID are required.' } }, 400);
          }
          const conflicts = await db
            .select({ id: profiles.id })
            .from(profiles)
            .where(and(sql`lower(${profiles.loginId}) = ${cleanLogin.toLowerCase()}`, ne(profiles.id, targetId)))
            .limit(1);
          if (conflicts.length > 0) {
            return jsonResp({ data: null, error: { message: 'That Login ID is already taken.' } }, 409);
          }
          await db
            .update(profiles)
            .set({ name: cleanName, loginId: cleanLogin, role: nextRole, updatedAt: new Date() })
            .where(eq(profiles.id, targetId));
          return jsonResp({ data: [{ id: targetId, name: cleanName, login_id: cleanLogin, role: nextRole }], error: null });
        }

        if (op === 'delete') {
          if (!isAdmin) return jsonResp({ data: null, error: { message: 'Only admins can remove members.' } }, 403);
          const targetId = String(filters.find((f) => f.c === 'id')?.v || '');
          if (!targetId) return jsonResp({ data: null, error: { message: 'Member ID required.' } }, 400);
          if (targetId === user.id) {
            return jsonResp({ data: null, error: { message: 'You cannot remove your own account.' } }, 400);
          }
          const allTasks = await db.select().from(tasks);
          if (allTasks.some((t) => isTaskAssignee(t, targetId))) {
            return jsonResp({ data: null, error: { message: 'Reassign this member’s tasks before removing them.' } }, 400);
          }
          await db.delete(profiles).where(eq(profiles.id, targetId));
          return jsonResp({ data: [{ id: targetId }], error: null });
        }
      }

      // ----- tt_tasks -----
      if (table === 'tt_tasks') {
        const dir = await getDirectoryMap();

        if (op === 'select') {
          const allRows = await db.select().from(tasks);
          const visible = isAdmin ? allRows : allRows.filter((r) => isTaskAssignee(r, user.id));
          const serialized = visible.map((r) => serializeTask(r, dir));
          const filtered = applyClientFilters(serialized, filters, orders, maxLimit);
          return jsonResp({ data: single ? filtered[0] || null : filtered, error: null });
        }

        if (op === 'insert') {
          const name = String(values.name || '').trim().slice(0, 500);
          if (!name) return jsonResp({ data: null, error: { message: 'Enter a task name.' } }, 400);
          const details = values.details ? String(values.details).trim().slice(0, 10000) : null;
          const deadline =
            values.deadline && /^\d{4}-\d{2}-\d{2}$/.test(String(values.deadline)) ? String(values.deadline) : null;
          const hashtags = sanitizeHashtags(values.hashtags);
          const assignees =
            isAdmin && Array.isArray(values.assignees) && values.assignees.length
              ? Array.from(new Set<string>(values.assignees.map((x: unknown) => String(x)).filter(Boolean))).slice(0, 50)
              : [user.id];

          const id = makeId('task');
          const code = `TSK-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
          const now = new Date();
          const inserted = await db
            .insert(tasks)
            .values({
              id,
              code,
              name,
              details,
              status: 'open',
              assignedTo: assignees[0],
              assignees,
              createdBy: user.id,
              lastChangedBy: user.id,
              managementAssigned: isAdmin,
              hashtags,
              deadline,
              createdAt: now,
              updatedAt: now,
            })
            .returning();

          await logActivity(user, {
            task_id: id,
            task_code: code,
            task_name: name,
            assignees,
            event_type: 'task_created',
            update_text: details || name,
          });
          await notifyUsers(user, {
            task_id: id,
            task_code: code,
            task_name: name,
            event_type: 'task_created',
            title: `${user.name} assigned a new task`,
            body: `${code} · ${name}`,
            recipients: assignees,
          });

          return jsonResp({ data: [serializeTask(inserted[0], dir)], error: null });
        }

        if (op === 'update') {
          const taskId = String(filters.find((f) => f.c === 'id')?.v || '');
          if (!taskId) return jsonResp({ data: null, error: { message: 'Task ID required.' } }, 400);
          const existingRows = await db.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
          const existing = existingRows[0];
          if (!existing) return jsonResp({ data: null, error: { message: 'Task not found.' } }, 404);
          if (!isAdmin && !isTaskAssignee(existing, user.id)) {
            return jsonResp({ data: null, error: { message: 'Access denied.' } }, 403);
          }
          if (!isAdmin && ['completed', 'closed', 'management_complete'].includes(existing.status)) {
            return jsonResp(
              { data: null, error: { message: 'Completed or closed tasks require management review.' } },
              403,
            );
          }

          const now = new Date();
          let nextStatus = existing.status;
          let completedAt = existing.completedAt;
          let closedAt = existing.closedAt;
          let nextName = existing.name;
          let nextDetails = existing.details;
          let nextDeadline = existing.deadline;
          let nextHashtags = Array.isArray(existing.hashtags) ? existing.hashtags : [];
          let nextAssignees = Array.isArray(existing.assignees) ? existing.assignees : [existing.assignedTo];
          let nextMgmtAssigned = existing.managementAssigned;
          let eventType = 'task_updated';
          let eventText = '';

          if ('status' in values) {
            const requested = String(values.status);
            if (!['open', 'in_progress', 'completed', 'closed', 'management_complete'].includes(requested)) {
              return jsonResp({ data: null, error: { message: 'Invalid status.' } }, 400);
            }
            if (!isAdmin && !['open', 'in_progress', 'completed'].includes(requested)) {
              return jsonResp({ data: null, error: { message: 'Only management can close or approve tasks.' } }, 403);
            }
            nextStatus = requested;
            completedAt = requested === 'completed' ? now : null;
            if (isAdmin && ['closed', 'management_complete'].includes(requested)) closedAt = now;
            if (isAdmin && ['open', 'in_progress'].includes(requested)) closedAt = null;
            eventType = 'status_changed';
            eventText = `Status changed from ${existing.status} to ${requested}`;
          } else {
            if ('name' in values) {
              const clean = String(values.name || '').trim().slice(0, 500);
              if (!clean) return jsonResp({ data: null, error: { message: 'Enter a valid task name.' } }, 400);
              nextName = clean;
            }
            if ('details' in values) {
              nextDetails = values.details ? String(values.details).trim().slice(0, 10000) : null;
            }
            if ('deadline' in values) {
              nextDeadline =
                values.deadline && /^\d{4}-\d{2}-\d{2}$/.test(String(values.deadline)) ? String(values.deadline) : null;
            }
            if ('hashtags' in values) {
              nextHashtags = sanitizeHashtags(values.hashtags);
            }
            if ('assignees' in values) {
              if (!isAdmin) return jsonResp({ data: null, error: { message: 'Only management can change assignees.' } }, 403);
              const list = Array.from(
                new Set<string>(
                  (Array.isArray(values.assignees) ? values.assignees : []).map((x: unknown) => String(x)).filter(Boolean),
                ),
              ).slice(0, 50);
              if (!list.length) return jsonResp({ data: null, error: { message: 'Select at least one assignee.' } }, 400);
              nextAssignees = list;
              nextMgmtAssigned = true;
              eventType = 'assigned';
              eventText = `Assigned to ${await assignedNamesFor(list)}`;
            }
            if (!eventText) eventText = String(values.name || values.details || 'Updated task details');
          }

          await db
            .update(tasks)
            .set({
              name: nextName,
              details: nextDetails,
              status: nextStatus,
              assignedTo: nextAssignees[0],
              assignees: nextAssignees,
              lastChangedBy: user.id,
              managementAssigned: nextMgmtAssigned,
              hashtags: nextHashtags,
              deadline: nextDeadline,
              updatedAt: now,
              completedAt,
              closedAt,
            })
            .where(eq(tasks.id, taskId));

          await logActivity(user, {
            task_id: taskId,
            task_code: existing.code,
            task_name: nextName,
            assignees: nextAssignees,
            event_type: eventType,
            update_text: eventText,
          });
          const adminIds = nextStatus === 'completed' ? await getAllAdminIds() : [];
          await notifyUsers(user, {
            task_id: taskId,
            task_code: existing.code,
            task_name: nextName,
            event_type: eventType,
            title: `${user.name} updated ${existing.code}`,
            body: `${nextName} — ${eventText}`,
            recipients: [...nextAssignees, ...adminIds],
          });

          return jsonResp({ data: [{ id: taskId }], error: null });
        }

        if (op === 'delete') {
          if (!isAdmin) return jsonResp({ data: null, error: { message: 'Only management can remove tasks.' } }, 403);
          const taskId = String(filters.find((f) => f.c === 'id')?.v || '');
          const existingRows = await db.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
          const existing = existingRows[0];
          if (existing) {
            await db.delete(tasks).where(eq(tasks.id, taskId));
            await logActivity(user, {
              task_id: taskId,
              task_code: existing.code,
              task_name: existing.name,
              assignees: Array.isArray(existing.assignees) ? existing.assignees : [existing.assignedTo],
              event_type: 'task_deleted',
              update_text: `Deleted task ${existing.code}`,
            });
          }
          return jsonResp({ data: [{ id: taskId }], error: null });
        }
      }

      // ----- tt_task_updates -----
      if (table === 'tt_task_updates') {
        if (op === 'select') {
          const taskEq = filters.find((f) => f.c === 'task_id' && f.op === 'eq')?.v;
          const taskIn = filters.find((f) => f.c === 'task_id' && f.op === 'in')?.v;
          let rawUpdates: Array<typeof taskUpdates.$inferSelect>;
          if (taskEq) {
            rawUpdates = await db.select().from(taskUpdates).where(eq(taskUpdates.taskId, String(taskEq)));
          } else if (Array.isArray(taskIn) && taskIn.length > 0) {
            rawUpdates = await db
              .select()
              .from(taskUpdates)
              .where(inArray(taskUpdates.taskId, taskIn.map(String)));
          } else {
            rawUpdates = await db.select().from(taskUpdates);
          }

          let allowed = rawUpdates;
          if (!isAdmin) {
            const allTasks = await db.select().from(tasks);
            const myTaskIds = new Set(allTasks.filter((t) => isTaskAssignee(t, user.id)).map((t) => t.id));
            allowed = rawUpdates.filter((u) => myTaskIds.has(u.taskId));
          }
          const serialized = allowed.map(serializeUpdate);
          const defaultOrders = orders.length ? orders : [{ c: 'created_at', asc: false }];
          const filtered = applyClientFilters(serialized, filters, defaultOrders, maxLimit);
          return jsonResp({ data: single ? filtered[0] || null : filtered, error: null });
        }

        if (op === 'insert') {
          const taskId = String(values.task_id || '');
          const note = String(values.note || '').trim().slice(0, 20000);
          if (!taskId || !note) return jsonResp({ data: null, error: { message: 'Task and update note are required.' } }, 400);
          const taskRows = await db.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
          const task = taskRows[0];
          if (!task) return jsonResp({ data: null, error: { message: 'Task not found.' } }, 404);
          if (!isAdmin && (!isTaskAssignee(task, user.id) || ['closed', 'management_complete'].includes(task.status))) {
            return jsonResp({ data: null, error: { message: 'You cannot add updates to this task.' } }, 403);
          }

          const entryDate =
            values.entry_date && /^\d{4}-\d{2}-\d{2}$/.test(String(values.entry_date))
              ? String(values.entry_date)
              : todayDhaka();
          const kind = values.kind === 'grid' ? 'grid' : 'line';
          const gridData = Array.isArray(values.grid_data) ? values.grid_data : null;
          const attName = values.attachment_name ? String(values.attachment_name).slice(0, 250) : null;
          let attId: string | null = null;
          if (typeof values.attachment_url === 'string' && values.attachment_url.includes('id=')) {
            try {
              attId = new URL(values.attachment_url, 'http://localhost').searchParams.get('id');
            } catch {
              attId = null;
            }
          }

          const updId = makeId('upd');
          const now = new Date();
          await db.insert(taskUpdates).values({
            id: updId,
            taskId,
            note,
            entryDate,
            kind,
            gridData,
            attachmentId: attId,
            attachmentName: attName,
            createdBy: user.id,
            lastChangedBy: user.id,
            createdAt: now,
            updatedAt: now,
          });

          if (attId) {
            await db
              .update(attachments)
              .set({ taskId, updateId: updId })
              .where(and(eq(attachments.id, attId), eq(attachments.uploadedBy, user.id)));
          }
          await db
            .update(tasks)
            .set({ lastUpdateAt: now, lastChangedBy: user.id, updatedAt: now })
            .where(eq(tasks.id, taskId));

          const assignees = Array.isArray(task.assignees) ? task.assignees : [task.assignedTo];
          await logActivity(user, {
            task_id: taskId,
            task_code: task.code,
            task_name: task.name,
            assignees,
            event_type: 'comment_insert',
            update_text: note,
          });
          const adminIds = await getAllAdminIds();
          await notifyUsers(user, {
            task_id: taskId,
            task_code: task.code,
            task_name: task.name,
            event_type: 'comment_insert',
            title: `${user.name} updated ${task.code}`,
            body: `${task.name}: ${note.slice(0, 200)}`,
            recipients: [...assignees, ...adminIds],
          });

          return jsonResp({ data: [{ id: updId }], error: null });
        }

        if (op === 'update' || op === 'delete') {
          const updId = String(filters.find((f) => f.c === 'id')?.v || '');
          const existingRows = await db.select().from(taskUpdates).where(eq(taskUpdates.id, updId)).limit(1);
          const existing = existingRows[0];
          if (!existing) return jsonResp({ data: null, error: { message: 'Update not found.' } }, 404);
          const taskRows = await db.select().from(tasks).where(eq(tasks.id, existing.taskId)).limit(1);
          const task = taskRows[0];
          if (
            !isAdmin &&
            (existing.createdBy !== user.id || !task || ['closed', 'management_complete'].includes(task.status))
          ) {
            return jsonResp({ data: null, error: { message: 'You cannot modify this update.' } }, 403);
          }

          if (op === 'delete') {
            await db.delete(taskUpdates).where(eq(taskUpdates.id, updId));
            return jsonResp({ data: [{ id: updId }], error: null });
          }

          const nextNote = 'note' in values ? String(values.note || '').trim().slice(0, 20000) : existing.note;
          const nextDate =
            'entry_date' in values && /^\d{4}-\d{2}-\d{2}$/.test(String(values.entry_date))
              ? String(values.entry_date)
              : existing.entryDate;
          const nextGrid = 'grid_data' in values ? (Array.isArray(values.grid_data) ? values.grid_data : null) : existing.gridData;
          await db
            .update(taskUpdates)
            .set({
              note: nextNote,
              entryDate: nextDate,
              gridData: nextGrid,
              lastChangedBy: user.id,
              updatedAt: new Date(),
            })
            .where(eq(taskUpdates.id, updId));
          return jsonResp({ data: [{ id: updId }], error: null });
        }
      }

      // ----- tt_daily_grids (per-user daily grids) -----
      if (table === 'tt_daily_grids') {
        const serializeDailyGrid = (row: typeof dailyGrids.$inferSelect) => ({
          id: row.id,
          user_id: row.userId,
          grid_date: row.gridDate,
          data: row.data,
          updated_at: dateToIso(row.updatedAt) || new Date().toISOString(),
        });

        if (op === 'select') {
          const rawRows = isAdmin
            ? await db.select().from(dailyGrids)
            : await db.select().from(dailyGrids).where(eq(dailyGrids.userId, user.id));
          const serialized = rawRows.map(serializeDailyGrid);
          const defaultOrders = orders.length ? orders : [{ c: 'grid_date', asc: false }];
          const filtered = applyClientFilters(serialized, filters, defaultOrders, maxLimit);
          return jsonResp({ data: single ? filtered[0] || null : filtered, error: null });
        }

        if (op === 'insert' || op === 'upsert') {
          const targetUserId = isAdmin && values.user_id ? String(values.user_id) : user.id;
          const gridDate =
            values.grid_date && /^\d{4}-\d{2}-\d{2}$/.test(String(values.grid_date))
              ? String(values.grid_date)
              : todayDhaka();
          const dataPayload = values.data !== undefined ? values.data : [];
          const now = new Date();

          let existingRow: typeof dailyGrids.$inferSelect | undefined;
          if (values.id) {
            const byId = await db
              .select()
              .from(dailyGrids)
              .where(eq(dailyGrids.id, String(values.id)))
              .limit(1);
            existingRow = byId[0];
          } else if (op === 'upsert') {
            const byUserDate = await db
              .select()
              .from(dailyGrids)
              .where(and(eq(dailyGrids.userId, targetUserId), eq(dailyGrids.gridDate, gridDate)))
              .limit(1);
            existingRow = byUserDate[0];
          }

          if (existingRow) {
            if (!isAdmin && existingRow.userId !== user.id) {
              return jsonResp({ data: null, error: { message: 'Access denied.' } }, 403);
            }
            const updated = await db
              .update(dailyGrids)
              .set({ userId: targetUserId, gridDate, data: dataPayload, updatedAt: now })
              .where(eq(dailyGrids.id, existingRow.id))
              .returning();
            return jsonResp({ data: [serializeDailyGrid(updated[0])], error: null });
          }

          const id = values.id ? String(values.id).slice(0, 64) : makeId('dgrid');
          const inserted = await db
            .insert(dailyGrids)
            .values({ id, userId: targetUserId, gridDate, data: dataPayload, updatedAt: now })
            .returning();
          return jsonResp({ data: [serializeDailyGrid(inserted[0])], error: null });
        }

        if (op === 'update') {
          const gridId = String(filters.find((f) => f.c === 'id')?.v || '');
          if (!gridId) return jsonResp({ data: null, error: { message: 'Daily grid ID required.' } }, 400);
          const existingRows = await db.select().from(dailyGrids).where(eq(dailyGrids.id, gridId)).limit(1);
          const existing = existingRows[0];
          if (!existing) return jsonResp({ data: null, error: { message: 'Daily grid not found.' } }, 404);
          if (!isAdmin && existing.userId !== user.id) {
            return jsonResp({ data: null, error: { message: 'Access denied.' } }, 403);
          }
          const nextDate =
            values.grid_date && /^\d{4}-\d{2}-\d{2}$/.test(String(values.grid_date))
              ? String(values.grid_date)
              : existing.gridDate;
          const nextData = values.data !== undefined ? values.data : existing.data;
          const updated = await db
            .update(dailyGrids)
            .set({ gridDate: nextDate, data: nextData, updatedAt: new Date() })
            .where(eq(dailyGrids.id, gridId))
            .returning();
          return jsonResp({ data: [serializeDailyGrid(updated[0])], error: null });
        }

        if (op === 'delete') {
          const gridId = String(filters.find((f) => f.c === 'id')?.v || '');
          if (!gridId) return jsonResp({ data: null, error: { message: 'Daily grid ID required.' } }, 400);
          const existingRows = await db.select().from(dailyGrids).where(eq(dailyGrids.id, gridId)).limit(1);
          const existing = existingRows[0];
          if (existing) {
            if (!isAdmin && existing.userId !== user.id) {
              return jsonResp({ data: null, error: { message: 'Access denied.' } }, 403);
            }
            await db.delete(dailyGrids).where(eq(dailyGrids.id, gridId));
          }
          return jsonResp({ data: [{ id: gridId }], error: null });
        }
      }

      return jsonResp({ data: null, error: { message: 'Unsupported table or operation.' } }, 400);
    }

    // ---------- RPC ----------
    if (action === 'rpc') {
      if (!isAdmin) return jsonResp({ data: null, error: { message: 'Management permission required.' } }, 403);
      const fn = String(payload.fn || '');
      const args = (payload.args && typeof payload.args === 'object' ? payload.args : {}) as Record<string, any>;

      if (fn === 'review_task') {
        const taskId = String(args.task_id || '');
        const decision = String(args.decision || '');
        const remarks = String(args.remarks || '').trim().slice(0, 10000);
        if (!taskId || !['close', 'reassign'].includes(decision)) {
          return jsonResp({ data: null, error: { message: 'Invalid review action.' } }, 400);
        }
        const existingRows = await db.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
        const existing = existingRows[0];
        if (!existing) return jsonResp({ data: null, error: { message: 'Task not found.' } }, 404);

        const now = new Date();
        let assignees = Array.isArray(existing.assignees) ? existing.assignees : [existing.assignedTo];

        if (decision === 'close') {
          await db
            .update(tasks)
            .set({
              status: 'closed',
              closedAt: now,
              lastChangedBy: user.id,
              updatedAt: now,
              ...(remarks ? { lastUpdateAt: now } : {}),
            })
            .where(eq(tasks.id, taskId));
        } else {
          const nextAssignees = Array.from(
            new Set<string>(
              (Array.isArray(args.assignees) ? args.assignees : []).map((x: unknown) => String(x)).filter(Boolean),
            ),
          ).slice(0, 50);
          if (!nextAssignees.length) {
            return jsonResp({ data: null, error: { message: 'Select at least one assignee.' } }, 400);
          }
          assignees = nextAssignees;
          await db
            .update(tasks)
            .set({
              status: 'open',
              assignedTo: assignees[0],
              assignees,
              completedAt: null,
              closedAt: null,
              managementAssigned: true,
              lastChangedBy: user.id,
              updatedAt: now,
              ...(remarks ? { lastUpdateAt: now } : {}),
            })
            .where(eq(tasks.id, taskId));
        }

        if (remarks) {
          await db.insert(taskUpdates).values({
            id: makeId('upd'),
            taskId,
            note: `[Management ${decision === 'close' ? 'approval' : 'reassignment'}] ${remarks}`,
            entryDate: todayDhaka(),
            kind: 'line',
            gridData: null,
            attachmentId: null,
            attachmentName: null,
            createdBy: user.id,
            lastChangedBy: user.id,
            createdAt: now,
            updatedAt: now,
          });
        }

        await logActivity(user, {
          task_id: taskId,
          task_code: existing.code,
          task_name: existing.name,
          assignees,
          event_type: decision === 'close' ? 'management_approved' : 'reassigned',
          update_text: remarks || (decision === 'close' ? 'Approved and closed by management.' : 'Reassigned by management.'),
        });
        await notifyUsers(user, {
          task_id: taskId,
          task_code: existing.code,
          task_name: existing.name,
          event_type: decision === 'close' ? 'management_approved' : 'reassigned',
          title: decision === 'close' ? `${user.name} closed ${existing.code}` : `${user.name} reassigned ${existing.code}`,
          body: `${existing.name}${remarks ? ` — ${remarks.slice(0, 200)}` : ''}`,
          recipients: assignees,
        });
        return jsonResp({ data: { ok: true }, error: null });
      }

      if (fn === 'bulk_close_tasks') {
        const ids = Array.from(
          new Set<string>(
            (Array.isArray(args.task_ids) ? args.task_ids : []).map((x: unknown) => String(x)).filter(Boolean),
          ),
        ).slice(0, 200);
        const remarks = String(args.remarks || '').trim().slice(0, 10000);
        if (!ids.length) return jsonResp({ data: null, error: { message: 'Select at least one completed task.' } }, 400);

        const now = new Date();
        let closedCount = 0;
        const targetRows = await db.select().from(tasks).where(inArray(tasks.id, ids));
        for (const t of targetRows) {
          if (t.status !== 'completed') continue;
          await db
            .update(tasks)
            .set({
              status: 'closed',
              closedAt: now,
              lastChangedBy: user.id,
              updatedAt: now,
              ...(remarks ? { lastUpdateAt: now } : {}),
            })
            .where(eq(tasks.id, t.id));
          if (remarks) {
            await db.insert(taskUpdates).values({
              id: makeId('upd'),
              taskId: t.id,
              note: `[Management bulk close] ${remarks}`,
              entryDate: todayDhaka(),
              kind: 'line',
              gridData: null,
              attachmentId: null,
              attachmentName: null,
              createdBy: user.id,
              lastChangedBy: user.id,
              createdAt: now,
              updatedAt: now,
            });
          }
          const assignees = Array.isArray(t.assignees) ? t.assignees : [t.assignedTo];
          await logActivity(user, {
            task_id: t.id,
            task_code: t.code,
            task_name: t.name,
            assignees,
            event_type: 'management_approved',
            update_text: remarks || 'Closed in management batch review.',
          });
          closedCount += 1;
        }
        return jsonResp({ data: { closed_count: closedCount }, error: null });
      }

      if (fn === 'tracker_add_member') {
        const name = String(args.p_name || '').trim().slice(0, 200);
        const loginId = String(args.p_login_id || '').trim().slice(0, 100);
        const rawPassword = String(args.p_password || loginId);
        const role: 'admin' | 'member' = args.p_role === 'admin' ? 'admin' : 'member';
        if (!name || !loginId) {
          return jsonResp({ data: null, error: { message: 'Enter a full name and Login ID.' } }, 400);
        }
        if (rawPassword.length < 4 || rawPassword.length > 128) {
          return jsonResp({ data: null, error: { message: 'Password must be 4 to 128 characters.' } }, 400);
        }
        const conflicts = await db
          .select({ id: profiles.id })
          .from(profiles)
          .where(sql`lower(${profiles.loginId}) = ${loginId.toLowerCase()}`)
          .limit(1);
        if (conflicts.length > 0) {
          return jsonResp({ data: null, error: { message: 'That Login ID already exists.' } }, 409);
        }
        const id = makeId('usr');
        const now = new Date();
        await db.insert(profiles).values({
          id,
          name,
          loginId,
          email: null,
          role,
          passwordHash: hashPassword(rawPassword),
          createdAt: now,
          updatedAt: now,
        });
        return jsonResp({ data: { id }, error: null });
      }

      if (fn === 'tracker_reset_password') {
        const targetId = String(args.p_profile_id || '');
        const newPassword = String(args.p_new_password || '');
        if (!targetId) return jsonResp({ data: null, error: { message: 'Member ID required.' } }, 400);
        if (newPassword.length < 4 || newPassword.length > 128) {
          return jsonResp({ data: null, error: { message: 'New password must be 4 to 128 characters.' } }, 400);
        }
        const existingRows = await db.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, targetId)).limit(1);
        if (existingRows.length === 0) {
          return jsonResp({ data: null, error: { message: 'Member not found.' } }, 404);
        }
        await db
          .update(profiles)
          .set({ passwordHash: hashPassword(newPassword), updatedAt: new Date() })
          .where(eq(profiles.id, targetId));
        await db.delete(sessions).where(eq(sessions.userId, targetId));
        return jsonResp({ data: { ok: true, sign_in_again: targetId === user.id }, error: null });
      }

      return jsonResp({ data: null, error: { message: 'Unsupported management action.' } }, 400);
    }

    // ---------- REPORT ----------
    if (action === 'report') {
      if (!isAdmin) return jsonResp({ data: null, error: { message: 'Reports are available to management only.' } }, 403);
      const kind = payload.kind === 'unupdated' ? 'unupdated' : 'activity';
      const from = String(payload.from || todayDhaka());
      const to = String(payload.to || todayDhaka());
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
        return jsonResp({ data: null, error: { message: 'Choose a valid start and end date.' } }, 400);
      }

      const startMs = Date.parse(`${from}T00:00:00+06:00`);
      const endMs = Date.parse(`${to}T00:00:00+06:00`) + 86400000;
      const asOf = payload.as_of ? String(payload.as_of) : new Date().toISOString();
      const asOfMs = Date.parse(asOf);
      const offset = Math.max(0, Number(payload.offset) || 0);
      const pageLimit = Math.min(Math.max(1, Number(payload.limit) || 50), 500);
      const includeClosed = payload.include_closed !== false;

      const rawEvents = await db.select().from(activityEvents).orderBy(desc(activityEvents.createdAt));
      const events = rawEvents.map((e) => ({
        id: e.id,
        source_key: e.sourceKey ?? null,
        task_id: e.taskId,
        task_code: e.taskCode ?? '',
        task_name: e.taskName,
        assigned_names: e.assignedNames,
        event_type: e.eventType,
        actor_id: e.actorId,
        actor_name: e.actorName,
        update_text: e.updateText,
        task_state: e.taskState ?? null,
        source_kind: e.sourceKind,
        created_at: dateToIso(e.createdAt) || new Date().toISOString(),
        captured_at: dateToIso(e.capturedAt) || dateToIso(e.createdAt) || new Date().toISOString(),
      }));

      const earliestCaptured = events.reduce<string | null>((minIso, ev) => {
        if (!minIso) return ev.captured_at;
        return Date.parse(ev.captured_at) < Date.parse(minIso) ? ev.captured_at : minIso;
      }, null);

      const dir = await getDirectoryMap();
      const allTasks = (await db.select().from(tasks)).map((t) => serializeTask(t, dir));

      const beforeEnd = events.filter((e) => {
        const ms = Date.parse(e.created_at);
        return ms < endMs && ms <= asOfMs;
      });
      const inRange = beforeEnd.filter((e) => Date.parse(e.created_at) >= startMs);

      let rows: Array<Record<string, any>>;
      if (kind === 'activity') {
        rows = inRange;
      } else {
        const unupdated: Array<Record<string, any>> = [];
        for (const t of allTasks) {
          const createdMs = Date.parse(t.created_at);
          if (!(createdMs < endMs && createdMs <= asOfMs)) continue;
          if (!includeClosed && ['closed', 'management_complete'].includes(t.status)) continue;
          if (inRange.some((e) => e.task_id === t.id)) continue;
          unupdated.push({
            task_id: t.id,
            task_code: t.code,
            task_name: t.name,
            assigned_names: await assignedNamesFor(t.assignees, t.assigned_to),
            created_at: t.created_at,
            last_update_at:
              beforeEnd.find((e) => e.task_id === t.id && e.event_type !== 'task_created')?.created_at ||
              t.last_update_at ||
              null,
          });
        }
        rows = unupdated;
      }

      return jsonResp({
        data: {
          rows: rows.slice(offset, offset + pageLimit),
          total: rows.length,
          as_of: asOf,
          from,
          to,
          kind,
          tracking_started_at: earliestCaptured || new Date().toISOString(),
          history_note: 'Backed by live Cloud SQL PostgreSQL activity history.',
        },
        error: null,
      });
    }

    // ---------- NOTIFICATIONS ----------
    if (action === 'notifications') {
      const raw = await db
        .select()
        .from(notifications)
        .where(eq(notifications.recipientId, user.id))
        .orderBy(desc(notifications.createdAt))
        .limit(100);
      const items = raw.map((n) => ({
        id: n.id,
        event_id: n.eventId,
        recipient_id: n.recipientId,
        task_id: n.taskId,
        task_code: n.taskCode ?? '',
        task_name: n.taskName,
        event_type: n.eventType,
        title: n.title,
        body: n.body,
        title_text: n.title,
        body_text: n.body,
        actor_id: n.actorId,
        actor_name: n.actorName,
        changer_name: n.actorName,
        contributor_names: n.contributorNames ?? '',
        change_details: n.changeDetails ?? n.body,
        read_at: dateToIso(n.readAt),
        created_at: dateToIso(n.createdAt) || new Date().toISOString(),
      }));
      const unread = items.filter((n) => !n.read_at).length;
      return jsonResp({ data: { items, unread }, error: null });
    }

    if (action === 'notification_read') {
      const markUnread = Boolean(payload.unread);
      const val = markUnread ? null : new Date();
      if (payload.id) {
        await db
          .update(notifications)
          .set({ readAt: val })
          .where(and(eq(notifications.id, String(payload.id)), eq(notifications.recipientId, user.id)));
      } else if (payload.event_id) {
        await db
          .update(notifications)
          .set({ readAt: val })
          .where(and(eq(notifications.eventId, String(payload.event_id)), eq(notifications.recipientId, user.id)));
      } else if (payload.through) {
        const throughDate = new Date(String(payload.through));
        if (!Number.isNaN(throughDate.getTime())) {
          await db
            .update(notifications)
            .set({ readAt: val })
            .where(and(eq(notifications.recipientId, user.id), lte(notifications.createdAt, throughDate)));
        }
      }
      return jsonResp({ data: { ok: true }, error: null });
    }

    if (action === 'notification_settings' || action === 'notification_settings_save') {
      if (!isAdmin) return jsonResp({ data: null, error: { message: 'Admin access required.' } }, 403);
      if (action === 'notification_settings_save') {
        const eventType = String(payload.event_type || '').trim();
        const reset = Boolean(payload.reset);
        const def = DEFAULT_TEMPLATES.find((t) => t.event_type === eventType) || DEFAULT_TEMPLATES[0];
        const titleTpl = (reset ? def.title_template : String(payload.title_template || '').trim()).slice(0, 300);
        const bodyTpl = (reset ? def.body_template : String(payload.body_template || '').trim()).slice(0, 1000);
        const nextRev = (Number(payload.revision) || 0) + 1;
        const now = new Date();
        await db
          .insert(notificationTemplates)
          .values({
            eventType,
            titleTemplate: titleTpl,
            bodyTemplate: bodyTpl,
            revision: nextRev,
            updatedBy: user.id,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: notificationTemplates.eventType,
            set: {
              titleTemplate: titleTpl,
              bodyTemplate: bodyTpl,
              revision: nextRev,
              updatedBy: user.id,
              updatedAt: now,
            },
          });
        await db.insert(notificationTemplateAudit).values({
          id: makeId('ntpl'),
          eventType,
          actorId: user.id,
          actorName: user.name,
          action: reset ? 'reset' : 'updated',
          titleTemplate: titleTpl,
          bodyTemplate: bodyTpl,
          createdAt: now,
        });
        return jsonResp({ data: { ok: true, revision: nextRev }, error: null });
      }

      const saved = await db.select().from(notificationTemplates);
      const byType = new Map(DEFAULT_TEMPLATES.map((t) => [t.event_type, { ...t }]));
      for (const s of saved) {
        byType.set(s.eventType, {
          event_type: s.eventType,
          title_template: s.titleTemplate,
          body_template: s.bodyTemplate,
          revision: s.revision,
        });
      }
      const rawHistory = await db
        .select()
        .from(notificationTemplateAudit)
        .orderBy(desc(notificationTemplateAudit.createdAt))
        .limit(30);
      const history = rawHistory.map((h) => ({
        id: h.id,
        event_type: h.eventType,
        actor_id: h.actorId,
        actor_name: h.actorName,
        action: h.action,
        title_template: h.titleTemplate,
        body_template: h.bodyTemplate,
        created_at: dateToIso(h.createdAt) || new Date().toISOString(),
      }));
      return jsonResp({
        data: {
          templates: Array.from(byType.values()).sort((a, b) => a.event_type.localeCompare(b.event_type)),
          history,
        },
        error: null,
      });
    }

    if (action === 'push_subscribe' || action === 'push_unsubscribe') {
      return jsonResp({ data: { ok: true }, error: null });
    }

    return jsonResp({ data: null, error: { message: 'Unsupported action.' } }, 400);
  } catch (error) {
    console.error('TaskFlow PostgreSQL gateway error:', error);
    return jsonResp({ data: null, error: { message: 'Database request failed. Please try again.' } }, 500);
  }
}

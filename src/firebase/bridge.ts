import {
  EmailAuthProvider,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updatePassword,
  updateProfile,
  type User,
} from 'firebase/auth';
import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, googleProvider } from './config';
import { OperationType, handleFirestoreError } from './errors';

const BOOTSTRAPPED_ADMIN_EMAIL = 'seumwrathchild@gmail.com';
const MAX_ATTACHMENT_BYTES = 300 * 1024; // 300 KB inline cap to stay safely below Firestore's 1 MB doc limit

interface ProfileRecord {
  id: string;
  name: string;
  email: string;
  login_id: string;
  role: 'admin' | 'member';
  created_at: string;
  is_invite?: boolean;
}

interface NotificationRecord {
  id: string;
  event_id: string;
  recipient_id: string;
  task_id: string;
  task_code: string;
  task_name: string;
  event_type: string;
  title: string;
  body: string;
  actor_id: string;
  actor_name: string;
  read_at: string | null;
  created_at: string;
}

interface TemplateRecord {
  event_type: string;
  title_template: string;
  body_template: string;
  revision: number;
  updated_at?: string;
}

const DEFAULT_TEMPLATES: TemplateRecord[] = [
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

let cachedProfile: ProfileRecord | null = null;
let directoryCache: Map<string, { id: string; name: string; role: 'admin' | 'member' }> = new Map();
const updateToTaskMap = new Map<string, string>();
let notificationsCache: NotificationRecord[] = [];
let notificationUnsubscribe: Unsubscribe | null = null;
let notificationChangeCallback: ((data: { items: NotificationRecord[]; unread: number }) => void) | null = null;

function todayDhaka(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function makeId(prefix: string): string {
  const raw =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `${prefix}_${raw}`.slice(0, 64);
}

async function sha256Hex(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value.trim().toLowerCase());
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function tsToIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (typeof value === 'object' && value !== null && 'toDate' in value && typeof (value as any).toDate === 'function') {
    return (value as any).toDate().toISOString();
  }
  if (typeof value === 'string') return value;
  return null;
}

function serializeGridData(gridData: unknown): Array<{ cells: Array<Record<string, unknown>> }> | null {
  if (!Array.isArray(gridData)) return null;
  return gridData.slice(0, 50).map((row) => ({
    cells: Array.isArray(row)
      ? row.slice(0, 30).map((cell) => {
          if (typeof cell === 'string') return { v: cell.slice(0, 2000) };
          if (cell && typeof cell === 'object') {
            const c = cell as Record<string, unknown>;
            const out: Record<string, unknown> = { v: String(c.v ?? '').slice(0, 2000) };
            if (typeof c.bg === 'string' && c.bg) out.bg = c.bg.slice(0, 40);
            if (typeof c.fg === 'string' && c.fg) out.fg = c.fg.slice(0, 40);
            if (c.b) out.b = true;
            if (c.i) out.i = true;
            return out;
          }
          return { v: '' };
        })
      : [],
  }));
}

function deserializeGridRows(gridRows: unknown): unknown[] | null {
  if (!Array.isArray(gridRows)) return null;
  return gridRows.map((row) => {
    if (row && typeof row === 'object' && Array.isArray((row as any).cells)) {
      return (row as any).cells;
    }
    return Array.isArray(row) ? row : [];
  });
}

function formatAuthError(error: unknown): string {
  const code = (error as { code?: string })?.code || '';
  if (code === 'auth/operation-not-allowed') {
    return 'Email/Password sign-in is not enabled in Firebase Console yet. Enable it under Authentication → Sign-in method → Email/Password, or use Continue with Google.';
  }
  if (code === 'auth/popup-closed-by-user') {
    return 'Sign-in popup was closed before completing.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Browser blocked the sign-in popup. Allow popups for this site and try again.';
  }
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
    return 'Incorrect email or password.';
  }
  if (code === 'auth/email-already-in-use') {
    return 'An account with this email already exists. Switch to Sign in instead.';
  }
  if (code === 'auth/weak-password') {
    return 'Use a stronger password (at least 8 characters).';
  }
  if (code === 'auth/invalid-email') {
    return 'Enter a valid email address.';
  }
  if (code === 'auth/requires-recent-login') {
    return 'For security, please sign out and sign in again before changing your password.';
  }
  if (code === 'auth/too-many-requests') {
    return 'Too many attempts. Wait a few minutes and try again.';
  }
  return error instanceof Error ? error.message : 'Authentication failed.';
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

function isBootstrappedAdminUser(user: User): boolean {
  return Boolean(
    user.emailVerified && user.email && user.email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase(),
  );
}

async function ensureUserProfile(user: User): Promise<ProfileRecord> {
  if (!user.emailVerified) {
    throw new Error('EMAIL_NOT_VERIFIED');
  }

  const uid = user.uid;
  const email = (user.email || '').trim().toLowerCase();
  const bootstrappedAdmin = isBootstrappedAdminUser(user);

  let isAdminUser = bootstrappedAdmin;
  if (!isAdminUser) {
    try {
      const adminSnap = await getDoc(doc(db, 'admins', uid));
      isAdminUser = adminSnap.exists();
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `admins/${uid}`);
    }
  } else {
    // Ensure bootstrapped admin has their /admins/{uid} marker doc too
    try {
      const adminSnap = await getDoc(doc(db, 'admins', uid));
      if (!adminSnap.exists()) {
        await setDoc(doc(db, 'admins', uid), {
          uid,
          email,
          granted_by: uid,
          created_at: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `admins/${uid}`);
    }
  }

  let profileSnap;
  try {
    profileSnap = await getDoc(doc(db, 'profiles', uid));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `profiles/${uid}`);
  }

  if (profileSnap.exists()) {
    const data = profileSnap.data();
    const effectiveRole: 'admin' | 'member' = isAdminUser ? 'admin' : data.role === 'admin' ? 'admin' : 'member';
    if (isAdminUser && data.role !== 'admin') {
      try {
        await updateDoc(doc(db, 'profiles', uid), {
          role: 'admin',
          updated_at: serverTimestamp(),
        });
        await setDoc(
          doc(db, 'directory', uid),
          {
            id: uid,
            name: String(data.name || user.displayName || email.split('@')[0] || 'User').slice(0, 200),
            role: 'admin',
            created_at: data.created_at || serverTimestamp(),
          },
          { merge: false },
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `profiles/${uid}`);
      }
    }
    const profile: ProfileRecord = {
      id: uid,
      name: String(data.name || user.displayName || email.split('@')[0] || 'User'),
      email: String(data.email || email),
      login_id: String(data.login_id || email),
      role: effectiveRole,
      created_at: tsToIso(data.created_at) || new Date().toISOString(),
    };
    cachedProfile = profile;
    return profile;
  }

  // First-time sign-in: check if admin created a pre-configured invite for this email
  let inviteName = '';
  let inviteLoginId = '';
  try {
    const inviteId = await sha256Hex(email);
    const inviteSnap = await getDoc(doc(db, 'member_invites', inviteId));
    if (inviteSnap.exists()) {
      const inv = inviteSnap.data();
      inviteName = String(inv.name || '').trim();
      inviteLoginId = String(inv.login_id || '').trim();
    }
  } catch {
    // No matching invite or invite not readable — proceed with standard member defaults
  }

  const displayName = (inviteName || user.displayName || email.split('@')[0] || 'Team Member').slice(0, 200);
  const loginId = (inviteLoginId || email).slice(0, 100);
  const role: 'admin' | 'member' = isAdminUser ? 'admin' : 'member';

  try {
    await setDoc(doc(db, 'profiles', uid), {
      id: uid,
      name: displayName,
      email,
      login_id: loginId,
      role,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `profiles/${uid}`);
  }

  try {
    await setDoc(doc(db, 'directory', uid), {
      id: uid,
      name: displayName,
      role,
      created_at: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `directory/${uid}`);
  }

  const profile: ProfileRecord = {
    id: uid,
    name: displayName,
    email,
    login_id: loginId,
    role,
    created_at: new Date().toISOString(),
  };
  cachedProfile = profile;
  return profile;
}

async function refreshDirectory(): Promise<void> {
  if (!auth.currentUser) return;
  try {
    const snap = await getDocs(query(collection(db, 'directory'), limit(500)));
    const next = new Map<string, { id: string; name: string; role: 'admin' | 'member' }>();
    for (const d of snap.docs) {
      const data = d.data();
      next.set(d.id, {
        id: d.id,
        name: String(data.name || 'Team member'),
        role: data.role === 'admin' ? 'admin' : 'member',
      });
    }
    directoryCache = next;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'directory');
  }
}

function assignedNamesFor(assignees: string[], fallbackUid?: string): string {
  const ids = assignees?.length ? assignees : fallbackUid ? [fallbackUid] : [];
  const names = ids.map((id) => directoryCache.get(id)?.name || 'Team member');
  return names.join(', ').slice(0, 1000) || 'Unassigned';
}

async function logActivityEvent(params: {
  task_id: string;
  task_code: string;
  task_name: string;
  assignees: string[];
  event_type: string;
  update_text: string;
}): Promise<void> {
  if (!cachedProfile) return;
  const eventId = makeId('evt');
  try {
    await setDoc(doc(db, 'activity_events', eventId), {
      id: eventId,
      task_id: params.task_id,
      task_code: String(params.task_code || 'TSK-0000').slice(0, 40),
      task_name: String(params.task_name || 'Task').slice(0, 500),
      assigned_names: assignedNamesFor(params.assignees),
      event_type: params.event_type,
      actor_id: cachedProfile.id,
      actor_name: cachedProfile.name.slice(0, 200),
      update_text: String(params.update_text || '').slice(0, 20000),
      created_at: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `activity_events/${eventId}`);
  }
}

async function notifyRecipients(params: {
  task_id: string;
  task_code: string;
  task_name: string;
  event_type: string;
  title: string;
  body: string;
  recipients: string[];
}): Promise<void> {
  if (!cachedProfile) return;
  const eventId = makeId('nevt');
  const uniqueRecipients = Array.from(new Set(params.recipients)).filter(
    (uid) => uid && uid !== cachedProfile!.id && /^[a-zA-Z0-9_-]+$/.test(uid),
  );
  if (!uniqueRecipients.length) return;

  const batch = writeBatch(db);
  for (const recipientId of uniqueRecipients.slice(0, 25)) {
    const notifId = makeId('ntf');
    batch.set(doc(db, 'notifications', notifId), {
      id: notifId,
      event_id: eventId,
      recipient_id: recipientId,
      task_id: params.task_id,
      task_code: String(params.task_code || '').slice(0, 40),
      task_name: String(params.task_name || '').slice(0, 500),
      event_type: params.event_type.slice(0, 64),
      title: params.title.slice(0, 300),
      body: params.body.slice(0, 1000),
      actor_id: cachedProfile.id,
      actor_name: cachedProfile.name.slice(0, 200),
      read_at: null,
      created_at: serverTimestamp(),
    });
  }
  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'notifications');
  }
}

function getAllAdminIds(): string[] {
  const ids: string[] = [];
  for (const m of directoryCache.values()) {
    if (m.role === 'admin') ids.push(m.id);
  }
  return ids;
}

function serializeTaskDoc(id: string, data: Record<string, any>) {
  const assignees = Array.isArray(data.assignees) ? data.assignees : [data.assigned_to].filter(Boolean);
  const assignedTo = data.assigned_to || assignees[0] || '';
  const dirEntry = directoryCache.get(assignedTo);
  return {
    id,
    code: data.code || '',
    name: data.name || '',
    details: data.details ?? null,
    status: data.status || 'open',
    assigned_to: assignedTo,
    assignees,
    assignee: dirEntry ? { id: dirEntry.id, name: dirEntry.name } : null,
    created_by: data.created_by || '',
    management_assigned: Boolean(data.management_assigned),
    hashtags: Array.isArray(data.hashtags) ? data.hashtags : [],
    deadline: data.deadline ?? null,
    created_at: tsToIso(data.created_at) || new Date().toISOString(),
    updated_at: tsToIso(data.updated_at) || tsToIso(data.created_at) || new Date().toISOString(),
    completed_at: tsToIso(data.completed_at),
    closed_at: tsToIso(data.closed_at),
    last_update_at: tsToIso(data.last_update_at),
  };
}

function serializeUpdateDoc(id: string, data: Record<string, any>) {
  if (data.task_id) updateToTaskMap.set(id, String(data.task_id));
  return {
    id,
    task_id: data.task_id || '',
    note: data.note || '',
    entry_date: data.entry_date || todayDhaka(),
    kind: data.kind || 'line',
    grid_data: deserializeGridRows(data.grid_rows),
    attachment_url: data.attachment_data ?? null,
    attachment_name: data.attachment_name ?? null,
    created_by: data.created_by || '',
    created_at: tsToIso(data.created_at) || new Date().toISOString(),
    updated_at: tsToIso(data.updated_at) || tsToIso(data.created_at) || new Date().toISOString(),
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
    out = [...out].sort((a, b) => {
      const av = a[o.c] ?? '';
      const bv = b[o.c] ?? '';
      return String(av).localeCompare(String(bv)) * dir;
    });
  }

  return out.slice(0, maxLimit);
}

async function handleQuery(payload: Record<string, any>) {
  if (!cachedProfile || !auth.currentUser) {
    return { data: null, error: { message: 'Please sign in to continue.' }, status: 401 };
  }

  const { table, op, filters = [], orders = [], values = {}, single = false } = payload;
  const maxLimit = Math.min(Number(payload.limit) || 500, 1000);
  const isAdmin = cachedProfile.role === 'admin';
  const uid = cachedProfile.id;

  // ---------- tt_profiles ----------
  if (table === 'tt_profiles') {
    if (op === 'select') {
      await refreshDirectory();
      const rows: ProfileRecord[] = [];
      if (isAdmin) {
        try {
          const snap = await getDocs(query(collection(db, 'profiles'), limit(500)));
          for (const d of snap.docs) {
            const p = d.data();
            rows.push({
              id: d.id,
              name: String(p.name || ''),
              email: String(p.email || ''),
              login_id: String(p.login_id || p.email || ''),
              role: p.role === 'admin' ? 'admin' : 'member',
              created_at: tsToIso(p.created_at) || new Date().toISOString(),
            });
          }
        } catch (error) {
          handleFirestoreError(error, OperationType.LIST, 'profiles');
        }
        try {
          const invSnap = await getDocs(query(collection(db, 'member_invites'), limit(200)));
          const existingEmails = new Set(rows.map((r) => r.email.toLowerCase()));
          for (const d of invSnap.docs) {
            const inv = d.data();
            const em = String(inv.email || '').toLowerCase();
            if (!existingEmails.has(em)) {
              rows.push({
                id: `invite_${d.id}`,
                name: `${String(inv.name || '')} (Pending sign-in)`,
                email: em,
                login_id: String(inv.login_id || em),
                role: inv.role === 'admin' ? 'admin' : 'member',
                created_at: tsToIso(inv.created_at) || new Date().toISOString(),
                is_invite: true,
              });
            }
          }
        } catch (error) {
          handleFirestoreError(error, OperationType.LIST, 'member_invites');
        }
      } else {
        for (const m of directoryCache.values()) {
          rows.push({
            id: m.id,
            name: m.name,
            email: m.id === uid ? cachedProfile.email : '',
            login_id: m.id === uid ? cachedProfile.login_id : '',
            role: m.role,
            created_at: new Date().toISOString(),
          });
        }
      }

      const filtered = applyClientFilters(rows, filters, orders, maxLimit);
      return { data: single ? filtered[0] || null : filtered, error: null, status: 200 };
    }

    if (op === 'update') {
      if (!isAdmin) return { data: null, error: { message: 'Only admins can update members.' }, status: 403 };
      const targetId = filters.find((f: any) => f.c === 'id')?.v;
      if (!targetId) return { data: null, error: { message: 'Member ID required.' }, status: 400 };
      if (targetId === uid && values.role && values.role !== 'admin') {
        return { data: null, error: { message: 'You cannot remove your own admin access.' }, status: 400 };
      }

      const cleanName = String(values.name || '').trim().slice(0, 200);
      const cleanLogin = String(values.login_id || '').trim().slice(0, 100);
      const nextRole: 'admin' | 'member' = values.role === 'admin' ? 'admin' : 'member';

      if (String(targetId).startsWith('invite_')) {
        const invId = String(targetId).slice('invite_'.length);
        try {
          await updateDoc(doc(db, 'member_invites', invId), {
            name: cleanName.replace(/\s*\(Pending sign-in\)$/, ''),
            login_id: cleanLogin,
            role: nextRole,
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, `member_invites/${invId}`);
        }
        return { data: [{ id: targetId }], error: null, status: 200 };
      }

      let profSnap;
      try {
        profSnap = await getDoc(doc(db, 'profiles', targetId));
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, `profiles/${targetId}`);
      }
      if (!profSnap.exists()) return { data: null, error: { message: 'Member not found.' }, status: 404 };
      const existingData = profSnap.data();

      try {
        await updateDoc(doc(db, 'profiles', targetId), {
          name: cleanName || existingData.name,
          login_id: cleanLogin || existingData.login_id,
          role: nextRole,
          updated_at: serverTimestamp(),
        });
        await updateDoc(doc(db, 'directory', targetId), {
          name: cleanName || existingData.name,
          role: nextRole,
        });
        if (nextRole === 'admin') {
          const existingAdmin = await getDoc(doc(db, 'admins', targetId));
          if (!existingAdmin.exists()) {
            await setDoc(doc(db, 'admins', targetId), {
              uid: targetId,
              email: String(existingData.email || ''),
              granted_by: uid,
              created_at: serverTimestamp(),
            });
          }
        } else if (targetId !== uid) {
          await deleteDoc(doc(db, 'admins', targetId));
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `profiles/${targetId}`);
      }

      if (targetId === uid) {
        cachedProfile = { ...cachedProfile, name: cleanName || cachedProfile.name, login_id: cleanLogin || cachedProfile.login_id };
      }
      await refreshDirectory();
      return { data: [{ id: targetId, name: cleanName, login_id: cleanLogin, role: nextRole }], error: null, status: 200 };
    }

    if (op === 'delete') {
      if (!isAdmin) return { data: null, error: { message: 'Only admins can remove members.' }, status: 403 };
      const targetId = filters.find((f: any) => f.c === 'id')?.v;
      if (!targetId) return { data: null, error: { message: 'Member ID required.' }, status: 400 };
      if (targetId === uid) return { data: null, error: { message: 'You cannot remove your own account.' }, status: 400 };

      if (String(targetId).startsWith('invite_')) {
        const invId = String(targetId).slice('invite_'.length);
        try {
          await deleteDoc(doc(db, 'member_invites', invId));
        } catch (error) {
          handleFirestoreError(error, OperationType.DELETE, `member_invites/${invId}`);
        }
        return { data: [{ id: targetId }], error: null, status: 200 };
      }

      // Check assigned tasks before removing
      try {
        const assignedSnap = await getDocs(
          query(collection(db, 'tasks'), where('assignees', 'array-contains', targetId), limit(1)),
        );
        if (!assignedSnap.empty) {
          return {
            data: null,
            error: { message: 'Reassign this member’s tasks before removing them.' },
            status: 400,
          };
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'tasks');
      }

      try {
        await deleteDoc(doc(db, 'profiles', targetId));
        await deleteDoc(doc(db, 'directory', targetId));
        await deleteDoc(doc(db, 'admins', targetId));
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `profiles/${targetId}`);
      }
      await refreshDirectory();
      return { data: [{ id: targetId }], error: null, status: 200 };
    }
  }

  // ---------- tt_tasks ----------
  if (table === 'tt_tasks') {
    if (op === 'select') {
      if (directoryCache.size === 0) await refreshDirectory();
      const idFilter = filters.find((f: any) => f.c === 'id' && f.op === 'eq')?.v;
      if (idFilter) {
        try {
          const snap = await getDoc(doc(db, 'tasks', idFilter));
          if (!snap.exists()) return { data: single ? null : [], error: null, status: 200 };
          const row = serializeTaskDoc(snap.id, snap.data());
          return { data: single ? row : [row], error: null, status: 200 };
        } catch (error) {
          handleFirestoreError(error, OperationType.GET, `tasks/${idFilter}`);
        }
      }

      try {
        const taskQuery = isAdmin
          ? query(collection(db, 'tasks'), limit(500))
          : query(collection(db, 'tasks'), where('assignees', 'array-contains', uid), limit(500));
        const snap = await getDocs(taskQuery);
        const rows = snap.docs.map((d) => serializeTaskDoc(d.id, d.data()));
        const filtered = applyClientFilters(rows, filters, orders, maxLimit);
        return { data: single ? filtered[0] || null : filtered, error: null, status: 200 };
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'tasks');
      }
    }

    if (op === 'insert') {
      const name = String(values.name || '').trim().slice(0, 500);
      if (!name) return { data: null, error: { message: 'Enter a task name.' }, status: 400 };
      const details = values.details ? String(values.details).trim().slice(0, 10000) : null;
      const deadline =
        values.deadline && /^\d{4}-\d{2}-\d{2}$/.test(String(values.deadline)) ? String(values.deadline) : null;
      const hashtags = sanitizeHashtags(values.hashtags);
      const rawAssignees: string[] = isAdmin && Array.isArray(values.assignees) && values.assignees.length
        ? Array.from(new Set<string>(values.assignees.map((x: unknown) => String(x)).filter(Boolean))).slice(0, 50)
        : [uid];

      const taskId = makeId('task');
      const code = `TSK-${Math.random().toString(36).slice(2, 10).toUpperCase().replace(/[^A-Z0-9]/g, 'X')}`;

      const docPayload = {
        id: taskId,
        code,
        name,
        details,
        status: 'open',
        assigned_to: rawAssignees[0],
        assignees: rawAssignees,
        created_by: uid,
        last_changed_by: uid,
        management_assigned: isAdmin,
        hashtags,
        deadline,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
        completed_at: null,
        closed_at: null,
        last_update_at: null,
      };

      try {
        await setDoc(doc(db, 'tasks', taskId), docPayload);
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, `tasks/${taskId}`);
      }

      await logActivityEvent({
        task_id: taskId,
        task_code: code,
        task_name: name,
        assignees: rawAssignees,
        event_type: 'task_created',
        update_text: details || name,
      });

      await notifyRecipients({
        task_id: taskId,
        task_code: code,
        task_name: name,
        event_type: 'task_created',
        title: `${cachedProfile.name} assigned a new task`,
        body: `${code} · ${name}`,
        recipients: rawAssignees,
      });

      return {
        data: [
          serializeTaskDoc(taskId, {
            ...docPayload,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }),
        ],
        error: null,
        status: 200,
      };
    }

    if (op === 'update') {
      const taskId = filters.find((f: any) => f.c === 'id')?.v;
      if (!taskId) return { data: null, error: { message: 'Task ID required.' }, status: 400 };
      let snap;
      try {
        snap = await getDoc(doc(db, 'tasks', taskId));
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, `tasks/${taskId}`);
      }
      if (!snap.exists()) return { data: null, error: { message: 'Task not found.' }, status: 404 };
      const existing = snap.data();

      const patch: Record<string, unknown> = {
        last_changed_by: uid,
        updated_at: serverTimestamp(),
      };

      let eventType = 'task_updated';
      let eventText = '';

      if ('status' in values) {
        const nextStatus = String(values.status);
        if (!isAdmin && !['open', 'in_progress', 'completed'].includes(nextStatus)) {
          return { data: null, error: { message: 'Only management can close or approve tasks.' }, status: 403 };
        }
        patch.status = nextStatus;
        patch.completed_at = nextStatus === 'completed' ? serverTimestamp() : null;
        if (isAdmin && ['closed', 'management_complete'].includes(nextStatus)) {
          patch.closed_at = serverTimestamp();
        } else if (isAdmin && ['open', 'in_progress'].includes(nextStatus)) {
          patch.closed_at = null;
        }
        eventType = 'status_changed';
        eventText = `Status changed from ${existing.status} to ${nextStatus}`;
      } else {
        if ('name' in values) {
          const cleanName = String(values.name || '').trim().slice(0, 500);
          if (!cleanName) return { data: null, error: { message: 'Enter a valid task name.' }, status: 400 };
          patch.name = cleanName;
        }
        if ('details' in values) {
          patch.details = values.details ? String(values.details).trim().slice(0, 10000) : null;
        }
        if ('deadline' in values) {
          patch.deadline =
            values.deadline && /^\d{4}-\d{2}-\d{2}$/.test(String(values.deadline)) ? String(values.deadline) : null;
        }
        if ('hashtags' in values) {
          patch.hashtags = sanitizeHashtags(values.hashtags);
        }
        if ('assignees' in values) {
          if (!isAdmin) return { data: null, error: { message: 'Only management can change assignees.' }, status: 403 };
          const list = Array.from(new Set((values.assignees as string[]).map((x) => String(x)).filter(Boolean))).slice(
            0,
            50,
          );
          if (!list.length) return { data: null, error: { message: 'Select at least one assignee.' }, status: 400 };
          patch.assignees = list;
          patch.assigned_to = list[0];
          patch.management_assigned = true;
          eventType = 'assigned';
          eventText = `Assigned to ${assignedNamesFor(list)}`;
        }
        if (!eventText) eventText = String(patch.name || patch.details || 'Updated task details');
      }

      try {
        await updateDoc(doc(db, 'tasks', taskId), patch);
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `tasks/${taskId}`);
      }

      const finalAssignees = (patch.assignees as string[]) || existing.assignees || [existing.assigned_to];
      await logActivityEvent({
        task_id: taskId,
        task_code: existing.code,
        task_name: String(patch.name || existing.name),
        assignees: finalAssignees,
        event_type: eventType,
        update_text: eventText,
      });

      const notifyList =
        patch.status === 'completed' ? [...finalAssignees, ...getAllAdminIds()] : finalAssignees;
      await notifyRecipients({
        task_id: taskId,
        task_code: existing.code,
        task_name: String(patch.name || existing.name),
        event_type: eventType,
        title: `${cachedProfile.name} updated ${existing.code}`,
        body: `${String(patch.name || existing.name)} — ${eventText}`,
        recipients: notifyList,
      });

      return { data: [{ id: taskId }], error: null, status: 200 };
    }

    if (op === 'delete') {
      if (!isAdmin) return { data: null, error: { message: 'Only management can remove tasks.' }, status: 403 };
      const taskId = filters.find((f: any) => f.c === 'id')?.v;
      if (!taskId) return { data: null, error: { message: 'Task ID required.' }, status: 400 };
      let existingData: Record<string, any> | null = null;
      try {
        const snap = await getDoc(doc(db, 'tasks', taskId));
        if (snap.exists()) existingData = snap.data();
        const updatesSnap = await getDocs(query(collection(db, 'tasks', taskId, 'updates'), limit(500)));
        const batch = writeBatch(db);
        for (const u of updatesSnap.docs) batch.delete(u.ref);
        batch.delete(doc(db, 'tasks', taskId));
        await batch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `tasks/${taskId}`);
      }

      if (existingData) {
        await logActivityEvent({
          task_id: taskId,
          task_code: existingData.code,
          task_name: existingData.name,
          assignees: existingData.assignees || [],
          event_type: 'task_deleted',
          update_text: `Deleted task ${existingData.code}`,
        });
      }
      return { data: [{ id: taskId }], error: null, status: 200 };
    }
  }

  // ---------- tt_task_updates ----------
  if (table === 'tt_task_updates') {
    if (op === 'select') {
      const taskEq = filters.find((f: any) => f.c === 'task_id' && f.op === 'eq')?.v;
      const taskIn = filters.find((f: any) => f.c === 'task_id' && f.op === 'in')?.v;
      const taskIds: string[] = taskEq ? [String(taskEq)] : Array.isArray(taskIn) ? taskIn.map(String) : [];

      if (!taskIds.length) return { data: single ? null : [], error: null, status: 200 };

      const allUpdates: Array<Record<string, any>> = [];
      // Fetch updates per parent task (bounded to prevent excessive fan-out)
      const limitedTaskIds = taskIds.slice(0, 60);
      await Promise.all(
        limitedTaskIds.map(async (tid) => {
          try {
            const snap = await getDocs(
              query(collection(db, 'tasks', tid, 'updates'), where('task_id', '==', tid), limit(200)),
            );
            for (const d of snap.docs) {
              allUpdates.push(serializeUpdateDoc(d.id, d.data()));
            }
          } catch (error) {
            handleFirestoreError(error, OperationType.LIST, `tasks/${tid}/updates`);
          }
        }),
      );

      const defaultOrders = orders.length ? orders : [{ c: 'created_at', asc: false }];
      const filtered = applyClientFilters(allUpdates, filters, defaultOrders, maxLimit);
      return { data: single ? filtered[0] || null : filtered, error: null, status: 200 };
    }

    if (op === 'insert') {
      const taskId = String(values.task_id || '');
      if (!taskId) return { data: null, error: { message: 'Task ID required.' }, status: 400 };
      const note = String(values.note || '').trim().slice(0, 20000);
      if (!note) return { data: null, error: { message: 'Enter an update note.' }, status: 400 };
      const entryDate =
        values.entry_date && /^\d{4}-\d{2}-\d{2}$/.test(String(values.entry_date))
          ? String(values.entry_date)
          : todayDhaka();
      const kind = values.kind === 'grid' ? 'grid' : 'line';
      const gridRows = serializeGridData(values.grid_data);
      const attachmentName = values.attachment_name ? String(values.attachment_name).slice(0, 250) : null;
      const attachmentData = values.attachment_url ? String(values.attachment_url).slice(0, 450000) : null;

      let taskSnap;
      try {
        taskSnap = await getDoc(doc(db, 'tasks', taskId));
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, `tasks/${taskId}`);
      }
      if (!taskSnap.exists()) return { data: null, error: { message: 'Task not found.' }, status: 404 };
      const taskData = taskSnap.data();

      const updateId = makeId('upd');
      try {
        await setDoc(doc(db, 'tasks', taskId, 'updates', updateId), {
          id: updateId,
          task_id: taskId,
          note,
          entry_date: entryDate,
          kind,
          grid_rows: gridRows,
          attachment_name: attachmentName,
          attachment_data: attachmentData,
          created_by: uid,
          last_changed_by: uid,
          created_at: serverTimestamp(),
          updated_at: serverTimestamp(),
        });
        await updateDoc(doc(db, 'tasks', taskId), {
          last_update_at: serverTimestamp(),
          last_changed_by: uid,
          updated_at: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, `tasks/${taskId}/updates/${updateId}`);
      }

      updateToTaskMap.set(updateId, taskId);
      await logActivityEvent({
        task_id: taskId,
        task_code: taskData.code,
        task_name: taskData.name,
        assignees: taskData.assignees || [],
        event_type: 'comment_insert',
        update_text: note,
      });
      await notifyRecipients({
        task_id: taskId,
        task_code: taskData.code,
        task_name: taskData.name,
        event_type: 'comment_insert',
        title: `${cachedProfile.name} updated ${taskData.code}`,
        body: `${taskData.name}: ${note.slice(0, 200)}`,
        recipients: [...(taskData.assignees || []), ...getAllAdminIds()],
      });

      return { data: [{ id: updateId }], error: null, status: 200 };
    }

    if (op === 'update' || op === 'delete') {
      const updateId = String(filters.find((f: any) => f.c === 'id')?.v || '');
      const taskId = updateToTaskMap.get(updateId) || String(values.task_id || '');
      if (!updateId || !taskId) {
        return { data: null, error: { message: 'Update record not found. Refresh and try again.' }, status: 404 };
      }

      if (op === 'delete') {
        try {
          await deleteDoc(doc(db, 'tasks', taskId, 'updates', updateId));
        } catch (error) {
          handleFirestoreError(error, OperationType.DELETE, `tasks/${taskId}/updates/${updateId}`);
        }
        return { data: [{ id: updateId }], error: null, status: 200 };
      }

      const patch: Record<string, unknown> = {
        last_changed_by: uid,
        updated_at: serverTimestamp(),
      };
      if ('note' in values) patch.note = String(values.note || '').trim().slice(0, 20000);
      if ('entry_date' in values && /^\d{4}-\d{2}-\d{2}$/.test(String(values.entry_date))) {
        patch.entry_date = String(values.entry_date);
      }
      if ('grid_data' in values) patch.grid_rows = serializeGridData(values.grid_data);
      if ('attachment_name' in values) {
        patch.attachment_name = values.attachment_name ? String(values.attachment_name).slice(0, 250) : null;
      }
      if ('attachment_url' in values) {
        patch.attachment_data = values.attachment_url ? String(values.attachment_url).slice(0, 450000) : null;
      }

      try {
        await updateDoc(doc(db, 'tasks', taskId, 'updates', updateId), patch);
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `tasks/${taskId}/updates/${updateId}`);
      }
      return { data: [{ id: updateId }], error: null, status: 200 };
    }
  }

  return { data: null, error: { message: 'Unsupported operation.' }, status: 400 };
}

async function handleRpc(fn: string, args: Record<string, any> = {}) {
  if (!cachedProfile || !auth.currentUser) {
    return { data: null, error: { message: 'Please sign in to continue.' }, status: 401 };
  }
  const isAdmin = cachedProfile.role === 'admin';
  const uid = cachedProfile.id;

  if (!isAdmin) {
    return { data: null, error: { message: 'Management permission required.' }, status: 403 };
  }

  if (fn === 'review_task') {
    const taskId = String(args.task_id || '');
    const decision = String(args.decision || '');
    const remarks = String(args.remarks || '').trim().slice(0, 10000);
    if (!taskId || !['close', 'reassign'].includes(decision)) {
      return { data: null, error: { message: 'Invalid review action.' }, status: 400 };
    }

    let snap;
    try {
      snap = await getDoc(doc(db, 'tasks', taskId));
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `tasks/${taskId}`);
    }
    if (!snap.exists()) return { data: null, error: { message: 'Task not found.' }, status: 404 };
    const existing = snap.data();

    const batch = writeBatch(db);
    const taskPatch: Record<string, unknown> = {
      last_changed_by: uid,
      updated_at: serverTimestamp(),
    };
    let assignees: string[] = existing.assignees || [existing.assigned_to];

    if (decision === 'close') {
      taskPatch.status = 'closed';
      taskPatch.closed_at = serverTimestamp();
    } else {
      const nextAssignees = Array.from(
        new Set((Array.isArray(args.assignees) ? args.assignees : []).map((x: unknown) => String(x)).filter(Boolean)),
      ).slice(0, 50);
      if (!nextAssignees.length) {
        return { data: null, error: { message: 'Select at least one assignee.' }, status: 400 };
      }
      assignees = nextAssignees;
      taskPatch.status = 'open';
      taskPatch.assignees = nextAssignees;
      taskPatch.assigned_to = nextAssignees[0];
      taskPatch.completed_at = null;
      taskPatch.closed_at = null;
      taskPatch.management_assigned = true;
    }

    if (remarks) {
      taskPatch.last_update_at = serverTimestamp();
    }
    batch.update(doc(db, 'tasks', taskId), taskPatch);

    if (remarks) {
      const updId = makeId('upd');
      batch.set(doc(db, 'tasks', taskId, 'updates', updId), {
        id: updId,
        task_id: taskId,
        note: `[Management ${decision === 'close' ? 'approval' : 'reassignment'}] ${remarks}`,
        entry_date: todayDhaka(),
        kind: 'line',
        grid_rows: null,
        attachment_name: null,
        attachment_data: null,
        created_by: uid,
        last_changed_by: uid,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    }

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `tasks/${taskId}`);
    }

    await logActivityEvent({
      task_id: taskId,
      task_code: existing.code,
      task_name: existing.name,
      assignees,
      event_type: decision === 'close' ? 'management_approved' : 'reassigned',
      update_text: remarks || (decision === 'close' ? 'Approved and closed by management.' : 'Reassigned by management.'),
    });

    await notifyRecipients({
      task_id: taskId,
      task_code: existing.code,
      task_name: existing.name,
      event_type: decision === 'close' ? 'management_approved' : 'reassigned',
      title:
        decision === 'close'
          ? `${cachedProfile.name} closed ${existing.code}`
          : `${cachedProfile.name} reassigned ${existing.code}`,
      body: `${existing.name}${remarks ? ` — ${remarks.slice(0, 200)}` : ''}`,
      recipients: assignees,
    });

    return { data: { ok: true }, error: null, status: 200 };
  }

  if (fn === 'bulk_close_tasks') {
    const ids = Array.from(
      new Set((Array.isArray(args.task_ids) ? args.task_ids : []).map((x: unknown) => String(x)).filter(Boolean)),
    ).slice(0, 200);
    const remarks = String(args.remarks || '').trim().slice(0, 10000);
    if (!ids.length) return { data: null, error: { message: 'Select at least one completed task.' }, status: 400 };

    const batch = writeBatch(db);
    const closedTasks: Array<{ id: string; code: string; name: string; assignees: string[] }> = [];

    for (const taskId of ids) {
      let snap;
      try {
        snap = await getDoc(doc(db, 'tasks', taskId));
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, `tasks/${taskId}`);
      }
      if (!snap.exists()) continue;
      const t = snap.data();
      if (t.status !== 'completed') continue;

      const bulkPatch: Record<string, unknown> = {
        status: 'closed',
        closed_at: serverTimestamp(),
        last_changed_by: uid,
        updated_at: serverTimestamp(),
      };
      if (remarks) bulkPatch.last_update_at = serverTimestamp();
      batch.update(doc(db, 'tasks', taskId), bulkPatch);

      if (remarks) {
        const updId = makeId('upd');
        batch.set(doc(db, 'tasks', taskId, 'updates', updId), {
          id: updId,
          task_id: taskId,
          note: `[Management bulk close] ${remarks}`,
          entry_date: todayDhaka(),
          kind: 'line',
          grid_rows: null,
          attachment_name: null,
          attachment_data: null,
          created_by: uid,
          last_changed_by: uid,
          created_at: serverTimestamp(),
          updated_at: serverTimestamp(),
        });
      }
      closedTasks.push({ id: taskId, code: t.code, name: t.name, assignees: t.assignees || [] });
    }

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'tasks');
    }

    for (const t of closedTasks) {
      await logActivityEvent({
        task_id: t.id,
        task_code: t.code,
        task_name: t.name,
        assignees: t.assignees,
        event_type: 'management_approved',
        update_text: remarks || 'Closed in management batch review.',
      });
    }

    return { data: { closed_count: closedTasks.length }, error: null, status: 200 };
  }

  if (fn === 'tracker_add_member') {
    const name = String(args.p_name || '').trim().slice(0, 200);
    const email = String(args.p_email || args.p_login_id || '').trim().toLowerCase().slice(0, 200);
    const loginId = String(args.p_login_id || email).trim().slice(0, 100);
    const role: 'admin' | 'member' = args.p_role === 'admin' ? 'admin' : 'member';
    if (!name || !email || !email.includes('@')) {
      return { data: null, error: { message: 'Enter a valid full name and email address.' }, status: 400 };
    }
    const inviteId = await sha256Hex(email);
    try {
      const existingInvite = await getDoc(doc(db, 'member_invites', inviteId));
      if (existingInvite.exists()) {
        await updateDoc(doc(db, 'member_invites', inviteId), {
          name,
          login_id: loginId,
          role,
        });
      } else {
        await setDoc(doc(db, 'member_invites', inviteId), {
          id: inviteId,
          email,
          name,
          login_id: loginId,
          role,
          created_by: uid,
          created_at: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `member_invites/${inviteId}`);
    }
    return { data: { id: `invite_${inviteId}` }, error: null, status: 200 };
  }

  if (fn === 'tracker_reset_password') {
    const targetId = String(args.p_profile_id || '');
    if (!targetId) return { data: null, error: { message: 'Member ID required.' }, status: 400 };
    let email = '';
    if (targetId.startsWith('invite_')) {
      const invSnap = await getDoc(doc(db, 'member_invites', targetId.slice('invite_'.length)));
      email = invSnap.exists() ? String(invSnap.data().email || '') : '';
    } else {
      const profSnap = await getDoc(doc(db, 'profiles', targetId));
      email = profSnap.exists() ? String(profSnap.data().email || '') : '';
    }
    if (!email) return { data: null, error: { message: 'Member email not found.' }, status: 404 };
    try {
      await sendPasswordResetEmail(auth, email);
      return { data: { ok: true, email, sign_in_again: false }, error: null, status: 200 };
    } catch (error) {
      return { data: null, error: { message: formatAuthError(error) }, status: 400 };
    }
  }

  return { data: null, error: { message: 'Unsupported management action.' }, status: 400 };
}

async function handleReport(payload: Record<string, any>) {
  if (!cachedProfile || cachedProfile.role !== 'admin') {
    return { data: null, error: { message: 'Reports are available to management only.' }, status: 403 };
  }

  const kind = payload.kind === 'unupdated' ? 'unupdated' : 'activity';
  const from = String(payload.from || todayDhaka());
  const to = String(payload.to || todayDhaka());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    return { data: null, error: { message: 'Choose a valid start and end date.' }, status: 400 };
  }

  const startMs = Date.parse(`${from}T00:00:00+06:00`);
  const endMs = Date.parse(`${to}T00:00:00+06:00`) + 86400000;
  const asOf = payload.as_of ? String(payload.as_of) : new Date().toISOString();
  const asOfMs = Date.parse(asOf);
  const offset = Math.max(0, Number(payload.offset) || 0);
  const pageLimit = Math.min(Math.max(1, Number(payload.limit) || 50), 500);
  const includeClosed = payload.include_closed !== false;

  await refreshDirectory();

  let events: Array<Record<string, any>> = [];
  let tasks: Array<Record<string, any>> = [];

  try {
    const [evtSnap, taskSnap] = await Promise.all([
      getDocs(query(collection(db, 'activity_events'), limit(1000))),
      getDocs(query(collection(db, 'tasks'), limit(500))),
    ]);
    events = evtSnap.docs.map((d) => {
      const e = d.data();
      return {
        id: d.id,
        task_id: e.task_id,
        task_code: e.task_code,
        task_name: e.task_name,
        assigned_names: e.assigned_names,
        event_type: e.event_type,
        actor_name: e.actor_name,
        update_text: e.update_text,
        created_at: tsToIso(e.created_at) || new Date().toISOString(),
        source_kind: 'live',
      };
    });
    tasks = taskSnap.docs.map((d) => serializeTaskDoc(d.id, d.data()));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'activity_events');
  }

  const beforeEnd = events.filter((e) => {
    const ms = Date.parse(e.created_at);
    return ms < endMs && ms <= asOfMs;
  });
  const inRange = beforeEnd.filter((e) => Date.parse(e.created_at) >= startMs);

  let rows: Array<Record<string, any>>;
  if (kind === 'activity') {
    rows = inRange.sort((a, b) => b.created_at.localeCompare(a.created_at));
  } else {
    rows = tasks
      .filter((t) => {
        const createdMs = Date.parse(t.created_at);
        if (!(createdMs < endMs && createdMs <= asOfMs)) return false;
        if (!includeClosed && ['closed', 'management_complete'].includes(t.status)) return false;
        return !inRange.some((e) => e.task_id === t.id);
      })
      .map((t) => ({
        task_id: t.id,
        task_code: t.code,
        task_name: t.name,
        assigned_names: assignedNamesFor(t.assignees, t.assigned_to),
        created_at: t.created_at,
        last_update_at:
          beforeEnd
            .filter((e) => e.task_id === t.id && e.event_type !== 'task_created')
            .sort((a, b) => b.created_at.localeCompare(a.created_at))[0]?.created_at || t.last_update_at || null,
      }));
  }

  return {
    data: {
      rows: rows.slice(offset, offset + pageLimit),
      total: rows.length,
      as_of: asOf,
      from,
      to,
      kind,
      tracking_started_at: new Date().toISOString(),
      history_note: 'Backed by live Firebase Firestore activity history.',
    },
    error: null,
    status: 200,
  };
}

async function handleNotificationSettings(save = false, payload: Record<string, any> = {}) {
  if (!cachedProfile || cachedProfile.role !== 'admin') {
    return { data: null, error: { message: 'Admin access required.' }, status: 403 };
  }

  if (save) {
    const eventType = String(payload.event_type || '').trim();
    const reset = Boolean(payload.reset);
    const defaultTpl = DEFAULT_TEMPLATES.find((t) => t.event_type === eventType) || DEFAULT_TEMPLATES[0];
    const titleTemplate = (reset ? defaultTpl.title_template : String(payload.title_template || '').trim()).slice(0, 300);
    const bodyTemplate = (reset ? defaultTpl.body_template : String(payload.body_template || '').trim()).slice(0, 1000);
    const nextRev = (Number(payload.revision) || 0) + 1;

    try {
      await setDoc(doc(db, 'notification_templates', eventType), {
        event_type: eventType,
        title_template: titleTemplate,
        body_template: bodyTemplate,
        revision: nextRev,
        updated_by: cachedProfile.id,
        updated_at: serverTimestamp(),
      });
      const auditId = makeId('ntpl');
      await setDoc(doc(db, 'notification_template_audit', auditId), {
        id: auditId,
        event_type: eventType,
        actor_id: cachedProfile.id,
        actor_name: cachedProfile.name.slice(0, 200),
        action: reset ? 'reset' : 'updated',
        title_template: titleTemplate,
        body_template: bodyTemplate,
        created_at: serverTimestamp(),
      });
      return { data: { ok: true, revision: nextRev }, error: null, status: 200 };
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `notification_templates/${eventType}`);
    }
  }

  try {
    const [tplSnap, auditSnap] = await Promise.all([
      getDocs(query(collection(db, 'notification_templates'), limit(50))),
      getDocs(query(collection(db, 'notification_template_audit'), limit(50))),
    ]);
    const byType = new Map<string, TemplateRecord>();
    for (const d of DEFAULT_TEMPLATES) byType.set(d.event_type, { ...d });
    for (const d of tplSnap.docs) {
      const data = d.data();
      byType.set(d.id, {
        event_type: d.id,
        title_template: String(data.title_template || ''),
        body_template: String(data.body_template || ''),
        revision: Number(data.revision) || 0,
        updated_at: tsToIso(data.updated_at) || undefined,
      });
    }
    const history = auditSnap.docs
      .map((d) => {
        const a = d.data();
        return {
          id: d.id,
          event_type: a.event_type,
          actor_name: a.actor_name,
          action: a.action,
          title_template: a.title_template,
          body_template: a.body_template,
          created_at: tsToIso(a.created_at) || new Date().toISOString(),
        };
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, 30);
    return {
      data: {
        templates: Array.from(byType.values()).sort((a, b) => a.event_type.localeCompare(b.event_type)),
        history,
      },
      error: null,
      status: 200,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'notification_templates');
  }
}

async function handleNotificationRead(payload: Record<string, any>) {
  if (!cachedProfile) return { data: null, error: { message: 'Sign in required.' }, status: 401 };
  const markUnread = Boolean(payload.unread);
  const targets = notificationsCache.filter((n) => {
    if (payload.id) return n.id === payload.id;
    if (payload.event_id) return n.event_id === payload.event_id;
    if (payload.through) return !n.read_at && n.created_at <= String(payload.through);
    return false;
  });

  if (!targets.length) return { data: { ok: true }, error: null, status: 200 };

  const batch = writeBatch(db);
  for (const n of targets.slice(0, 100)) {
    batch.update(doc(db, 'notifications', n.id), {
      read_at: markUnread ? null : serverTimestamp(),
    });
  }
  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'notifications');
  }
  return { data: { ok: true }, error: null, status: 200 };
}

function startNotificationListener(cb: (data: { items: NotificationRecord[]; unread: number }) => void): void {
  stopNotificationListener();
  notificationChangeCallback = cb;
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return;

  const q = query(collection(db, 'notifications'), where('recipient_id', '==', uid), limit(100));
  notificationUnsubscribe = onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs
        .map((d) => {
          const n = d.data();
          return {
            id: d.id,
            event_id: String(n.event_id || ''),
            recipient_id: String(n.recipient_id || ''),
            task_id: String(n.task_id || ''),
            task_code: String(n.task_code || ''),
            task_name: String(n.task_name || ''),
            event_type: String(n.event_type || ''),
            title: String(n.title || ''),
            body: String(n.body || ''),
            title_text: String(n.title || ''),
            body_text: String(n.body || ''),
            actor_id: String(n.actor_id || ''),
            actor_name: String(n.actor_name || ''),
            changer_name: String(n.actor_name || ''),
            read_at: tsToIso(n.read_at),
            created_at: tsToIso(n.created_at) || new Date().toISOString(),
          };
        })
        .sort((a, b) => b.created_at.localeCompare(a.created_at));

      notificationsCache = items;
      const unread = items.filter((i) => !i.read_at).length;
      notificationChangeCallback?.({ items, unread });
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'notifications');
    },
  );
}

function stopNotificationListener(): void {
  if (notificationUnsubscribe) {
    notificationUnsubscribe();
    notificationUnsubscribe = null;
  }
  notificationsCache = [];
  notificationChangeCallback = null;
}

async function trackerApi(payload: Record<string, any>) {
  try {
    const action = String(payload.action || '');
    if (action === 'bootstrap') {
      if (!auth.currentUser) {
        return { data: null, error: { message: 'Please sign in.' }, status: 401 };
      }
      if (!auth.currentUser.emailVerified) {
        return { data: null, error: { message: 'EMAIL_NOT_VERIFIED' }, status: 403 };
      }
      const profile = await ensureUserProfile(auth.currentUser);
      return { data: profile, error: null, status: 200 };
    }
    if (action === 'query') return await handleQuery(payload);
    if (action === 'rpc') return await handleRpc(String(payload.fn || ''), payload.args || {});
    if (action === 'report') return await handleReport(payload);
    if (action === 'notifications') {
      const unread = notificationsCache.filter((n) => !n.read_at).length;
      return { data: { items: notificationsCache, unread }, error: null, status: 200 };
    }
    if (action === 'notification_read') return await handleNotificationRead(payload);
    if (action === 'notification_settings') return await handleNotificationSettings(false);
    if (action === 'notification_settings_save') return await handleNotificationSettings(true, payload);
    if (action === 'upload') {
      const base64 = String(payload.base64 || '');
      const estimatedBytes = Math.floor((base64.length * 3) / 4);
      if (estimatedBytes > MAX_ATTACHMENT_BYTES) {
        return {
          data: null,
          error: { message: 'In Firestore mode, inline attachments must be 300 KB or smaller.' },
          status: 400,
        };
      }
      const mime = String(payload.type || 'application/octet-stream').replace(/[^a-zA-Z0-9/+.-]/g, '').slice(0, 80);
      const name = String(payload.name || 'attachment').slice(0, 250);
      return {
        data: { url: `data:${mime};base64,${base64}`, name },
        error: null,
        status: 200,
      };
    }
    if (action === 'push_subscribe' || action === 'push_unsubscribe') {
      return { data: { ok: true }, error: null, status: 200 };
    }
    return { data: null, error: { message: 'Unsupported action.' }, status: 400 };
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    let friendly = rawMsg;
    try {
      const parsed = JSON.parse(rawMsg);
      if (parsed?.error) friendly = parsed.error;
    } catch {
      // plain string error
    }
    return { data: null, error: { message: friendly }, status: 400 };
  }
}

const bridge = {
  trackerApi,
  startNotificationListener,
  stopNotificationListener,

  onAuthReady(callback: (state: { status: 'signed_out' | 'unverified' | 'signed_in'; profile?: ProfileRecord; email?: string }) => void) {
    let settled = false;
    return onAuthStateChanged(auth, async (user) => {
      if (!user) {
        cachedProfile = null;
        stopNotificationListener();
        callback({ status: 'signed_out' });
        settled = true;
        return;
      }
      if (!user.emailVerified) {
        cachedProfile = null;
        stopNotificationListener();
        callback({ status: 'unverified', email: user.email || '' });
        settled = true;
        return;
      }
      try {
        const profile = await ensureUserProfile(user);
        callback({ status: 'signed_in', profile });
      } catch (error) {
        console.error('Firebase bootstrap error:', error);
        if (!settled) callback({ status: 'signed_out' });
      }
      settled = true;
    });
  },

  async signInWithGoogleIdToken() {
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      const idToken = await cred.user.getIdToken();
      return { idToken, error: null };
    } catch (error) {
      return { idToken: null, error: { message: formatAuthError(error) } };
    }
  },

  async signInWithGoogle() {
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      const profile = await ensureUserProfile(cred.user);
      return { data: profile, error: null };
    } catch (error) {
      return { data: null, error: { message: formatAuthError(error) } };
    }
  },

  async signInWithEmail(email: string, password: string) {
    try {
      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
      if (!cred.user.emailVerified) {
        return {
          data: null,
          unverified: true,
          email: cred.user.email || email.trim(),
          error: { message: 'Please verify your email address first. Check your inbox or click Resend verification.' },
        };
      }
      const profile = await ensureUserProfile(cred.user);
      return { data: profile, error: null };
    } catch (error) {
      return { data: null, error: { message: formatAuthError(error) } };
    }
  },

  async registerWithEmail(name: string, email: string, password: string) {
    try {
      if (password.length < 8) {
        return { data: null, error: { message: 'Use a password of at least 8 characters.' } };
      }
      const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
      if (name.trim()) {
        await updateProfile(cred.user, { displayName: name.trim().slice(0, 200) });
      }
      await sendEmailVerification(cred.user);
      return {
        data: null,
        unverified: true,
        email: cred.user.email || email.trim(),
        error: null,
      };
    } catch (error) {
      return { data: null, error: { message: formatAuthError(error) } };
    }
  },

  async resendVerification() {
    try {
      if (!auth.currentUser) return { error: { message: 'Sign in first.' } };
      await sendEmailVerification(auth.currentUser);
      return { error: null };
    } catch (error) {
      return { error: { message: formatAuthError(error) } };
    }
  },

  async checkVerification() {
    try {
      if (!auth.currentUser) return { data: null, error: { message: 'Sign in first.' } };
      await auth.currentUser.reload();
      if (!auth.currentUser.emailVerified) {
        return { data: null, error: { message: 'Email is not verified yet. Open the link in your inbox, then click again.' } };
      }
      await auth.currentUser.getIdToken(true);
      const profile = await ensureUserProfile(auth.currentUser);
      return { data: profile, error: null };
    } catch (error) {
      return { data: null, error: { message: formatAuthError(error) } };
    }
  },

  async sendPasswordReset(email: string) {
    try {
      const target = email.trim();
      if (!target || !target.includes('@')) {
        return { error: { message: 'Enter your account email address first.' } };
      }
      await sendPasswordResetEmail(auth, target);
      return { error: null };
    } catch (error) {
      return { error: { message: formatAuthError(error) } };
    }
  },

  getAuthProviders(): string[] {
    return auth.currentUser?.providerData?.map((p) => p.providerId) || [];
  },

  async updateOwnCredentials(input: {
    name: string;
    login_id: string;
    currentPassword?: string;
    newPassword?: string;
  }) {
    const user = auth.currentUser;
    if (!user || !cachedProfile) {
      return { data: null, error: { message: 'Sign in required.' } };
    }

    const cleanName = input.name.trim().slice(0, 200);
    const cleanLogin = input.login_id.trim().slice(0, 100);
    if (!cleanName || !cleanLogin) {
      return { data: null, error: { message: 'Name and Login ID are required.' } };
    }

    // Update password if requested (Email/Password accounts)
    if (input.newPassword) {
      if (input.newPassword.length < 8) {
        return { data: null, error: { message: 'New password must be at least 8 characters.' } };
      }
      const hasPasswordProvider = user.providerData.some((p) => p.providerId === 'password');
      if (!hasPasswordProvider) {
        return {
          data: null,
          error: {
            message:
              'This account signs in with Google. To change your Google password, update it in your Google Account settings.',
          },
        };
      }
      if (!input.currentPassword) {
        return { data: null, error: { message: 'Enter your current password to set a new password.' } };
      }
      try {
        const cred = EmailAuthProvider.credential(user.email || '', input.currentPassword);
        await reauthenticateWithCredential(user, cred);
        await updatePassword(user, input.newPassword);
      } catch (error) {
        return { data: null, error: { message: formatAuthError(error) } };
      }
    }

    try {
      await updateProfile(user, { displayName: cleanName });
      await updateDoc(doc(db, 'profiles', user.uid), {
        name: cleanName,
        login_id: cleanLogin,
        updated_at: serverTimestamp(),
      });
      await updateDoc(doc(db, 'directory', user.uid), {
        name: cleanName,
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `profiles/${user.uid}`);
    }

    cachedProfile = { ...cachedProfile, name: cleanName, login_id: cleanLogin };
    await refreshDirectory();
    return { data: cachedProfile, error: null };
  },

  async signOut() {
    stopNotificationListener();
    cachedProfile = null;
    await signOut(auth);
  },
};

declare global {
  interface Window {
    __taskflowFirebase?: typeof bridge;
  }
}

window.__taskflowFirebase = bridge;
window.dispatchEvent(new CustomEvent('taskflow:firebase-ready'));

export default bridge;

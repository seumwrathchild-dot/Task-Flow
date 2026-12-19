import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  activityEvents,
  attachments,
  dailyGrids,
  notificationTemplateAudit,
  notificationTemplates,
  notifications,
  profiles,
  taskUpdates,
  tasks,
} from '../src/db/schema.ts';
import { ensureSeeded, type PublicProfile } from './taskflow-store.ts';

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB per object

const FORBIDDEN_TOP_LEVEL_KEYS = [
  'sessions',
  'tt_sessions',
  'gateway_secrets',
  'tt_sites_config',
  'sites_config',
  'login_attempts',
  'tt_login_attempts',
  'push_subscriptions',
  'tt_push_subscriptions',
] as const;

const VALID_STATUSES = new Set(['open', 'in_progress', 'completed', 'closed', 'management_complete']);

export interface ImportOptions {
  dryRun?: boolean;
  /**
   * Optional base directory for resolving attachment `file_path` / `storage_path`
   * on local disk. MUST ONLY be supplied by the trusted CLI script, never by HTTP routes.
   */
  attachmentsDir?: string;
}

export interface SnapshotImportSummary {
  dry_run: boolean;
  version: string;
  tables_written: string[];
  counts: {
    profiles_mapped: number;
    profiles_unmapped: number;
    tasks: number;
    task_updates: number;
    daily_grids: number;
    attachments: number;
    attachments_linked_to_updates: number;
    attachment_bytes: number;
    activity_events: number;
    notifications: number;
    notification_templates: number;
    notification_template_audit: number;
  };
  skipped: {
    tasks: number;
    task_updates: number;
    daily_grids: number;
    attachments: number;
    activity_events: number;
    notifications: number;
    notification_templates: number;
    notification_template_audit: number;
  };
  profile_mapping: {
    mapped: Array<{ source_id: string; target_id: string; login_id: string }>;
    unmapped: Array<{ source_id: string; login_id: string | null; name: string | null }>;
  };
  ignored_sections: string[];
  warnings: string[];
}

type RawRecord = Record<string, unknown>;

function asArray(value: unknown): RawRecord[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is RawRecord => Boolean(item) && typeof item === 'object' && !Array.isArray(item));
}

function pickArray(payload: RawRecord, keys: string[]): RawRecord[] {
  const combined: RawRecord[] = [];
  for (const key of keys) {
    if (key in payload) {
      combined.push(...asArray(payload[key]));
    }
  }
  return combined;
}

function asString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function asBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const low = value.trim().toLowerCase();
    if (low === 'true' || low === '1' || low === 'yes') return true;
    if (low === 'false' || low === '0' || low === 'no') return false;
  }
  return fallback;
}

function asInt(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function asDate(value: unknown, fallback?: Date): Date | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value.trim());
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return fallback ?? null;
}

function asDateRequired(value: unknown): Date {
  return asDate(value) ?? new Date();
}

function asYmd(value: unknown, fallbackDate: Date): string {
  const s = asString(value);
  if (s && /^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (s && /^\d{4}-\d{2}-\d{2}T/.test(s)) return s.slice(0, 10);
  return fallbackDate.toISOString().slice(0, 10);
}

function sanitizeHashtags(raw: unknown): string[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = raw.split(/[\s,]+/);
    }
  }
  const seen = new Set<string>();
  for (const item of list) {
    const clean = String(item || '')
      .trim()
      .replace(/^#+/, '')
      .toLowerCase()
      .slice(0, 64);
    if (clean) seen.add(clean);
    if (seen.size >= 20) break;
  }
  return Array.from(seen);
}

function parseGridData(raw: unknown): unknown[] | null {
  if (raw === null || raw === undefined) return null;
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function parseJsonValue(raw: unknown): unknown {
  if (raw === null || raw === undefined) return [];
  if (typeof raw === 'string' && raw.trim()) {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  return raw;
}

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Normalizes a Supabase storage URL or bucket/object path into its canonical storage_path
 * (e.g. "https://.../storage/v1/object/public/task-attachments/abc/file.pdf" -> "abc/file.pdf").
 */
export function normalizeStoragePath(raw: string | null): string | null {
  if (!raw) return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;

  // Strip query string and hash first
  cleaned = cleaned.split('#')[0].split('?')[0].trim();

  // Extract object path after Supabase storage URLs: /storage/v1/object/(public|authenticated|sign)/<bucket>/<path>
  const storageMatch = cleaned.match(/\/storage\/v1\/object\/(?:public|authenticated|sign)\/([^/]+)\/(.+)$/i);
  if (storageMatch && storageMatch[2]) {
    cleaned = safeDecode(storageMatch[2]);
  } else {
    // Also handle /storage/v1/object/<bucket>/<path>
    const plainStorageMatch = cleaned.match(/\/storage\/v1\/object\/([^/]+)\/(.+)$/i);
    if (plainStorageMatch && plainStorageMatch[2]) {
      cleaned = safeDecode(plainStorageMatch[2]);
    } else if (/^https?:\/\//i.test(cleaned)) {
      try {
        const u = new URL(cleaned);
        cleaned = safeDecode(u.pathname);
      } catch {
        // keep cleaned
      }
    } else {
      cleaned = safeDecode(cleaned);
    }
  }

  cleaned = cleaned.replace(/^\/+/, '').replace(/\/{2,}/g, '/');
  return cleaned || null;
}

/**
 * Generates lookup keys for matching tt_task_updates.attachment_url against attachments.storage_path
 * regardless of whether either side includes the bucket prefix or URL encoding.
 */
function storagePathLookupKeys(raw: string | null): string[] {
  if (!raw) return [];
  const keys = new Set<string>();
  const trimmed = raw.trim();
  if (!trimmed) return [];

  const noQuery = trimmed.split('#')[0].split('?')[0].trim();
  const normalized = normalizeStoragePath(trimmed);
  if (normalized) {
    keys.add(normalized);
    keys.add(normalized.toLowerCase());
    // If there are multiple path segments, also add the bucket-stripped suffix (e.g. "bucket/dir/file" -> "dir/file")
    const slashIdx = normalized.indexOf('/');
    if (slashIdx > 0 && slashIdx < normalized.length - 1) {
      const withoutFirst = normalized.slice(slashIdx + 1);
      keys.add(withoutFirst);
      keys.add(withoutFirst.toLowerCase());
    }
  }

  // Also include bucket+object form if a Supabase storage URL was supplied
  const storageMatch = noQuery.match(/\/storage\/v1\/object\/(?:public|authenticated|sign)\/([^/]+)\/(.+)$/i);
  if (storageMatch && storageMatch[1] && storageMatch[2]) {
    const withBucket = `${safeDecode(storageMatch[1])}/${safeDecode(storageMatch[2])}`.replace(/^\/+/, '');
    keys.add(withBucket);
    keys.add(withBucket.toLowerCase());
  }

  // Include raw path without leading slash if non-URL
  if (!/^https?:\/\//i.test(noQuery)) {
    const rawRel = safeDecode(noQuery).replace(/^\/+/, '');
    if (rawRel) {
      keys.add(rawRel);
      keys.add(rawRel.toLowerCase());
    }
  }

  return Array.from(keys);
}

function deterministicId(prefix: string, seed: string): string {
  const hash = crypto.createHash('sha256').update(`${prefix}:${seed}`).digest('hex');
  return `${prefix}_${hash.slice(0, 32)}`;
}

function decodeBase64Payload(raw: string): { buffer: Buffer; mimeFromUri: string | null } {
  const trimmed = raw.trim();
  const dataUriMatch = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
  if (dataUriMatch) {
    return {
      mimeFromUri: dataUriMatch[1].trim(),
      buffer: Buffer.from(dataUriMatch[2].replace(/\s+/g, ''), 'base64'),
    };
  }
  return {
    mimeFromUri: null,
    buffer: Buffer.from(trimmed.replace(/\s+/g, ''), 'base64'),
  };
}

async function readSafeLocalFile(baseDir: string, relPath: string): Promise<Buffer | null> {
  const resolvedBase = path.resolve(baseDir);
  const candidate = path.resolve(resolvedBase, relPath.replace(/^\/+/, ''));
  if (!candidate.startsWith(resolvedBase + path.sep) && candidate !== resolvedBase) {
    throw new Error(`Attachment path escapes attachmentsDir: ${relPath}`);
  }
  try {
    return await fs.readFile(candidate);
  } catch {
    return null;
  }
}

export async function importTaskflowSnapshot(
  rawPayload: unknown,
  actor: PublicProfile,
  options: ImportOptions = {},
): Promise<SnapshotImportSummary> {
  if (actor.role !== 'admin') {
    throw new Error('Only administrators may import TaskFlow snapshots.');
  }
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    throw new Error('Snapshot payload must be a JSON object.');
  }

  await ensureSeeded();

  const payload = rawPayload as RawRecord;
  const dryRun = options.dryRun ?? asBoolean(payload['dry_run'], false);
  const version = asString(payload['version']) || '1.0';
  const warnings: string[] = [];

  // 1. Detect and explicitly ignore forbidden/ephemeral security sections
  const ignoredSections: string[] = [];
  for (const forbidden of FORBIDDEN_TOP_LEVEL_KEYS) {
    if (forbidden in payload && payload[forbidden] !== undefined) {
      ignoredSections.push(forbidden);
    }
  }

  // 2. Load current seeded PostgreSQL profiles and build Login ID lookup
  const dbProfiles = await db
    .select({
      id: profiles.id,
      loginId: profiles.loginId,
      name: profiles.name,
      role: profiles.role,
    })
    .from(profiles);

  const byLoginLower = new Map<string, { id: string; loginId: string; name: string; role: string }>();
  const byId = new Map<string, { id: string; loginId: string; name: string; role: string }>();
  let fallbackAdminId = actor.id;

  for (const p of dbProfiles) {
    byLoginLower.set(p.loginId.trim().toLowerCase(), p);
    byId.set(p.id, p);
    if (p.role === 'admin' && p.id === 'usr_nevada') {
      fallbackAdminId = p.id;
    }
  }

  // Map source_profile_id -> seeded_profile_id strictly by Login ID (never copy passwords)
  const sourceProfiles = pickArray(payload, ['profiles', 'tt_profiles']);
  const profileIdMap = new Map<string, string>();
  const mappedProfiles: Array<{ source_id: string; target_id: string; login_id: string }> = [];
  const unmappedProfiles: Array<{ source_id: string; login_id: string | null; name: string | null }> = [];

  for (const row of sourceProfiles) {
    const sourceId = asString(row['id']);
    const loginId = asString(row['login_id'] ?? row['loginId']);
    const name = asString(row['name'] ?? row['display_name']);
    if (!sourceId) continue;

    let matched = loginId ? byLoginLower.get(loginId.toLowerCase()) : undefined;
    if (!matched && byId.has(sourceId)) {
      matched = byId.get(sourceId);
    }

    if (matched) {
      profileIdMap.set(sourceId, matched.id);
      mappedProfiles.push({
        source_id: sourceId,
        target_id: matched.id,
        login_id: matched.loginId,
      });
    } else {
      unmappedProfiles.push({ source_id: sourceId, login_id: loginId, name });
      warnings.push(
        `Source profile ${sourceId} (login_id=${loginId ?? 'none'}, name=${name ?? 'unknown'}) did not match any seeded member by Login ID.`,
      );
    }
  }

  const mapProfileId = (rawId: unknown): string | null => {
    const id = asString(rawId);
    if (!id) return null;
    if (profileIdMap.has(id)) return profileIdMap.get(id)!;
    if (byId.has(id)) return id;
    const loginMatch = byLoginLower.get(id.toLowerCase());
    if (loginMatch) return loginMatch.id;
    return null;
  };

  // Preload existing tasks, task_updates, and attachments from PostgreSQL for chunked/multi-batch imports
  const existingTaskRows = await db.select({ id: tasks.id, code: tasks.code }).from(tasks);
  const knownTaskIds = new Set<string>(existingTaskRows.map((r) => r.id));
  const taskCodeById = new Map<string, string>(existingTaskRows.map((r) => [r.id, r.code]));

  const existingUpdateRows = await db
    .select({
      id: taskUpdates.id,
      taskId: taskUpdates.taskId,
      attachmentId: taskUpdates.attachmentId,
      attachmentName: taskUpdates.attachmentName,
      attachmentStoragePath: taskUpdates.attachmentStoragePath,
    })
    .from(taskUpdates);
  const knownUpdateIds = new Set<string>(existingUpdateRows.map((r) => r.id));

  const existingAttachmentRows = await db
    .select({
      id: attachments.id,
      name: attachments.name,
      storagePath: attachments.storagePath,
      updateId: attachments.updateId,
    })
    .from(attachments);

  // Build lookup indexes of already-stored attachments by storage_path variants & update_id
  const attachmentByPathKey = new Map<string, { id: string; name: string }>();
  const attachmentByUpdateId = new Map<string, { id: string; name: string }>();
  for (const att of existingAttachmentRows) {
    if (att.updateId) {
      attachmentByUpdateId.set(att.updateId, { id: att.id, name: att.name });
    }
    if (att.storagePath) {
      for (const k of storagePathLookupKeys(att.storagePath)) {
        attachmentByPathKey.set(k, { id: att.id, name: att.name });
      }
    }
  }

  // 3. Prepare tasks
  const rawTasks = pickArray(payload, ['tasks', 'tt_tasks']);
  const preparedTasks: Array<typeof tasks.$inferInsert> = [];
  let skippedTasks = 0;

  for (const row of rawTasks) {
    const id = asString(row['id']);
    const code = asString(row['code']);
    const name = asString(row['name']);
    if (!id || !code || !name) {
      skippedTasks += 1;
      warnings.push(`Skipped task missing required id/code/name (id=${id ?? 'none'}).`);
      continue;
    }

    const rawAssignees = Array.isArray(row['assignees'])
      ? row['assignees']
      : typeof row['assignees'] === 'string'
        ? (() => {
            try {
              const p = JSON.parse(row['assignees'] as string);
              return Array.isArray(p) ? p : [];
            } catch {
              return [];
            }
          })()
        : [];

    const mappedAssignees = Array.from(
      new Set(
        rawAssignees
          .map((item) => mapProfileId(item))
          .filter((v): v is string => Boolean(v)),
      ),
    );

    let assignedTo = mapProfileId(row['assigned_to'] ?? row['assignedTo']) || mappedAssignees[0] || null;
    if (!assignedTo) {
      assignedTo = fallbackAdminId;
      warnings.push(
        `Task ${code} (${id}) referenced unmapped assignee(s); defaulted assigned_to to ${fallbackAdminId}.`,
      );
    }
    if (!mappedAssignees.includes(assignedTo)) {
      mappedAssignees.unshift(assignedTo);
    }

    const rawStatus = (asString(row['status']) || 'open').toLowerCase();
    const status = VALID_STATUSES.has(rawStatus) ? rawStatus : 'open';

    const createdAt = asDateRequired(row['created_at'] ?? row['createdAt']);
    const updatedAt = asDate(row['updated_at'] ?? row['updatedAt'], createdAt) ?? createdAt;

    preparedTasks.push({
      id,
      code,
      name,
      details: asString(row['details']),
      status,
      assignedTo,
      assignees: mappedAssignees,
      createdBy: mapProfileId(row['created_by'] ?? row['createdBy']),
      lastChangedBy: mapProfileId(row['last_changed_by'] ?? row['lastChangedBy']),
      managementAssigned: asBoolean(row['management_assigned'] ?? row['managementAssigned'], false),
      hashtags: sanitizeHashtags(row['hashtags']),
      deadline: asString(row['deadline']),
      createdAt,
      updatedAt,
      completedAt: asDate(row['completed_at'] ?? row['completedAt']),
      closedAt: asDate(row['closed_at'] ?? row['closedAt']),
      lastUpdateAt: asDate(row['last_update_at'] ?? row['lastUpdateAt']),
    });
    knownTaskIds.add(id);
    taskCodeById.set(id, code);
  }

  // 4. Prepare per-user daily_grids (source tt_daily_grids: { id, user_id, grid_date, data, updated_at })
  const rawDailyGrids = pickArray(payload, ['daily_grids', 'tt_daily_grids']);
  const preparedDailyGrids: Array<typeof dailyGrids.$inferInsert> = [];
  let skippedDailyGrids = 0;

  for (const row of rawDailyGrids) {
    const id = asString(row['id']);
    const mappedUserId = mapProfileId(row['user_id'] ?? row['userId']);
    if (!id || !mappedUserId) {
      skippedDailyGrids += 1;
      warnings.push(
        `Skipped daily_grid ${id ?? 'unknown'}: missing id or user_id (${asString(row['user_id'] ?? row['userId']) ?? 'none'}) did not map to any seeded member.`,
      );
      continue;
    }

    const updatedAt = asDateRequired(row['updated_at'] ?? row['updatedAt']);
    const gridDate = asYmd(row['grid_date'] ?? row['gridDate'], updatedAt);
    const dataPayload = parseJsonValue(row['data']);

    preparedDailyGrids.push({
      id,
      userId: mappedUserId,
      gridDate,
      data: dataPayload,
      updatedAt,
    });
  }

  // 5. Prepare attachments and index them by storage_path variants + update_id
  const rawAttachments = pickArray(payload, ['attachments', 'attachment_files', 'storage_objects']);

  interface PreparedAttachment {
    row: typeof attachments.$inferInsert;
    pathKeys: string[];
    linkUpdateId: string | null;
  }

  const preparedAttachments: PreparedAttachment[] = [];
  let skippedAttachments = 0;
  let totalAttachmentBytes = 0;

  for (const row of rawAttachments) {
    const rawPath = asString(
      row['storage_path'] ?? row['storagePath'] ?? row['path'] ?? row['object_name'] ?? row['attachment_url'],
    );
    const storagePath = normalizeStoragePath(rawPath);
    const id = asString(row['id']) || (storagePath ? deterministicId('att', storagePath) : null);

    if (!id) {
      skippedAttachments += 1;
      warnings.push('Skipped attachment missing both id and storage_path.');
      continue;
    }

    const fallbackName = storagePath ? path.posix.basename(storagePath) : 'attachment.bin';
    const name = asString(row['name'] ?? row['filename'] ?? row['attachment_name']) || fallbackName;

    let buffer: Buffer | null = null;
    let mimeFromUri: string | null = null;

    const base64Raw = asString(row['data_base64'] ?? row['dataBase64'] ?? row['content_base64'] ?? row['data']);
    if (base64Raw) {
      const decoded = decodeBase64Payload(base64Raw);
      buffer = decoded.buffer;
      mimeFromUri = decoded.mimeFromUri;
    } else if (options.attachmentsDir) {
      const rel = asString(row['file_path'] ?? row['local_path']) || storagePath;
      if (rel) {
        buffer = await readSafeLocalFile(options.attachmentsDir, rel);
      }
    }

    if (!buffer || buffer.length === 0) {
      skippedAttachments += 1;
      warnings.push(
        `Skipped attachment ${id} (${name}): missing binary payload (provide data_base64 or CLI --attachments-dir).`,
      );
      continue;
    }

    if (buffer.length > MAX_ATTACHMENT_BYTES) {
      skippedAttachments += 1;
      warnings.push(`Skipped attachment ${id} (${name}): size ${buffer.length} bytes exceeds 10 MB limit.`);
      continue;
    }

    const mimeType =
      asString(row['mime_type'] ?? row['mimeType'] ?? row['content_type']) ||
      mimeFromUri ||
      'application/octet-stream';

    const rawTaskId = asString(row['task_id'] ?? row['taskId']);
    const rawUpdateId = asString(row['update_id'] ?? row['updateId']);
    const pathKeys = storagePathLookupKeys(rawPath || storagePath);

    for (const key of pathKeys) {
      attachmentByPathKey.set(key, { id, name });
    }
    if (rawUpdateId) {
      attachmentByUpdateId.set(rawUpdateId, { id, name });
    }

    totalAttachmentBytes += buffer.length;
    preparedAttachments.push({
      pathKeys,
      linkUpdateId: rawUpdateId,
      row: {
        id,
        taskId: rawTaskId && knownTaskIds.has(rawTaskId) ? rawTaskId : null,
        updateId: rawUpdateId,
        uploadedBy: mapProfileId(row['uploaded_by'] ?? row['uploadedBy']),
        storagePath,
        name: name.slice(0, 255),
        mimeType: mimeType.slice(0, 128),
        sizeBytes: buffer.length,
        data: buffer,
        createdAt: asDateRequired(row['created_at'] ?? row['createdAt']),
      },
    });
  }

  // 6. Prepare task_updates (do NOT mix per-user daily_grids into task_updates)
  const rawUpdates = pickArray(payload, ['task_updates', 'tt_task_updates', 'updates']);
  const preparedUpdates: Array<typeof taskUpdates.$inferInsert> = [];
  let skippedUpdates = 0;
  let linkedUpdatesCount = 0;

  for (const row of rawUpdates) {
    const id = asString(row['id']);
    const taskId = asString(row['task_id'] ?? row['taskId']);
    if (!id || !taskId) {
      skippedUpdates += 1;
      warnings.push(`Skipped task update missing required id/task_id (id=${id ?? 'none'}).`);
      continue;
    }
    if (!knownTaskIds.has(taskId)) {
      skippedUpdates += 1;
      warnings.push(`Skipped task update ${id}: parent task ${taskId} does not exist in snapshot or database.`);
      continue;
    }

    const createdAt = asDateRequired(row['created_at'] ?? row['createdAt']);
    const updatedAt = asDate(row['updated_at'] ?? row['updatedAt'], createdAt) ?? createdAt;
    const gridData = parseGridData(row['grid_data'] ?? row['gridData'] ?? row['grid']);
    const explicitKind = asString(row['kind']);
    const kind = explicitKind === 'grid' || gridData !== null ? 'grid' : 'line';

    let attachmentId = asString(row['attachment_id'] ?? row['attachmentId']);
    let attachmentName = asString(row['attachment_name'] ?? row['attachmentName']);

    const rawAttachmentRef = asString(row['attachment_url'] ?? row['attachment_path'] ?? row['storage_path']);
    const attachmentStoragePath = normalizeStoragePath(rawAttachmentRef);
    const refKeys = storagePathLookupKeys(rawAttachmentRef);

    // Resolve attachment_id from in-payload or already-imported PostgreSQL attachments
    if (!attachmentId && refKeys.length > 0) {
      for (const key of refKeys) {
        const match = attachmentByPathKey.get(key);
        if (match) {
          attachmentId = match.id;
          if (!attachmentName) attachmentName = match.name;
          break;
        }
      }
    }
    if (!attachmentId && attachmentByUpdateId.has(id)) {
      const match = attachmentByUpdateId.get(id)!;
      attachmentId = match.id;
      if (!attachmentName) attachmentName = match.name;
    }
    if (attachmentId) {
      linkedUpdatesCount += 1;
    }

    const note =
      typeof row['note'] === 'string'
        ? row['note']
        : typeof row['summary'] === 'string'
          ? row['summary']
          : '';

    preparedUpdates.push({
      id,
      taskId,
      note,
      entryDate: asYmd(row['entry_date'] ?? row['entryDate'], createdAt),
      kind,
      gridData,
      attachmentId,
      attachmentName,
      attachmentStoragePath,
      createdBy: mapProfileId(row['created_by'] ?? row['createdBy']),
      lastChangedBy: mapProfileId(row['last_changed_by'] ?? row['lastChangedBy']),
      createdAt,
      updatedAt,
    });
    knownUpdateIds.add(id);
  }

  // Build map of ALL updates (existing DB + current batch) by storage_path key so attachment batches
  // arriving after metadata automatically link back to task_updates.attachment_id and fill task_id/update_id!
  interface UpdateLinkTarget {
    id: string;
    taskId: string;
    attachmentId: string | null;
    attachmentName: string | null;
  }
  const updatesByPathKey = new Map<string, UpdateLinkTarget[]>();
  const updateById = new Map<string, UpdateLinkTarget>();

  const indexUpdateTarget = (u: {
    id: string;
    taskId: string;
    attachmentId: string | null;
    attachmentName: string | null;
    attachmentStoragePath: string | null;
  }) => {
    const target: UpdateLinkTarget = {
      id: u.id,
      taskId: u.taskId,
      attachmentId: u.attachmentId,
      attachmentName: u.attachmentName,
    };
    updateById.set(u.id, target);
    if (u.attachmentStoragePath) {
      for (const k of storagePathLookupKeys(u.attachmentStoragePath)) {
        const list = updatesByPathKey.get(k) || [];
        if (!list.some((x) => x.id === u.id)) list.push(target);
        updatesByPathKey.set(k, list);
      }
    }
  };

  for (const u of existingUpdateRows) indexUpdateTarget(u);
  for (const u of preparedUpdates) {
    indexUpdateTarget({
      id: u.id,
      taskId: u.taskId,
      attachmentId: u.attachmentId ?? null,
      attachmentName: u.attachmentName ?? null,
      attachmentStoragePath: u.attachmentStoragePath ?? null,
    });
  }

  // Cross-link attachments -> existing/new task_updates (essential for two-phase metadata + attachment batches)
  const backfillUpdateLinks: Array<{ updateId: string; attachmentId: string; attachmentName: string }> = [];
  const linkedUpdateIdSet = new Set<string>(preparedUpdates.filter((u) => u.attachmentId).map((u) => u.id));

  for (const item of preparedAttachments) {
    const matchedTargets = new Map<string, UpdateLinkTarget>();

    if (item.row.updateId && updateById.has(item.row.updateId)) {
      const target = updateById.get(item.row.updateId)!;
      matchedTargets.set(target.id, target);
    }
    for (const key of item.pathKeys) {
      const targets = updatesByPathKey.get(key);
      if (targets) {
        for (const t of targets) matchedTargets.set(t.id, t);
      }
    }

    const targets = Array.from(matchedTargets.values());
    if (targets.length > 0) {
      // Backfill attachment.updateId and attachment.taskId if not provided on the storage object row
      if (!item.row.updateId) {
        item.row.updateId = targets[0].id;
      }
      if (!item.row.taskId) {
        item.row.taskId = targets[0].taskId;
      }
      for (const target of targets) {
        if (!linkedUpdateIdSet.has(target.id)) {
          linkedUpdateIdSet.add(target.id);
          linkedUpdatesCount += 1;
        }
        backfillUpdateLinks.push({
          updateId: target.id,
          attachmentId: item.row.id,
          attachmentName: target.attachmentName || item.row.name,
        });
      }
    }

    // Ensure FK validity for attachment.updateId
    if (item.row.updateId && !knownUpdateIds.has(item.row.updateId)) {
      warnings.push(
        `Attachment ${item.row.id} referenced unknown update_id ${item.row.updateId}; stored with update_id=null.`,
      );
      item.row.updateId = null;
    }
  }

  // 7. Prepare activity_events (source tt_report_activity: includes source_key, task_state, captured_at, created_at)
  const rawActivity = pickArray(payload, [
    'tt_report_activity',
    'report_activity',
    'activity_events',
    'tt_activity_events',
  ]);
  const preparedActivity: Array<typeof activityEvents.$inferInsert> = [];
  let skippedActivity = 0;

  for (const row of rawActivity) {
    const id = asString(row['id']);
    const taskId = asString(row['task_id'] ?? row['taskId']);
    if (!id || !taskId) {
      skippedActivity += 1;
      warnings.push(`Skipped report activity row missing id/task_id (id=${id ?? 'none'}).`);
      continue;
    }
    const createdAt = asDateRequired(row['created_at'] ?? row['createdAt']);
    const capturedAt = asDate(row['captured_at'] ?? row['capturedAt'], createdAt) ?? createdAt;

    preparedActivity.push({
      id,
      sourceKey: asString(row['source_key'] ?? row['sourceKey']),
      taskId,
      taskCode: asString(row['task_code'] ?? row['taskCode']) ?? taskCodeById.get(taskId) ?? null,
      taskName: asString(row['task_name'] ?? row['taskName']) || 'Imported task',
      assignedNames: asString(row['assigned_names'] ?? row['assignedNames']) || 'Unassigned',
      eventType: asString(row['event_type'] ?? row['eventType']) || 'comment_insert',
      actorId: mapProfileId(row['actor_id'] ?? row['actorId']),
      actorName: asString(row['actor_name'] ?? row['actorName']) || 'System',
      updateText:
        typeof row['update_text'] === 'string'
          ? row['update_text']
          : typeof row['updateText'] === 'string'
            ? row['updateText']
            : '',
      taskState: parseJsonObject(row['task_state'] ?? row['taskState']),
      sourceKind: asString(row['source_kind'] ?? row['sourceKind']) || 'import',
      createdAt,
      capturedAt,
    });
  }

  // 8. Prepare notifications (source tt_notifications: title_text, body_text, changer_name, contributor_names, change_details)
  const rawNotifications = pickArray(payload, ['notifications', 'tt_notifications']);
  const preparedNotifications: Array<typeof notifications.$inferInsert> = [];
  let skippedNotifications = 0;

  for (const row of rawNotifications) {
    const id = asString(row['id']);
    const recipientId = mapProfileId(row['recipient_id'] ?? row['recipientId']);
    const taskId = asString(row['task_id'] ?? row['taskId']);
    if (!id || !recipientId || !taskId) {
      skippedNotifications += 1;
      if (id && !recipientId) {
        warnings.push(`Skipped notification ${id}: recipient_id did not map to any seeded member.`);
      }
      continue;
    }

    const taskName = asString(row['task_name'] ?? row['taskName']) || 'Imported task';
    const actorName =
      asString(row['changer_name'] ?? row['changerName'] ?? row['actor_name'] ?? row['actorName']) || 'System';
    const contributorNames = asString(row['contributor_names'] ?? row['contributorNames']);
    const changeDetails = asString(row['change_details'] ?? row['changeDetails']);

    const titleText =
      asString(row['title_text'] ?? row['titleText'] ?? row['title']) || `${actorName} — ${taskName}`;
    const bodyTextRaw =
      typeof row['body_text'] === 'string'
        ? row['body_text']
        : typeof row['bodyText'] === 'string'
          ? row['bodyText']
          : typeof row['body'] === 'string'
            ? row['body']
            : null;
    const bodyText =
      bodyTextRaw !== null && bodyTextRaw.trim().length > 0
        ? bodyTextRaw
        : [
            contributorNames ? `Contributor(s): ${contributorNames}` : null,
            changeDetails ? `Change: ${changeDetails}` : null,
          ]
            .filter(Boolean)
            .join('\n');

    preparedNotifications.push({
      id,
      eventId: asString(row['event_id'] ?? row['eventId']) || id,
      recipientId,
      taskId,
      taskCode: asString(row['task_code'] ?? row['taskCode']) ?? taskCodeById.get(taskId) ?? null,
      taskName,
      eventType: asString(row['event_type'] ?? row['eventType']) || 'comment_insert',
      title: titleText,
      body: bodyText,
      actorId: mapProfileId(row['actor_id'] ?? row['actorId']),
      actorName,
      contributorNames,
      changeDetails,
      readAt: asDate(row['read_at'] ?? row['readAt']),
      createdAt: asDateRequired(row['created_at'] ?? row['createdAt']),
    });
  }

  // 9. Prepare notification_templates
  const rawTemplates = pickArray(payload, ['notification_templates', 'tt_notification_templates']);
  const preparedTemplates: Array<typeof notificationTemplates.$inferInsert> = [];
  let skippedTemplates = 0;

  for (const row of rawTemplates) {
    const eventType = asString(row['event_type'] ?? row['eventType']);
    const titleTemplate = asString(row['title_template'] ?? row['titleTemplate']);
    const bodyTemplate = asString(row['body_template'] ?? row['bodyTemplate']);
    if (!eventType || !titleTemplate || !bodyTemplate) {
      skippedTemplates += 1;
      continue;
    }
    preparedTemplates.push({
      eventType,
      titleTemplate,
      bodyTemplate,
      defaultTitle: asString(row['default_title'] ?? row['defaultTitle']),
      defaultBody: asString(row['default_body'] ?? row['defaultBody']),
      revision: asInt(row['revision'], 0),
      updatedBy: mapProfileId(row['updated_by'] ?? row['updatedBy']),
      updatedAt: asDateRequired(row['updated_at'] ?? row['updatedAt']),
    });
  }

  // 10. Prepare notification_template_audit
  const rawTemplateAudit = pickArray(payload, [
    'notification_template_audit',
    'tt_notification_template_audit',
  ]);
  const preparedTemplateAudit: Array<typeof notificationTemplateAudit.$inferInsert> = [];
  let skippedTemplateAudit = 0;

  for (const row of rawTemplateAudit) {
    const id = asString(row['id']);
    const eventType = asString(row['event_type'] ?? row['eventType']);
    const action = asString(row['action']) || 'updated';
    const titleTemplate = asString(row['title_template'] ?? row['titleTemplate']);
    const bodyTemplate = asString(row['body_template'] ?? row['bodyTemplate']);
    if (!id || !eventType || !titleTemplate || !bodyTemplate) {
      skippedTemplateAudit += 1;
      continue;
    }
    preparedTemplateAudit.push({
      id,
      eventType,
      actorId: mapProfileId(row['actor_id'] ?? row['actorId']),
      actorName: asString(row['actor_name'] ?? row['actorName']) || 'Admin',
      action,
      previousTitle: asString(row['previous_title'] ?? row['previousTitle']),
      previousBody: asString(row['previous_body'] ?? row['previousBody']),
      titleTemplate,
      bodyTemplate,
      createdAt: asDateRequired(row['created_at'] ?? row['createdAt']),
    });
  }

  const tablesWritten: string[] = [];

  if (!dryRun) {
    await db.transaction(async (tx) => {
      if (preparedTasks.length > 0) {
        tablesWritten.push('tasks');
        for (const t of preparedTasks) {
          await tx
            .insert(tasks)
            .values(t)
            .onConflictDoUpdate({
              target: tasks.id,
              set: {
                code: t.code,
                name: t.name,
                details: t.details,
                status: t.status,
                assignedTo: t.assignedTo,
                assignees: t.assignees,
                createdBy: t.createdBy,
                lastChangedBy: t.lastChangedBy,
                managementAssigned: t.managementAssigned,
                hashtags: t.hashtags,
                deadline: t.deadline,
                createdAt: t.createdAt,
                updatedAt: t.updatedAt,
                completedAt: t.completedAt,
                closedAt: t.closedAt,
                lastUpdateAt: t.lastUpdateAt,
              },
            });
        }
      }

      if (preparedDailyGrids.length > 0) {
        tablesWritten.push('daily_grids');
        for (const g of preparedDailyGrids) {
          await tx
            .insert(dailyGrids)
            .values(g)
            .onConflictDoUpdate({
              target: dailyGrids.id,
              set: {
                userId: g.userId,
                gridDate: g.gridDate,
                data: g.data,
                updatedAt: g.updatedAt,
              },
            });
        }
      }

      if (preparedUpdates.length > 0) {
        tablesWritten.push('task_updates');
        for (const u of preparedUpdates) {
          await tx
            .insert(taskUpdates)
            .values(u)
            .onConflictDoUpdate({
              target: taskUpdates.id,
              set: {
                taskId: u.taskId,
                note: u.note,
                entryDate: u.entryDate,
                kind: u.kind,
                gridData: u.gridData,
                attachmentId: u.attachmentId,
                attachmentName: u.attachmentName,
                attachmentStoragePath: u.attachmentStoragePath,
                createdBy: u.createdBy,
                lastChangedBy: u.lastChangedBy,
                createdAt: u.createdAt,
                updatedAt: u.updatedAt,
              },
            });
        }
      }

      if (preparedAttachments.length > 0) {
        tablesWritten.push('attachments');
        for (const item of preparedAttachments) {
          const a = item.row;
          await tx
            .insert(attachments)
            .values(a)
            .onConflictDoUpdate({
              target: attachments.id,
              set: {
                taskId: a.taskId,
                updateId: a.updateId,
                uploadedBy: a.uploadedBy,
                storagePath: a.storagePath,
                name: a.name,
                mimeType: a.mimeType,
                sizeBytes: a.sizeBytes,
                data: a.data,
                createdAt: a.createdAt,
              },
            });
        }

        // Backfill task_updates.attachment_id (and attachment_name) for matched updates across batches
        if (backfillUpdateLinks.length > 0) {
          if (!tablesWritten.includes('task_updates')) tablesWritten.push('task_updates');
          const seenUpdIds = new Set<string>();
          for (const link of backfillUpdateLinks) {
            if (seenUpdIds.has(link.updateId)) continue;
            seenUpdIds.add(link.updateId);
            await tx
              .update(taskUpdates)
              .set({
                attachmentId: link.attachmentId,
                attachmentName: link.attachmentName,
              })
              .where(eq(taskUpdates.id, link.updateId));
          }
        }
      }

      if (preparedActivity.length > 0) {
        tablesWritten.push('activity_events');
        for (const ev of preparedActivity) {
          await tx
            .insert(activityEvents)
            .values(ev)
            .onConflictDoUpdate({
              target: activityEvents.id,
              set: {
                sourceKey: ev.sourceKey,
                taskId: ev.taskId,
                taskCode: ev.taskCode,
                taskName: ev.taskName,
                assignedNames: ev.assignedNames,
                eventType: ev.eventType,
                actorId: ev.actorId,
                actorName: ev.actorName,
                updateText: ev.updateText,
                taskState: ev.taskState,
                sourceKind: ev.sourceKind,
                createdAt: ev.createdAt,
                capturedAt: ev.capturedAt,
              },
            });
        }
      }

      if (preparedNotifications.length > 0) {
        tablesWritten.push('notifications');
        for (const n of preparedNotifications) {
          await tx
            .insert(notifications)
            .values(n)
            .onConflictDoUpdate({
              target: notifications.id,
              set: {
                eventId: n.eventId,
                recipientId: n.recipientId,
                taskId: n.taskId,
                taskCode: n.taskCode,
                taskName: n.taskName,
                eventType: n.eventType,
                title: n.title,
                body: n.body,
                actorId: n.actorId,
                actorName: n.actorName,
                contributorNames: n.contributorNames,
                changeDetails: n.changeDetails,
                readAt: n.readAt,
                createdAt: n.createdAt,
              },
            });
        }
      }

      if (preparedTemplates.length > 0) {
        tablesWritten.push('notification_templates');
        for (const tpl of preparedTemplates) {
          await tx
            .insert(notificationTemplates)
            .values(tpl)
            .onConflictDoUpdate({
              target: notificationTemplates.eventType,
              set: {
                titleTemplate: tpl.titleTemplate,
                bodyTemplate: tpl.bodyTemplate,
                defaultTitle: tpl.defaultTitle,
                defaultBody: tpl.defaultBody,
                revision: tpl.revision,
                updatedBy: tpl.updatedBy,
                updatedAt: tpl.updatedAt,
              },
            });
        }
      }

      if (preparedTemplateAudit.length > 0) {
        tablesWritten.push('notification_template_audit');
        for (const aud of preparedTemplateAudit) {
          await tx
            .insert(notificationTemplateAudit)
            .values(aud)
            .onConflictDoUpdate({
              target: notificationTemplateAudit.id,
              set: {
                eventType: aud.eventType,
                actorId: aud.actorId,
                actorName: aud.actorName,
                action: aud.action,
                previousTitle: aud.previousTitle,
                previousBody: aud.previousBody,
                titleTemplate: aud.titleTemplate,
                bodyTemplate: aud.bodyTemplate,
                createdAt: aud.createdAt,
              },
            });
        }
      }
    });
  }

  return {
    dry_run: dryRun,
    version,
    tables_written: dryRun ? [] : tablesWritten,
    counts: {
      profiles_mapped: mappedProfiles.length,
      profiles_unmapped: unmappedProfiles.length,
      tasks: preparedTasks.length,
      task_updates: preparedUpdates.length,
      daily_grids: preparedDailyGrids.length,
      attachments: preparedAttachments.length,
      attachments_linked_to_updates: linkedUpdatesCount,
      attachment_bytes: totalAttachmentBytes,
      activity_events: preparedActivity.length,
      notifications: preparedNotifications.length,
      notification_templates: preparedTemplates.length,
      notification_template_audit: preparedTemplateAudit.length,
    },
    skipped: {
      tasks: skippedTasks,
      task_updates: skippedUpdates,
      daily_grids: skippedDailyGrids,
      attachments: skippedAttachments,
      activity_events: skippedActivity,
      notifications: skippedNotifications,
      notification_templates: skippedTemplates,
      notification_template_audit: skippedTemplateAudit,
    },
    profile_mapping: {
      mapped: mappedProfiles,
      unmapped: unmappedProfiles,
    },
    ignored_sections: ignoredSections,
    warnings,
  };
}

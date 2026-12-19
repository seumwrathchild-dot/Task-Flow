import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

export const profiles = pgTable('profiles', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  loginId: text('login_id').notNull().unique(),
  email: text('email'),
  firebaseUid: text('firebase_uid').unique(),
  role: text('role').notNull().default('member'),
  passwordHash: text('password_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('sessions_user_id_idx').on(table.userId), index('sessions_expires_at_idx').on(table.expiresAt)],
);

export const dailyGrids = pgTable(
  'daily_grids',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    gridDate: text('grid_date').notNull(),
    data: jsonb('data').$type<unknown>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('daily_grids_user_date_idx').on(table.userId, table.gridDate)],
);

export const tasks = pgTable(
  'tasks',
  {
    id: text('id').primaryKey(),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    details: text('details'),
    status: text('status').notNull().default('open'),
    assignedTo: text('assigned_to')
      .notNull()
      .references(() => profiles.id),
    assignees: jsonb('assignees').$type<string[]>().notNull(),
    createdBy: text('created_by').references(() => profiles.id, { onDelete: 'set null' }),
    lastChangedBy: text('last_changed_by').references(() => profiles.id, { onDelete: 'set null' }),
    managementAssigned: boolean('management_assigned').notNull().default(false),
    hashtags: jsonb('hashtags').$type<string[]>().notNull().default([]),
    deadline: text('deadline'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    lastUpdateAt: timestamp('last_update_at', { withTimezone: true }),
  },
  (table) => [
    index('tasks_assigned_to_idx').on(table.assignedTo),
    index('tasks_status_idx').on(table.status),
    index('tasks_created_at_idx').on(table.createdAt),
  ],
);

export const taskUpdates = pgTable(
  'task_updates',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    note: text('note').notNull(),
    entryDate: text('entry_date').notNull(),
    kind: text('kind').notNull().default('line'),
    gridData: jsonb('grid_data').$type<unknown[] | null>(),
    attachmentId: text('attachment_id'),
    attachmentName: text('attachment_name'),
    attachmentStoragePath: text('attachment_storage_path'),
    createdBy: text('created_by').references(() => profiles.id, { onDelete: 'set null' }),
    lastChangedBy: text('last_changed_by').references(() => profiles.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('task_updates_task_id_idx').on(table.taskId),
    index('task_updates_created_at_idx').on(table.createdAt),
    index('task_updates_attachment_path_idx').on(table.attachmentStoragePath),
  ],
);

export const attachments = pgTable(
  'attachments',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    updateId: text('update_id').references(() => taskUpdates.id, { onDelete: 'set null' }),
    uploadedBy: text('uploaded_by').references(() => profiles.id, { onDelete: 'set null' }),
    storagePath: text('storage_path'),
    name: text('name').notNull(),
    mimeType: text('mime_type').notNull().default('application/octet-stream'),
    sizeBytes: integer('size_bytes').notNull(),
    data: bytea('data').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('attachments_task_id_idx').on(table.taskId),
    index('attachments_update_id_idx').on(table.updateId),
    index('attachments_storage_path_idx').on(table.storagePath),
  ],
);

export const activityEvents = pgTable(
  'activity_events',
  {
    id: text('id').primaryKey(),
    sourceKey: text('source_key'),
    taskId: text('task_id').notNull(),
    taskCode: text('task_code'),
    taskName: text('task_name').notNull(),
    assignedNames: text('assigned_names').notNull(),
    eventType: text('event_type').notNull(),
    actorId: text('actor_id'),
    actorName: text('actor_name').notNull(),
    updateText: text('update_text').notNull(),
    taskState: jsonb('task_state').$type<Record<string, unknown> | null>(),
    sourceKind: text('source_kind').notNull().default('live'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    capturedAt: timestamp('captured_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('activity_events_task_id_idx').on(table.taskId),
    index('activity_events_created_at_idx').on(table.createdAt),
    index('activity_events_source_key_idx').on(table.sourceKey),
  ],
);

export const notifications = pgTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id').notNull(),
    recipientId: text('recipient_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    taskId: text('task_id').notNull(),
    taskCode: text('task_code'),
    taskName: text('task_name').notNull(),
    eventType: text('event_type').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    actorId: text('actor_id'),
    actorName: text('actor_name').notNull(),
    contributorNames: text('contributor_names'),
    changeDetails: text('change_details'),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('notifications_recipient_created_idx').on(table.recipientId, table.createdAt),
    index('notifications_event_id_idx').on(table.eventId),
  ],
);

export const notificationTemplates = pgTable('notification_templates', {
  eventType: text('event_type').primaryKey(),
  titleTemplate: text('title_template').notNull(),
  bodyTemplate: text('body_template').notNull(),
  defaultTitle: text('default_title'),
  defaultBody: text('default_body'),
  revision: integer('revision').notNull().default(0),
  updatedBy: text('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const notificationTemplateAudit = pgTable(
  'notification_template_audit',
  {
    id: text('id').primaryKey(),
    eventType: text('event_type').notNull(),
    actorId: text('actor_id'),
    actorName: text('actor_name').notNull(),
    action: text('action').notNull(),
    previousTitle: text('previous_title'),
    previousBody: text('previous_body'),
    titleTemplate: text('title_template').notNull(),
    bodyTemplate: text('body_template').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('notification_template_audit_created_idx').on(table.createdAt)],
);

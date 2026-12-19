// Phase 0 Security Test Specification for TaskFlow CSM Firestore Rules
// Verifies all "Dirty Dozen" adversarial payloads are rejected with PERMISSION_DENIED.

export interface DirtyDozenCase {
  id: number;
  name: string;
  actor: { uid: string; email: string; email_verified: boolean; isAdmin?: boolean };
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Self-admin escalation on profile create',
    actor: { uid: 'member_1', email: 'member1@example.com', email_verified: true },
    operation: 'create',
    path: 'profiles/member_1',
    payload: {
      id: 'member_1',
      name: 'Attacker',
      email: 'member1@example.com',
      login_id: 'attacker',
      role: 'admin',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Self-admin escalation on profile update',
    actor: { uid: 'member_1', email: 'member1@example.com', email_verified: true },
    operation: 'update',
    path: 'profiles/member_1',
    payload: { role: 'admin' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Unverified email spoofing bootstrapped admin',
    actor: { uid: 'spoof_uid', email: 'seumwrathchild@gmail.com', email_verified: false },
    operation: 'create',
    path: 'admins/spoof_uid',
    payload: { uid: 'spoof_uid', email: 'seumwrathchild@gmail.com', granted_by: 'spoof_uid' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'PII blanket read of another user profile',
    actor: { uid: 'member_1', email: 'member1@example.com', email_verified: true },
    operation: 'get',
    path: 'profiles/member_2',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Shadow / ghost field injection on task update',
    actor: { uid: 'member_1', email: 'member1@example.com', email_verified: true },
    operation: 'update',
    path: 'tasks/task_1',
    payload: { status: 'in_progress', isVerified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Member shortcutting task status to closed or management_complete',
    actor: { uid: 'member_1', email: 'member1@example.com', email_verified: true },
    operation: 'update',
    path: 'tasks/task_1',
    payload: { status: 'closed' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Member tampering with terminal completed task',
    actor: { uid: 'member_1', email: 'member1@example.com', email_verified: true },
    operation: 'update',
    path: 'tasks/task_completed',
    payload: { status: 'open' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Cross-member unauthorized task read',
    actor: { uid: 'member_1', email: 'member1@example.com', email_verified: true },
    operation: 'get',
    path: 'tasks/task_member_2_only',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Unauthorized update creation under another member task or closed task',
    actor: { uid: 'member_1', email: 'member1@example.com', email_verified: true },
    operation: 'create',
    path: 'tasks/task_closed/updates/upd_1',
    payload: {
      id: 'upd_1',
      task_id: 'task_closed',
      note: 'Injected note',
      entry_date: '2026-12-13',
      kind: 'line',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'ID poisoning and oversized string value poisoning',
    actor: { uid: 'member_1', email: 'member1@example.com', email_verified: true },
    operation: 'create',
    path: 'tasks/invalid..id$$$',
    payload: { id: 'invalid..id$$$', name: 'x'.repeat(5000) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Backdated timestamp forgery and immutable field tampering',
    actor: { uid: 'member_1', email: 'member1@example.com', email_verified: true },
    operation: 'update',
    path: 'tasks/task_1',
    payload: { created_by: 'admin_1', name: 'Hijacked' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Notification recipient hijacking',
    actor: { uid: 'member_1', email: 'member1@example.com', email_verified: true },
    operation: 'update',
    path: 'notifications/notif_for_member_2',
    payload: { read_at: '2026-12-13T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
];

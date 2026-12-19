# TaskFlow CSM — Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. **Verified Identity Required**: Every authenticated read/write requires `request.auth != null && request.auth.token.email_verified == true`. Unverified emails (including spoofed admin emails) are strictly denied.
2. **No Self-Assigned Admin**: Users can never create or update their own `profiles/{uid}`, `directory/{uid}`, or `admins/{uid}` to gain `role: 'admin'`. Only the bootstrapped admin (`seumwrathchild@gmail.com` with `email_verified == true`) or an existing admin in `/admins/{uid}` may grant or change roles.
3. **PII Isolation**: Emails and `login_id` values live exclusively in `/profiles/{uid}` and `/member_invites/{inviteId}` and are readable only by the profile owner (`uid == request.auth.uid`) or an admin. Non-PII assignee names live in `/directory/{uid}`.
4. **Task Scoping & Terminal State Locking**: Members can only read/list tasks where they are `assigned_to` or in `assignees`. Once a task reaches `completed`, `closed`, or `management_complete`, non-admin members cannot modify it, reopen it, or add/edit/delete updates under it. Only admins can close, management-complete, reassign, or delete tasks.
5. **Master Gate on Subcollections**: Every read/write on `/tasks/{taskId}/updates/{updateId}` fetches the parent `/tasks/{taskId}` document via `get()` to verify live membership and non-terminal status.
6. **Strict Schema & Immutability**: Every write validates exact key allowlists (`hasAll` + `hasOnly` on create, `affectedKeys().hasOnly(...)` on update), string/array size caps, ID regex `^[a-zA-Z0-9_\-]+$`, immutable `created_at`/`created_by`/`id`/`code`, and server-enforced `request.time` timestamps.

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. **Self-Admin Escalation on Profile Create**: Non-admin creates `/profiles/{uid}` with `{ role: "admin" }`.
2. **Self-Admin Escalation on Profile Update**: Non-admin updates `/profiles/{uid}` changing `role` from `"member"` to `"admin"`.
3. **Email Spoofing Attack**: Unverified user (`email_verified: false`, `email: "seumwrathchild@gmail.com"`) attempts to read `/tasks/{taskId}` or write `/admins/{uid}`.
4. **PII Blanket Read**: Non-admin member attempts `get` or `list` on another user's `/profiles/{otherUid}`.
5. **Shadow / Ghost Field Injection**: Member updates `/tasks/{taskId}` including an extra ghost key `{ status: "in_progress", isVerified: true }`.
6. **Task Status Shortcutting**: Member tries to directly set `/tasks/{taskId}` `status` to `"closed"` or `"management_complete"`.
7. **Terminal State Tampering**: Member tries to edit a task whose status is already `"completed"` or `"management_complete"`.
8. **Cross-Member Task Read / Update**: Non-assigned member tries to read or update a task assigned only to another user.
9. **Orphaned / Unauthorized Subcollection Update**: Non-assigned member attempts to create `/tasks/{taskId}/updates/{updateId}` under another user's task, or under a `closed` task.
10. **ID Poisoning & Value Poisoning**: Attacker attempts to create `/tasks/invalid..id$$$` or passes a 50KB `name` or 100-item `assignees` list.
11. **Timestamp Forgery / Immortal Field Tampering**: Attacker supplies a backdated `created_at` on create or attempts to alter `created_by` / `created_at` on update.
12. **Notification Recipient Hijacking**: User A tries to list or mark as read User B's `/notifications/{notificationId}` or inject a notification with `read_at` pre-populated.

# TaskFlow CSM

Sites application backed by the existing Supabase task database. The login page is accessible without a ChatGPT account. Users sign in with their existing tracker Login ID and password. The server verifies the existing bcrypt hashes and issues a random, 12-hour session in a Secure, HttpOnly, host-only cookie. Only the session's SHA-256 hash is stored in the database. Logout revokes the session; password resets revoke all sessions for that member.

A server-only gateway secret authenticates Sites requests to the `taskflow-password-api` Supabase Edge Function. Every operation validates the session, loads the current member and role, and enforces task membership or management privileges. Login attempts are limited per account and IP in 15-minute windows. Team management can add accounts and reset passwords. No database credential or raw session token is included in browser JSON, JavaScript, or local storage. Anonymous and Supabase authenticated roles have no direct access to tracker or session tables.

Closed tasks appear in Management without removing their original assignees. Only management can give final approval or reopen a management-completed task. Removal of tasks is restricted to management. Members may edit their own updates.

Attachments use the private Supabase bucket and short-lived download links. Alerts are optional and request browser permission only after the user selects Enable alerts. iPhone/iPad users must add the Site to their Home Screen before enabling web push. No authenticated content is cached by the service worker.

`node --test tests/*.test.mjs` checks the shared authorization policy. The source and deployment are managed through the Sites source workflow.

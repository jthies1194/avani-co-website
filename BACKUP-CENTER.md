# Backup Center — opt-in preview (server v257, existing page index-v453)

This branch is for review and testing only. Nothing should be merged/deployed until Jimmy approves it. Do not change GoDaddy's deployed branch. The feature defaults OFF; it requires BACKUP_CENTER_ENABLED=1 on an approved host to add the UI and allow the endpoint. No new npm packages or desktop software.

## Functionality
- Existing CRM Storage section gains a Backup Center for brokers. Direct API calls require a current stored unexpired broker session, a currently active broker account in the agents table, and fresh password verification.
- Broker chooses a separate strong recovery passphrase (at least 20 characters). It is used for PBKDF2-SHA256 (600,000 iterations) and AES-256-GCM; random salt and IV per file. Format BCBK1 authenticates its header and complete plaintext JSON. Plaintext does not go to disk. Temporary encrypted file is removed after normal or failed downloads; an unexpected abrupt host shutdown could leave encrypted temporary artifacts.
- Export covers the five known application tables, omits temporary login/reset/admin-bypass records, resets agent password-reset fields, and copies files from the existing private uploads bucket with names and metadata. It aborts if unknown buckets, missing/changed counts or storage errors are detected. Password hashes are preserved inside the encrypted export so accounts can potentially be restored; the export is sensitive and the passphrase must be kept separate.
- File size bounds: maximum 100 MiB plaintext JSON, max 14 MiB per Storage file. Failed or incomplete exports must not be treated as backups. Supabase row pagination uses exact counts; the export is not a transactionally consistent database snapshot and should be performed in quiet periods.
- /backup-verify.html verifies a downloaded file and passphrase locally in the browser. Its CSP blocks network access. It checks authenticated encryption, data structure and embedded file sizes. The original file is not altered and no data is uploaded. A verification result is NOT a tested restoration.
- No automatic schedule or cloud storage, no persistent backup history, no database writes, no restore API and no schema changes. The broker saves the encrypted download on their PC. Copy it offline if appropriate; a single local disk is not disaster protection.

## Important limitations before any production use
This is an application-level logical data export, not a full database dump. It excludes database DDL, RLS policies, roles, hosting environment variables, DNS, external service secrets, Supabase-managed schemas and any unknown extension data. Preserve the existing HR_ENCRYPTION_KEY through a separate secure process. Never disclose it in chat or store it alongside the backup. Other application risks identified in earlier audit are not changed. Host resource quotas and the GoDaddy proxy timeout need verification; the branch is not a running staging server. Do not attempt a live restore.

## Test procedure
Using a compatible Node version and repository package lock:
- npm ci
- node --check server.js
- node --test tests/backup-center.test.js
- Claude's offline test harness: five fast suites (ctype, stats, rentals, remember, places) using simulated data. Browser suites require a working Chromium executable.
- Test the feature against synthetic DB data, including broker access, unauthenticated/agent/admin rejection, disabled feature, wrong password, distinct passphrase, pagination, file integrity, tamper/wrong key failure and cleanup.
- Review the UI and run a real full isolated restoration before treating this as the only backup.

No database or server settings are changed by the tests. Never run the simulated tests with production credentials.

## Recovery testing

A private synthetic recovery rehearsal passed. The database layout and test materials are deliberately kept out of the public repository. This is not a full platform disaster recovery test.

## Deployment checklist (not yet deployed)

- Confirm the current main commit and running versions; keep the previous commit available for rollback. Confirm the GoDaddy Node runtime, free temporary disk, memory and request timeout support the measured export. A GitHub push alone does not deploy.
- When authorized, merge the reviewed branch, Pull from GitHub in GoDaddy, Publish, then Restart. Initially leave BACKUP_CENTER_ENABLED unset; check /version, public search/listing pages, sign-in and CRM with the feature disabled.
- Enable BACKUP_CENTER_ENABLED=1 only through the existing host environment settings and restart. Confirm /version, broker-only access, that a real backup downloads directly to the owner's PC, and that the verification page accepts it with the recovery passphrase. Do not upload the backup or passphrase to a chat or GitHub.
- Disable by removing BACKUP_CENTER_ENABLED or setting it to 0 and restarting. For a code rollback use the known-good main commit, Pull, Publish, Restart and verify /version. No database migrations are required.
- Backups remain manual; Windows sign-in scheduling requires local computer setup and a secure noninteractive credential solution that is not implemented. Do not embed the broker password or recovery phrase into scheduled tasks. Store recovery information separately and consider an offline copy; one PC alone is vulnerable to loss. Supabase recommends separate database dumps for free-tier recovery (https://supabase.com/docs/guides/platform/backups).

## Regression result — 2026-12-18

All 13 inherited synthetic-data regression suites passed (485 checks, zero failures) with the opt-in feature enabled against the repository's dependency lock. Four dedicated backup suites passed, the actual shell mounted the broker-only UI, and Chromium downloaded and verified an encrypted synthetic backup, rejecting an incorrect passphrase. Tests were run locally, without production credentials. Host-specific timing and a first owner-controlled real export remain unverified.

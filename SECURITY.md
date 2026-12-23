# Security checklist (honest status)

## In place and tested
- Passwords: bcrypt cost 12, strength rules, forced change for temporary passwords **and for the first admin**, no plaintext stored.
- Sessions: HttpOnly cookie, expiry, server-side revocation (`token_version` on password change, suspend, reassignment).
- Login protection: rate limit per IP, lockout (5 failures, 15 minutes), uniform error messages, dummy hashing for unknown users.
- CSRF: required `X-NPCMS-Client` header + CORS allow-list.
- Authorisation: every protected route checks authentication, permission and geographic scope on the server.
- **State isolation in one database:** PostgreSQL Row-Level Security (forced, fail-closed) plus scope derived only from the user's assignment; national users see aggregates only; tests prove a state scope cannot read, change or insert another state's rows.
- Staff registration: only the role directly below you, inside your area; one responsible person per area (database constraint); password (and MFA code) re-confirmation; registration numbers; audit log.
- MFA (TOTP); enforce with `REQUIRE_MFA_FOR_PRIVILEGED=true`. MFA secrets are encrypted with a key derived from `JWT_SECRET`.
- Data minimisation: no NIN, biometrics or census photographs. Staff photos are small images stored in the database.
- Small-cell suppression in statistical reports; CSV formula-injection guard; parameterised SQL only; Zod validation.
- Database TLS verified by default.

## Known gaps (fix before real data)
- The built-in admin hash is in the code and its password was shared in chat: change it at first sign-in (forced) and consider overriding with `GM_EMAIL`/`GM_PASSWORD`.
- With no `FRONTEND_ORIGINS` CORS accepts any origin; with no `JWT_SECRET` sessions reset on restart and MFA is off.
- RLS is bypassed by superuser or BYPASSRLS roles: check Database status.
- One database means one blast radius: a database credential leak exposes all states. Rotate credentials, restrict network access if your provider allows.
- In-memory rate limiting (resets on restart, not shared across instances). No email password reset (administrator issues a temporary password). No automated backups, no worker for scheduled reports, no tamper-proof audit store, no penetration test or NDPA assessment.
- Provisional questionnaire options and age rules; Hausa needs native review.

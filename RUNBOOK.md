# Operations runbook
- **Weekly:** Settings > Database status (up to date, separation effective); audit log review (`audit_log`: LOGIN_FAILED, STAFF_PASSWORD_RESET, STAFF_SUSPENDED).
- **Add a state:** nothing to provision. Import its wards and areas (Geography), then register its State Admin.
- **Forgot password:** supervisor > Staff > person > Reset password.
- **Staff leaves:** Staff > Suspend account (sessions end at once; history is kept).
- **Lost MFA device:** after verifying identity, run in your database console: `UPDATE app_user SET mfa_enabled=false, mfa_secret_enc=NULL WHERE staff_id='...'`, then reset their password.
- **Lost Super Admin access:** set `GM_EMAIL` and `GM_PASSWORD` on Render with an email that has no account yet; sign in and change the password. Or update `password_hash` (use `npm run hash-password`).
- **Schema change:** add a new numbered file in `sql/`; deploy; it runs at start-up.
- **Backups:** see DATABASE.md; test a restore monthly.
- **Incident:** disable accounts, rotate `JWT_SECRET` and the database credential, preserve logs, assess personal-data impact, notify as NDPA requires.
| Symptom | Likely cause |
|---|---|
| Signed out immediately after login | Cookie blocked across sites: custom domain + `lax`, or check `COOKIE_SAMESITE=none` and no `COOKIE_DOMAIN` |
| "Cannot reach the server" | Wrong `API_URL` in config.js, or free Render instance asleep |
| CORS error | Frontend address missing from `FRONTEND_ORIGINS` |
| Logs: "DATABASE ERROR" | Wrong DATABASE_URL (must be postgres://), certificate error (`DATABASE_SSL_STRICT=0`), network |
| Database status: separation NOT effective | Connected with a superuser/BYPASSRLS role: use a normal role |

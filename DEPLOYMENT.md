# Deployment: backend on Render, frontend on WhoGoHost, database on PostgreSQL

## 1. Database
Create one PostgreSQL database (you already have a Prisma Postgres one). Copy the **direct** `postgres://...` connection string. If it was ever pasted in a chat or email, **rotate the credential** first.

## 2. Render (backend)
Build `npm ci --include=dev && npm run build`; Start `npm start`; Health check `/api/v1/health`. Environment (see `.env.example`):
| Key | Value |
|---|---|
| `DATABASE_URL` | direct postgres:// string |
| `JWT_SECRET` | 96 random hex characters (`node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`) |
| `FRONTEND_ORIGINS` | `https://npc.umazun.com.ng` |
| `COOKIE_SAMESITE` | `none` (or `lax` with a custom domain such as api.umazun.com.ng) |
| `NODE_ENV` / `NODE_VERSION` | `production` / `22` |
Remove `COOKIE_DOMAIN` unless you use `lax` across subdomains. Remove the old MySQL variables (`MASTER_DATABASE_URL`, `TENANT_SECRET_KEY`).
Open the Render **Logs**: you should see `Database ready. Migrations applied: 001, 002, 003`.

## 3. WhoGoHost (frontend)
Upload `public_html/` (with `.htaccess`), edit `config.js` so `API_URL` is your Render address, enable SSL.

## 4. First sign-in
Sign in with the built-in account, change the password at once, enable MFA (Security page), then open **Settings > Database status**.

## Go-live gates
- [ ] Built-in admin password changed; MFA on; `REQUIRE_MFA_FOR_PRIVILEGED=true`.
- [ ] Database credential rotated if it was ever shared; `FRONTEND_ORIGINS` and `JWT_SECRET` set.
- [ ] Database status shows state separation **effective** and structure **up to date**.
- [ ] Backup and restore tested.
- [ ] NDPA 2023 review (lawful basis, DPIA, retention, breach process); questionnaire replaced by the approved one; Hausa reviewed; official assets and authorisation before removing the prototype notice; penetration test.
- [ ] Render plan that does not sleep during fieldwork.

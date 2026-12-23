# NPCMS Backend (Render Web Service) - PostgreSQL, one database

Independent prototype. Not an official government system. Express + TypeScript + PostgreSQL (`pg`).

- Staff registration uses the Lawyers-Association format: full name, role, optional phone/email/photo, position; the system issues a registration number (`NPC/ENM/2026/000012`) and a temporary password that must be changed at first sign-in. Login with registration number, email or phone.
- National, state and LGA data live in ONE database; states are separated by PostgreSQL Row-Level Security (`docs/DATABASE.md`).
- Tables are created automatically at start-up (`AUTO_MIGRATE`).

```
npm install && npm run dev      # needs DATABASE_URL (and DATABASE_SSL=disable for a local Postgres)
npm test                        # see docs/TESTING.md
npm run build && npm start
```
See `docs/`: DEPLOYMENT, DATABASE, SECURITY, TESTING, RUNBOOK.

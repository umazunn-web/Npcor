# Database (PostgreSQL, ONE database for national, state and LGA data)

## Why one database
Hosting is simpler and cheaper: one `DATABASE_URL`, no remote MySQL, no per-state provisioning. A new state is just data: import its geography and register its State Admin.

## How states stay separate inside one database
1. **Every census record carries `state_id`** (households, housing, persons, submissions, verification records).
2. **PostgreSQL Row-Level Security** (`FORCE`d) is switched on for those tables. The API opens a state's data only through `scopedDb(stateId)`, which sets the state inside the transaction. Without a scope, a query sees **zero rows** (fail-closed). A bug in application code cannot read another state's rows, because the database itself refuses.
3. **The state comes from the signed-in user's server-side assignment**, never from the request. National administrators cannot open state records at all; they get **aggregate counts only**, through a read-only scope (`app.aggregate`) that the database refuses to write through.
4. Geography, users, assignments, counters and the audit log are shared tables with application-level scope checks.
5. The database also enforces: one active assignment per user; one LGA Officer per LGA, one Ward Supervisor per ward, one Enumerator per area; unique email (case-insensitive), phone and registration number.

**Important:** RLS does not apply to a PostgreSQL superuser or a role with `BYPASSRLS`. Use a normal role. Open *Settings > Database status* as Super Admin: it shows whether separation is effective for the role you connected with.

## Tables (see `sql/`)
`state`, `lga`, `ward`, `enumeration_area`, `app_user`, `user_assignment`, `counter`, `audit_log`, `household`, `housing_characteristic`, `person`, `registration_submission`, `verification_record`, `schema_migrations`.

## Migrations
Numbered files in `sql/` (001 schema + RLS, 002 states, 003 Gombe LGAs). They run **automatically when the server starts** (`AUTO_MIGRATE=true`, inside a database lock, each file in its own transaction), because there is no shell on the free hosting plan. Set `AUTO_MIGRATE=false` and run `npm run migrate` yourself if you want manual control. A change is always a **new** numbered file.

## Registration numbers
`ORG_CODE/ROLE/YEAR/000001` (e.g. `NPC/ENM/2026/000012`): NAT National, STA State, LGO LGA Officer, WSV Ward Supervisor, ENM Enumerator. Counters are atomic per role and year. Household codes are `<STATE CODE>-000001` per state.

## Backups
Use your provider's automated backups and test a restore into a scratch database before fieldwork. You can also dump from your computer: `pg_dump "$DATABASE_URL" -Fc -f npcms-$(date +%F).dump`. Restore with `pg_restore -d <new database> <file>`. Keep one encrypted copy outside the provider.

## Not verified (be honest)
Everything was tested on PostgreSQL 16, not on your provider's exact service. The first deploy is the first real run against Prisma Postgres: check *Database status* straight away.

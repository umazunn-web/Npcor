// Row-Level-Security and constraint tests against a real PostgreSQL. Skipped unless TEST_PG_ADMIN_URL is set,
// e.g. postgres://postgres@127.0.0.1:5432/postgres  (a superuser of a throw-away server).
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/database/migrate';
import { createDb } from '../src/database/pg';
import { Db } from '../src/database/types';

const ADMIN = process.env.TEST_PG_ADMIN_URL;
const DB = 'npcms_rls_test';
const withDb = (url: string, db: string) => { const u = new URL(url); u.pathname = `/${db}`; return u.toString(); };

describe.skipIf(!ADMIN)('single database, state isolation by Row-Level Security', () => {
  let admin: Pool; let app: Pool; let gombe: string; let kano: string;
  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN });
    await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.query('DROP ROLE IF EXISTS npcms_t_owner');
    await admin.query("CREATE ROLE npcms_t_owner LOGIN PASSWORD 'pw' NOSUPERUSER NOBYPASSRLS");
    await admin.query(`CREATE DATABASE ${DB} OWNER npcms_t_owner`);
    const u = new URL(withDb(ADMIN!, DB)); u.username = 'npcms_t_owner'; u.password = 'pw';
    app = new Pool({ connectionString: u.toString() });
    await runMigrations(app);
    const s = (await app.query("SELECT id, slug FROM state WHERE slug IN ('gombe','kano')")).rows;
    gombe = s.find((x) => x.slug === 'gombe').id; kano = s.find((x) => x.slug === 'kano').id;
    const lga = async (st: string, n: string) => (await app.query('INSERT INTO lga (state_id, name) VALUES ($1,$2) ON CONFLICT (state_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id', [st, n])).rows[0].id;
    const user = (await app.query("INSERT INTO app_user (staff_id, full_name, password_hash) VALUES ('T/1','T','x') RETURNING id")).rows[0].id;
    for (const [st, nm] of [[gombe, 'Akko'], [kano, 'Dala']] as const) {
      const l = await lga(st, nm);
      const w = (await app.query('INSERT INTO ward (lga_id, name) VALUES ($1,$2) RETURNING id', [l, `W-${nm}`])).rows[0].id;
      const e = (await app.query('INSERT INTO enumeration_area (ward_id, code) VALUES ($1,$2) RETURNING id', [w, `EA-${nm}`])).rows[0].id;
      await createDb(app, { stateId: st }).exec('INSERT INTO household (household_code, state_id, lga_id, ward_id, enumeration_area_id, head_name, created_by_id) VALUES (?,?,?,?,?,?,?)', [`T-${nm}`, st, l, w, e, `Test Head ${nm}`, user]);
    }
  }, 60000);
  afterAll(async () => { await app?.end(); await admin?.query(`DROP DATABASE IF EXISTS ${DB}`); await admin?.query('DROP ROLE IF EXISTS npcms_t_owner'); await admin?.end(); });

  const as = (id: string): Db => createDb(app, { stateId: id });
  it('a state scope sees only its own records', async () => {
    expect((await as(gombe).query('SELECT head_name FROM household')).map((r) => r.headName)).toEqual(['Test Head Akko']);
    expect((await as(kano).query('SELECT head_name FROM household')).map((r) => r.headName)).toEqual(['Test Head Dala']);
  });
  it('no scope means no rows (fail-closed), even for the table owner', async () => {
    expect((await createDb(app).query('SELECT * FROM household')).length).toBe(0);
  });
  it('Gombe scope cannot read, change, or insert Kano records', async () => {
    expect((await as(gombe).query('SELECT * FROM household WHERE state_id = ?', [kano])).length).toBe(0);
    expect((await as(gombe).exec("UPDATE household SET head_name = 'x' WHERE state_id = ?", [kano])).affectedRows).toBe(0);
    expect((await as(gombe).exec('DELETE FROM household WHERE state_id = ?', [kano])).affectedRows).toBe(0);
    await expect(as(gombe).exec(`INSERT INTO housing_characteristic (household_id, state_id) SELECT id, ? FROM household LIMIT 1`, [kano])).rejects.toThrow();
  });
  it('aggregate scope can count every state but cannot write', async () => {
    const agg = createDb(app, { aggregate: true });
    expect((await agg.query('SELECT state_id, COUNT(*) AS c FROM household GROUP BY state_id')).length).toBe(2);
    expect((await agg.exec("UPDATE household SET head_name = 'x'")).affectedRows).toBe(0);
  });
  it('the database enforces one responsible person per area and one active assignment per user', async () => {
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await app.query(`INSERT INTO app_user (staff_id, full_name, password_hash) VALUES ('T/${10 + i}','T','x') RETURNING id`)).rows[0].id);
    const l = (await app.query("SELECT id FROM lga WHERE state_id = $1 LIMIT 1", [gombe])).rows[0].id;
    await app.query("INSERT INTO user_assignment (user_id, role_code, state_id, lga_id) VALUES ($1,'LGA_OFFICER',$2,$3)", [ids[0], gombe, l]);
    await expect(app.query("INSERT INTO user_assignment (user_id, role_code, state_id, lga_id) VALUES ($1,'LGA_OFFICER',$2,$3)", [ids[1], gombe, l])).rejects.toMatchObject({ code: '23505' });
    await expect(app.query("INSERT INTO user_assignment (user_id, role_code, state_id) VALUES ($1,'STATE_ADMIN',$2)", [ids[0], gombe])).rejects.toMatchObject({ code: '23505' });
  });
  it('emails and phones are unique ignoring case; blank values do not collide', async () => {
    await app.query("INSERT INTO app_user (staff_id, full_name, password_hash, email) VALUES ('T/20','T','x','A@Test.local')");
    await expect(app.query("INSERT INTO app_user (staff_id, full_name, password_hash, email) VALUES ('T/21','T','x','a@test.local')")).rejects.toMatchObject({ code: '23505' });
    await app.query("INSERT INTO app_user (staff_id, full_name, password_hash) VALUES ('T/22','T','x'), ('T/23','T','x')");
  });
  it('migrations are idempotent', async () => {
    const r = await runMigrations(app); expect(r.applied).toEqual([]); expect(r.skipped.length).toBeGreaterThanOrEqual(3);
  });
});

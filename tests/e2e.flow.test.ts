// End-to-end workflow against a real PostgreSQL (fictional data only). Skipped unless TEST_PG_ADMIN_URL and NPCMS_INITIAL_PASSWORD are set.
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/database/migrate';
import { totpAt } from '../src/lib/totp';

const ADMIN = process.env.TEST_PG_ADMIN_URL;
const DB = 'npcms_e2e';
const H = { 'X-NPCMS-Client': 'web' };
const BOOT = { identifier: 'zunnurain224@gmail.com', password: process.env.NPCMS_INITIAL_PASSWORD ?? '' };
const NEWPW = 'Fresh-Password-2026';
const PHOTO = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBD';

/* eslint-disable @typescript-eslint/no-explicit-any */
describe.skipIf(!ADMIN || !process.env.NPCMS_INITIAL_PASSWORD)('NPCMS end-to-end on PostgreSQL (Modules 03-10)', () => {
  let app: any; let admin: Pool; let appPool: Pool; let closePool: () => Promise<void>;
  const A = () => request.agent(app);
  const api = (ag: any, m: 'get' | 'post' | 'patch', u: string, b?: unknown) => { const r = ag[m](`/api/v1${u}`).set(H); return b === undefined ? r : r.send(b); };
  const login = (ag: any, id: string, pw: string, mfaCode?: string) => api(ag, 'post', '/auth/login', { identifier: id, password: pw, mfaCode });
  const ids: Record<string, string> = {};
  let sup: any, sa: any, lo: any, ws: any, en: any, ksa: any, ken: any;
  const creds: Record<string, { id: string; pw: string }> = {};

  async function onboard(creator: any, creatorPw: string, key: string, body: Record<string, unknown>, ag: any, loginWith: 'email' | 'phone' | 'regno' = 'email') {
    const r = await api(creator, 'post', '/staff', { ...body, confirmPassword: creatorPw });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const d = r.body.data; const lid = loginWith === 'email' ? (body.email as string) : loginWith === 'phone' ? (body.phone as string) : d.registrationNumber;
    expect(d.registrationNumber).toMatch(/^NPC\/[A-Z]{3}\/\d{4}\/\d{6}$/);
    expect((await login(ag, lid, d.temporaryPassword)).status).toBe(200);
    expect((await api(ag, 'get', '/staff')).status).toBe(403);
    const c = await api(ag, 'post', '/auth/change-password', { currentPassword: d.temporaryPassword, newPassword: NEWPW });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    creds[key] = { id: lid, pw: NEWPW };
    return d;
  }

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN });
    await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.query('DROP ROLE IF EXISTS npcms_e2e_owner');
    await admin.query("CREATE ROLE npcms_e2e_owner LOGIN PASSWORD 'pw' NOSUPERUSER NOBYPASSRLS"); await admin.query(`CREATE DATABASE ${DB} OWNER npcms_e2e_owner`);
    const u = new URL(ADMIN!); u.pathname = `/${DB}`; u.username = 'npcms_e2e_owner'; u.password = 'pw';
    Object.assign(process.env, { NODE_ENV: 'test', JWT_SECRET: 'j'.repeat(48), BCRYPT_COST: '4', COOKIE_SAMESITE: 'lax', FRONTEND_ORIGINS: 'http://localhost:5173', DATABASE_URL: u.toString(), DATABASE_SSL: 'disable' });
    const db = await import('../src/database'); closePool = db.closePool;
    await runMigrations(db.getPool());
    app = (await import('../src/app')).createApp();
    [sup, sa, lo, ws, en, ksa, ken] = [A(), A(), A(), A(), A(), A(), A()];
  }, 60000);
  afterAll(async () => { await closePool?.(); await admin?.query(`DROP DATABASE IF EXISTS ${DB}`); await admin?.query('DROP ROLE IF EXISTS npcms_e2e_owner'); await admin?.end(); });

  it('first admin signs in, is forced to change the password, gets a registration number', async () => {
    expect((await login(A(), BOOT.identifier, 'wrong')).status).toBe(401);
    const r = await login(sup, BOOT.identifier, BOOT.password);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.user.role).toBe('SUPER_ADMIN'); expect(r.body.data.user.mustChangePassword).toBe(true);
    expect((await api(sup, 'get', '/geography/states')).body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    expect((await api(sup, 'post', '/auth/change-password', { currentPassword: BOOT.password, newPassword: 'short' })).status).toBe(400);
    expect((await api(sup, 'post', '/auth/change-password', { currentPassword: BOOT.password, newPassword: NEWPW })).status).toBe(200);
    expect((await login(A(), BOOT.identifier, BOOT.password)).status).toBe(401); // the baked-in password no longer works
    creds.sup = { id: BOOT.identifier, pw: NEWPW };
    const me = await api(sup, 'get', '/auth/me'); expect(me.body.data.user.staffId).toMatch(/^NPC\/NAT\/\d{4}\/000001$/);
  });

  it('geography: 37 states, Gombe has its 11 LGAs, verified data can be imported, scope is enforced', async () => {
    const st = await api(sup, 'get', '/geography/states');
    expect(st.body.data).toHaveLength(37);
    for (const s of st.body.data) ids[s.slug] = s.id;
    expect((await api(sup, 'get', `/geography/states/${ids.gombe}/lgas`)).body.data).toHaveLength(11);
    const imp = await api(sup, 'post', '/geography/import', { stateId: ids.gombe, rows: [
      { lga: 'Akko', ward: 'Test Ward A', areaCode: 'GO-T-001' }, { lga: 'Akko', ward: 'Test Ward A', areaCode: 'GO-T-002' }, { lga: 'Akko', ward: 'Test Ward B', areaCode: 'GO-T-003' }] });
    expect(imp.status, JSON.stringify(imp.body)).toBe(200); expect(imp.body.data).toMatchObject({ wards: 2, areas: 3 });
    const k = await api(sup, 'post', '/geography/import', { stateId: ids.kano, rows: [{ lga: 'Dala', ward: 'Test Ward K', areaCode: 'KN-T-001' }] });
    expect(k.status).toBe(200);
    const lgas = (await api(sup, 'get', `/geography/states/${ids.gombe}/lgas`)).body.data; ids.akko = lgas.find((l: any) => l.name === 'Akko').id;
    const wards = (await api(sup, 'get', `/geography/lgas/${ids.akko}/wards`)).body.data; ids.wardA = wards.find((w: any) => w.name === 'Test Ward A').id; ids.wardB = wards.find((w: any) => w.name === 'Test Ward B').id;
    const areas = (await api(sup, 'get', `/geography/wards/${ids.wardA}/areas`)).body.data; ids.ea1 = areas.find((a: any) => a.code === 'GO-T-001').id; ids.ea2 = areas.find((a: any) => a.code === 'GO-T-002').id;
    const kl = (await api(sup, 'get', `/geography/states/${ids.kano}/lgas`)).body.data; ids.dala = kl.find((l: any) => l.name === 'Dala').id;
    const kw = (await api(sup, 'get', `/geography/lgas/${ids.dala}/wards`)).body.data[0]; ids.kward = kw.id;
    ids.kea = (await api(sup, 'get', `/geography/wards/${ids.kward}/areas`)).body.data[0].id;
  });

  it('staff registration in the Lawyers-Association format and the hierarchy National -> State -> LGA -> Ward -> Enumerator', async () => {
    expect((await api(sup, 'post', '/staff', { fullName: 'Test Gombe Admin', role: 'STATE_ADMIN', stateId: ids.gombe, confirmPassword: 'nope' })).status).toBe(403);
    // email and phone are optional: this one logs in with the registration number only
    const d = await onboard(sup, NEWPW, 'sa', { fullName: 'Test Gombe Admin', role: 'STATE_ADMIN', stateId: ids.gombe, position: 'State Census Coordinator', photo: PHOTO }, sa, 'regno');
    expect(d.loginId).toBe(d.registrationNumber); expect(d.user.hasPhoto).toBe(true); expect(d.user.position).toBe('State Census Coordinator');
    await onboard(sup, NEWPW, 'ksa', { fullName: 'Test Kano Admin', email: 'sa.kano@test.local', role: 'STATE_ADMIN', stateId: ids.kano }, ksa);
    expect((await api(sup, 'post', '/staff', { fullName: 'Bad Photo', role: 'STATE_ADMIN', stateId: ids.gombe, photo: 'http://evil/x.png', confirmPassword: NEWPW })).status).toBe(400);
    expect((await api(sa, 'post', '/staff', { fullName: 'Another Admin', role: 'STATE_ADMIN', stateId: ids.gombe, confirmPassword: NEWPW })).body.error.code).toBe('FORBIDDEN_ROLE');
    expect((await api(sa, 'post', '/staff', { fullName: 'Wrong State', role: 'LGA_OFFICER', lgaId: ids.dala, confirmPassword: NEWPW })).body.error.code).toBe('FORBIDDEN_SCOPE');
    await onboard(sa, NEWPW, 'lo', { fullName: 'Test Akko Officer', email: 'LO.Akko@Test.local', phone: '08011110001', role: 'LGA_OFFICER', lgaId: ids.akko }, lo, 'email');
    expect((await login(A(), 'lo.akko@test.local', NEWPW)).status).toBe(200); // email is case-insensitive
    expect((await login(A(), '08011110001', NEWPW)).status).toBe(200); // phone number works as a login ID
    expect((await api(sa, 'post', '/staff', { fullName: 'Second Officer', role: 'LGA_OFFICER', lgaId: ids.akko, confirmPassword: NEWPW })).body.error.code).toBe('ASSIGNMENT_CONFLICT');
    expect((await api(sa, 'post', '/staff', { fullName: 'Dup Email', email: 'lo.akko@test.local', role: 'LGA_OFFICER', lgaId: (await api(sup, 'get', `/geography/states/${ids.gombe}/lgas`)).body.data.find((l: any) => l.name === 'Gombe').id, confirmPassword: NEWPW })).body.error.code).toBe('EMAIL_EXISTS');
    expect((await api(sa, 'post', '/staff', { fullName: 'Dup Phone', phone: '08011110001', role: 'LGA_OFFICER', lgaId: (await api(sup, 'get', `/geography/states/${ids.gombe}/lgas`)).body.data.find((l: any) => l.name === 'Balanga').id, confirmPassword: NEWPW })).body.error.code).toBe('PHONE_EXISTS');
    await onboard(lo, NEWPW, 'ws', { fullName: 'Test Ward Supervisor', phone: '08011110002', role: 'WARD_SUPERVISOR', wardId: ids.wardA }, ws, 'phone');
    expect((await api(lo, 'post', '/staff', { fullName: 'Direct Enumerator', role: 'ENUMERATOR', enumerationAreaId: ids.ea1, confirmPassword: NEWPW })).body.error.code).toBe('FORBIDDEN_ROLE');
    await onboard(ws, NEWPW, 'en', { fullName: 'Test Enumerator One', email: 'en.1@test.local', role: 'ENUMERATOR', enumerationAreaId: ids.ea1 }, en);
    expect((await api(ws, 'post', '/staff', { fullName: 'Dup Area', role: 'ENUMERATOR', enumerationAreaId: ids.ea1, confirmPassword: NEWPW })).body.error.code).toBe('ASSIGNMENT_CONFLICT');
    expect((await api(ws, 'post', '/staff', { fullName: 'Other Ward', role: 'ENUMERATOR', enumerationAreaId: (await api(lo, 'get', `/geography/wards/${ids.wardB}/areas`)).body.data[0].id, confirmPassword: NEWPW })).body.error.code).toBe('FORBIDDEN_SCOPE');
    const klo = A(), kws = A();
    await onboard(ksa, NEWPW, 'klo', { fullName: 'Test Dala Officer', email: 'lo.dala@test.local', role: 'LGA_OFFICER', lgaId: ids.dala }, klo);
    await onboard(klo, NEWPW, 'kws', { fullName: 'Test Kano Supervisor', email: 'ws.k@test.local', role: 'WARD_SUPERVISOR', wardId: ids.kward }, kws);
    await onboard(kws, NEWPW, 'ken', { fullName: 'Test Kano Enumerator', email: 'en.k@test.local', role: 'ENUMERATOR', enumerationAreaId: ids.kea }, ken);
    // visibility, list never carries photos, detail does
    const list = await api(sa, 'get', '/staff'); expect(list.body.data.items.map((x: any) => x.role).sort()).toEqual(['ENUMERATOR', 'LGA_OFFICER', 'WARD_SUPERVISOR']);
    expect(JSON.stringify(list.body)).not.toContain('base64');
    expect((await api(en, 'get', '/staff')).status).toBe(403);
    expect((await api(ksa, 'get', '/staff')).body.data.items.map((x: any) => x.fullName).sort()).toEqual(['Test Dala Officer', 'Test Kano Enumerator', 'Test Kano Supervisor']);
    const me = (await api(sup, 'get', '/staff?role=STATE_ADMIN')).body.data.items.find((x: any) => x.fullName === 'Test Gombe Admin');
    expect((await api(sup, 'get', `/staff/${me.id}`)).body.data.photoData).toBe(PHOTO);
    // edit profile: blank phone clears it
    const ed = await api(sup, 'patch', `/staff/${me.id}`, { position: 'Director', phone: '08099990000', email: 'sa.gombe@test.local', confirmPassword: NEWPW });
    expect(ed.status, JSON.stringify(ed.body)).toBe(200); expect(ed.body.data.position).toBe('Director');
    expect((await login(A(), 'sa.gombe@test.local', NEWPW)).status).toBe(200);
  });

  const hh: Record<string, string> = {};
  const full = { householdType: 'PRIVATE', headName: 'Test Head One', community: 'Test Community', street: 'Test Street', buildingNumber: '12', expectedMembers: 2,
    housing: { dwellingType: 'FLAT', occupancy: 'OCCUPIED', rooms: 3, drinkingWater: 'PIPED', toiletFacility: 'FLUSH', electricity: true, cookingFuel: 'GAS', tenure: 'RENTED' } };

  it('household and person registration (Modules 06/07) with server-derived geography', async () => {
    const c = await api(en, 'post', '/households', { ...full, housing: { dwellingType: 'FLAT' }, stateId: ids.kano, enumerationAreaId: ids.kea });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    hh.id = c.body.data.household.id;
    expect(c.body.data.household.householdCode).toMatch(/^GO-\d{6}$/);
    expect(c.body.data.household.enumerationAreaId).toBe(ids.ea1); // browser-supplied area ignored
    expect(c.body.data.household.status).toBe('DRAFT');
    expect((await api(en, 'patch', `/households/${hh.id}`, { ...full, expectedVersion: 1 })).status).toBe(200);
    expect((await api(en, 'patch', `/households/${hh.id}`, { headName: 'Stale', expectedVersion: 1 })).body.error.code).toBe('VERSION_CONFLICT');
    // incomplete submit
    const s0 = await api(en, 'post', `/households/${hh.id}/submit`); expect(s0.status).toBe(422); expect(s0.body.error.details.some((d: any) => d.field === 'persons')).toBe(true);
    // persons
    const head = await api(en, 'post', `/households/${hh.id}/persons`, { fullName: 'Test Person Head', sex: 'MALE', dateOfBirth: '1985-04-02', relationshipToHead: 'HEAD', maritalStatus: 'MARRIED', educationLevel: 'SECONDARY', employmentStatus: 'EMPLOYED', occupation: 'Test Trader' });
    expect(head.status, JSON.stringify(head.body)).toBe(201);
    expect((await api(en, 'post', `/households/${hh.id}/persons`, { fullName: 'Second Head', sex: 'FEMALE', estimatedAgeYears: 30, relationshipToHead: 'HEAD' })).body.error.code).toBe('HEAD_EXISTS');
    const bad = await api(en, 'post', `/households/${hh.id}/persons`, { fullName: 'Test Toddler', sex: 'FEMALE', estimatedAgeYears: 2, relationshipToHead: 'CHILD', schoolAttendance: 'ATTENDING', occupation: 'x' });
    expect(bad.status).toBe(422); expect(bad.body.error.code).toBe('NOT_APPLICABLE');
    expect((await api(en, 'post', `/households/${hh.id}/persons`, { fullName: 'No Age', sex: 'FEMALE', relationshipToHead: 'CHILD' })).status).toBe(422);
    const kid = await api(en, 'post', `/households/${hh.id}/persons`, { fullName: 'Test Toddler', sex: 'FEMALE', estimatedAgeYears: 2, relationshipToHead: 'CHILD' });
    expect(kid.status).toBe(201); hh.kid = kid.body.data.person.id;
    const dup = await api(en, 'post', `/households/${hh.id}/persons`, { fullName: 'test toddler', sex: 'FEMALE', estimatedAgeYears: 2, relationshipToHead: 'CHILD' });
    expect(dup.body.data.duplicateSuggestions).toHaveLength(1); // suggested, never merged
    await api(en, 'patch', `/persons/${dup.body.data.person.id}`, { fullName: 'Test Toddler Two', sex: 'MALE' });
    const sub = await api(en, 'post', `/households/${hh.id}/submit`);
    expect(sub.status, JSON.stringify(sub.body)).toBe(200); expect(sub.body.data.status).toBe('SUBMITTED');
    expect((await api(en, 'patch', `/households/${hh.id}`, { headName: 'Too Late' })).body.error.code).toBe('NOT_EDITABLE');
    expect((await api(en, 'patch', `/persons/${hh.kid}`, { fullName: 'Too Late' })).body.error.code).toBe('NOT_EDITABLE');
    // isolation between enumerators, wards and states
    const kc = await api(ken, 'post', '/households', { headName: 'Test Kano Head', householdType: 'PRIVATE' });
    expect(kc.status, JSON.stringify(kc.body)).toBe(201); hh.kano = kc.body.data.household.id;
    expect(kc.body.data.household.householdCode).toMatch(/^KN-/);
    expect((await api(en, 'get', `/households/${hh.kano}`)).status).toBe(404);
    expect((await api(ken, 'get', `/households/${hh.id}`)).status).toBe(404);
    expect((await api(en, 'get', '/households')).body.data.items.map((h: any) => h.id)).toEqual([hh.id]);
    expect((await api(sup, 'get', '/households')).status).toBe(403);
  });

  it('verification workflow (Module 08): transitions, reasons, audit, concurrency', async () => {
    const q = await api(ws, 'get', '/reviews?status=SUBMITTED'); expect(q.body.data.items.map((i: any) => i.id)).toContain(hh.id);
    expect((await api(ksa, 'get', `/reviews/${hh.id}`)).status).toBe(404);
    const d = await api(ws, 'get', `/reviews/${hh.id}`); expect(d.body.data.persons.length).toBe(3); const v = d.body.data.household.version;
    expect((await api(ws, 'post', `/reviews/${hh.id}/decision`, { decision: 'ACCEPT', expectedVersion: v - 1 })).body.error.code).toBe('VERSION_CONFLICT');
    expect((await api(ws, 'post', `/reviews/${hh.id}/decision`, { decision: 'RETURN', expectedVersion: v })).status).toBe(400);
    expect((await api(en, 'post', `/reviews/${hh.id}/decision`, { decision: 'ACCEPT', expectedVersion: v })).status).toBe(403);
    expect((await api(ws, 'post', `/reviews/${hh.id}/decision`, { decision: 'START', expectedVersion: v })).body.data.household.status).toBe('UNDER_REVIEW');
    const ret = await api(ws, 'post', `/reviews/${hh.id}/decision`, { decision: 'RETURN', reason: 'Please check the number of rooms', expectedVersion: v + 1 });
    expect(ret.body.data.household.status).toBe('CORRECTION_REQUIRED');
    const mine = await api(en, 'get', `/households/${hh.id}`); expect(mine.body.data.lastReview.reason).toContain('rooms');
    expect((await api(en, 'patch', `/households/${hh.id}`, { housing: { rooms: 4 } })).status).toBe(200);
    expect((await api(en, 'post', `/households/${hh.id}/submit`)).body.data.status).toBe('SUBMITTED');
    const v2 = (await api(ws, 'get', `/reviews/${hh.id}`)).body.data.household.version;
    const acc = await api(ws, 'post', `/reviews/${hh.id}/decision`, { decision: 'ACCEPT', expectedVersion: v2 });
    expect(acc.body.data.household.status).toBe('VERIFIED'); expect(acc.body.data.persons.every((p: any) => p.status === 'VERIFIED')).toBe(true);
    expect(acc.body.data.history.length).toBe(2);
    expect((await api(ws, 'post', `/reviews/${hh.id}/decision`, { decision: 'REJECT', reason: 'late', expectedVersion: v2 + 1 })).body.error.code).toBe('INVALID_TRANSITION');
    // two reviewers at once: exactly one wins
    const c = await api(en, 'post', '/households', { ...full, headName: 'Test Head Race' }); const id2 = c.body.data.household.id;
    await api(en, 'post', `/households/${id2}/persons`, { fullName: 'Test Race Head', sex: 'MALE', dateOfBirth: '1980-01-01', relationshipToHead: 'HEAD' });
    await api(en, 'patch', `/households/${id2}`, { expectedMembers: 1 });
    expect((await api(en, 'post', `/households/${id2}/submit`)).status).toBe(200);
    const vv = (await api(ws, 'get', `/reviews/${id2}`)).body.data.household.version; const w2 = A(); await login(w2, creds.ws.id, creds.ws.pw); const l2 = A(); await login(l2, creds.lo.id, creds.lo.pw);
    const [a, b] = await Promise.all([api(ws, 'post', `/reviews/${id2}/decision`, { decision: 'ACCEPT', expectedVersion: vv }), api(l2, 'post', `/reviews/${id2}/decision`, { decision: 'REJECT', reason: 'dup', expectedVersion: vv })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });

  it('dashboards, aggregation and reports (Modules 05/10)', async () => {
    const st = await api(sa, 'get', '/dashboards/state'); expect(st.status, JSON.stringify(st.body)).toBe(200);
    expect(st.body.data.lgas).toHaveLength(11); expect(st.body.data.snapshot.households.VERIFIED + st.body.data.snapshot.households.REJECTED).toBeGreaterThanOrEqual(2);
    expect((await api(lo, 'get', '/dashboards/lga')).body.data.wards.length).toBe(2);
    expect((await api(ws, 'get', '/dashboards/ward')).body.data.coverage.total).toBe(2);
    const ed = await api(en, 'get', '/dashboards/enumerator'); expect(ed.body.data.counts.approved).toBeGreaterThanOrEqual(1); expect(ed.body.data.assignment.eaCode).toBe('GO-T-001');
    expect((await api(en, 'get', '/dashboards/state')).status).toBe(403);
    expect((await api(sa, 'get', '/dashboards/national')).status).toBe(403);
    const nat = await api(sup, 'get', '/dashboards/national').then((r: any) => r.body.data);
    expect(nat.empty).toBe(false); expect(nat.reportingStates).toBe(2); expect(nat.totals.persons).toBeGreaterThanOrEqual(4); expect(nat.published).toBeNull();
    expect(JSON.stringify(nat)).not.toMatch(/Test Person|Test Head/); // aggregates only
    const rep = await api(sa, 'get', '/reports/demographics?lang=ha'); expect(rep.status).toBe(200);
    expect(rep.body.data.tables[0].columns.map((c: any) => c.label)).toContain('Rukunin shekaru');
    expect(JSON.stringify(rep.body.data.tables[0].rows)).toContain('<5'); // small cells suppressed
    expect((await api(en, 'get', '/reports/geography')).status).toBe(403);
    expect((await api(lo, 'get', '/reports/geography')).body.data.tables[0].rows).toHaveLength(2);
    expect((await api(sup, 'get', '/reports/summary')).body.data.tables[0].rows).toHaveLength(2);
    expect((await api(sup, 'post', '/reports/refresh')).status).toBe(404); // totals are computed live now
    for (const [format, type] of [['csv', 'text/csv'], ['xlsx', 'spreadsheetml'], ['pdf', 'application/pdf']] as const) {
      const r = await sa.post('/api/v1/reports/export').set(H).send({ report: 'verification', format, lang: 'en' }).buffer(true).parse((res: any, cb: any) => { const d: Buffer[] = []; res.on('data', (c: Buffer) => d.push(c)); res.on('end', () => cb(null, Buffer.concat(d))); });
      expect(r.status, format).toBe(200); expect(r.headers['content-type']).toContain(type); expect((r.body as Buffer).length).toBeGreaterThan(200);
      if (format === 'pdf') expect((r.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    }
    const t = await api(sup, 'get', '/admin/database').then((r: any) => r.body.data);
    expect(t.configured).toBe(true); expect(t.upToDate).toBe(true); expect(t.rowLevelSecurity).toMatchObject({ enabled: true, forced: true, roleBypassesSecurity: false, effective: true });
    expect(t.states.map((x: any) => x.name).sort()).toEqual(['Gombe', 'Kano']); expect(JSON.stringify(t)).not.toMatch(/postgres:|password/i);
    expect((await api(sa, 'get', '/admin/database')).status).toBe(403);
  });

  it('account security: lockout, disable/session revocation, reassign, MFA', async () => {
    const t = A();
    for (let i = 0; i < 5; i++) expect((await login(t, creds.ws.id, 'wrong-password-1')).status).toBe(401);
    expect((await login(t, creds.ws.id, creds.ws.pw)).status).toBe(423); // locked even with the right password
    const enUser = (await api(sa, 'get', '/staff?role=ENUMERATOR')).body.data.items[0];
    expect((await api(sa, 'post', `/staff/${enUser.id}/disable`, { confirmPassword: 'bad' })).status).toBe(403);
    expect((await api(sa, 'post', `/staff/${enUser.id}/disable`, { confirmPassword: NEWPW })).body.data.status).toBe('DISABLED');
    expect((await api(en, 'get', '/dashboards/enumerator')).status).toBe(401); // existing session revoked
    expect((await login(A(), creds.en.id, creds.en.pw)).body.error.code).toBe('ACCOUNT_DISABLED');
    await api(sa, 'post', `/staff/${enUser.id}/enable`, { confirmPassword: NEWPW });
    const rs = await api(sa, 'post', `/staff/${enUser.id}/reset-password`, { confirmPassword: NEWPW });
    expect(rs.body.data.temporaryPassword).toHaveLength(12);
    const mv = await api(sa, 'patch', `/staff/${enUser.id}`, { enumerationAreaId: ids.ea2, confirmPassword: NEWPW }); expect(mv.status, JSON.stringify(mv.body)).toBe(200);
    const hist = await api(sa, 'get', `/staff/${enUser.id}/assignments`); expect(hist.body.data.length).toBe(2); expect(hist.body.data.filter((h: any) => h.status === 'ACTIVE')).toHaveLength(1);
    // MFA for the super admin
    const setup = await api(sup, 'post', '/auth/mfa/setup'); const secret = setup.body.data.secret;
    expect((await api(sup, 'post', '/auth/mfa/enable', { code: '000000' })).status).toBe(400);
    expect((await api(sup, 'post', '/auth/mfa/enable', { code: totpAt(secret, Date.now()) })).status).toBe(200);
    const m1 = await login(A(), BOOT.identifier, NEWPW); expect(m1.body.error.code).toBe('MFA_REQUIRED');
    expect((await login(A(), BOOT.identifier, NEWPW, totpAt(secret, Date.now()))).status).toBe(200);
    expect((await api(sup, 'post', '/staff', { fullName: 'Test Second Admin', email: 'sa2@test.local', role: 'STATE_ADMIN', stateId: ids.kano, confirmPassword: NEWPW })).body.error.code).toBe('REAUTH_FAILED');
    
    const q = async (sql: string) => Number((await (await import('../src/database')).getPool().query(sql)).rows[0].c);
    expect(await q("SELECT COUNT(*) AS c FROM audit_log WHERE action IN ('HOUSEHOLD_SUBMITTED','REVIEW_ACCEPT') AND state_id IS NOT NULL")).toBeGreaterThanOrEqual(3);
    expect(await q("SELECT COUNT(*) AS c FROM audit_log WHERE action IN ('LOGIN','STAFF_REGISTERED','STAFF_SUSPENDED','MFA_ENABLED','PASSWORD_CHANGED')")).toBeGreaterThan(8);
  });
});

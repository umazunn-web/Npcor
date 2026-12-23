import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { getDb } from '../database';
import { AppError } from '../lib/errors';
import { AuthUser } from '../lib/roles';
import { householdScope, tenantDb } from './tenantAccess';
import { AGE, aggregateRows, snapshot, suppress } from './stats.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Lang = 'en' | 'ha';
export interface Column { key: string; label: string }
export interface ReportTable { id: string; title: string; columns: Column[]; rows: Record<string, string | number | null>[] }
export interface Report { report: string; generatedAt: string; scope: string; status: string; notes: string[]; tables: ReportTable[] }

const D: Record<string, [string, string]> = {
  unit: ['Area', 'Yanki'], state: ['State', 'Jiha'], lga: ['LGA', 'Ƙaramar hukuma'], ward: ['Ward', 'Gunduma'], area: ['Enumeration area', 'Yankin ƙidaya'], enumerator: ['Enumerator', 'Mai ƙidaya'],
  households: ['Households', 'Gidaje'], persons: ['Persons', 'Mutane'], male: ['Male', 'Namiji'], female: ['Female', 'Mace'], total: ['Total', 'Jimilla'], children: ['Children 0-17', 'Yara 0-17'],
  draft: ['Draft', 'Ba a aika ba'], submitted: ['Submitted', 'An aika'], verified: ['Verified', 'An tantance'], rejected: ['Rejected', 'An ƙi'], published: ['Published census figures', 'Alƙaluman ƙidaya da aka wallafa'],
  pending: ['Awaiting review', 'Ana jiran dubawa'], corrections: ['Corrections required', 'Ana buƙatar gyara'], metric: ['Measure', 'Ma\u2019auni'], ageGroup: ['Age group', 'Rukunin shekaru'],
  category: ['Category', 'Rukuni'], count: ['Count', 'Adadi'], status: ['Status', 'Matsayi'], decision: ['Decision', 'Hukunci'], staffId: ['Staff ID', 'Lambar ma\u2019aikaci'],
  accept: ['Accepted', 'An amince'], return: ['Returned for correction', 'An mayar don gyara'], reject: ['Rejected', 'An ƙi'], unknown: ['Not stated', 'Ba a bayyana ba'],
  t_summary: ['Registration summary by data status', 'Taƙaitaccen rajista bisa matsayin bayanai'], t_geo: ['Breakdown by area', 'Rarrabawa bisa yanki'],
  t_age: ['Persons by age group and sex', 'Mutane bisa shekaru da jinsi'], t_edu: ['Education summary', 'Taƙaitaccen ilimi'], t_emp: ['Employment summary', 'Taƙaitaccen aikin yi'],
  t_housing: ['Household characteristics', 'Halayen gidaje'], t_status: ['Households by workflow status', 'Gidaje bisa matakin aiki'], t_decisions: ['Review decisions', 'Hukuncin dubawa'],
  t_prod: ['Enumerator productivity', 'Aikin masu ƙidaya'], t_states: ['States', 'Jihohi'], dwelling: ['Dwelling type', 'Nau\u2019in gida'], water: ['Drinking water', 'Ruwan sha'], toilet: ['Toilet facility', 'Bandaki'],
  n_unofficial: ['Registration figures are NOT official census results until published.', 'Alƙaluman rajista ba sakamakon ƙidaya na hukuma ba ne har sai an wallafa su.'],
  n_suppress: ['Counts of 1 to 4 are shown as <5 to protect privacy.', 'Ana nuna adadin 1 zuwa 4 a matsayin <5 don kare sirri.'],
  n_national: ['National figures come from state aggregates. No person-level data is shown.', 'Alƙaluman ƙasa daga taƙaitattun bayanan jihohi suke. Ba a nuna bayanan mutum ɗaya ba.'],
  n_independent: ['Independent Prototype – Not an Official Government Portal', 'Samfurin Manhaja Mai Zaman Kansa – Ba Shafin Gwamnati Na Hukuma Ba'],
};
const L = (k: string, lang: Lang) => (D[k] ? D[k][lang === 'ha' ? 1 : 0] : k);
const col = (k: string, lang: Lang): Column => ({ key: k, label: L(k, lang) });
const cell = (v: number, hide: boolean) => (hide && v > 0 && v < 5 ? '<5' : v);
const num = (v: unknown) => Number(v ?? 0);
const STATUS_SQL: Record<string, string> = { verified: "p.status = 'VERIFIED'", submitted: "p.status IN ('SUBMITTED','UNDER_REVIEW','VERIFIED')", all: "p.status <> 'REJECTED'" };
export const parseStatus = (s: unknown) => (typeof s === 'string' && STATUS_SQL[s] ? s : 'all');
const wrap = (report: string, u: AuthUser, status: string, notes: string[], tables: ReportTable[]): Report => ({ report, generatedAt: new Date().toISOString(), scope: u.role, status, notes, tables });

/* ---------- summary ---------- */
export async function summary(u: AuthUser, lang: Lang): Promise<Report> {
  const notes = [L('n_unofficial', lang)];
  if (u.role === 'SUPER_ADMIN') {
    const rows = await aggregateRows(); const by = new Map<string, any>();
    for (const r of rows) { const s = by.get(r.stateId) ?? { name: r.name }; s[`${r.metric}:${r.dataStatus}`] = num(r.value); by.set(r.stateId, s); }
    const cols = ['state', 'households', 'persons', 'draft', 'submitted', 'verified'];
    const trows = [...by.values()].map((s) => ({ state: s.name, households: suppress(['DRAFT', 'SUBMITTED', 'VERIFIED'].reduce((a, b) => a + (s[`households:${b}`] ?? 0), 0)),
      persons: suppress(['DRAFT', 'SUBMITTED', 'VERIFIED'].reduce((a, b) => a + (s[`persons:${b}`] ?? 0), 0)), draft: suppress(s['persons:DRAFT'] ?? 0), submitted: suppress(s['persons:SUBMITTED'] ?? 0), verified: suppress(s['persons:VERIFIED'] ?? 0) }))
      .map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === null ? '<5' : v])));
    return wrap('summary', u, 'all', [...notes, L('n_national', lang), L('n_suppress', lang)], [{ id: 'states', title: L('t_states', lang), columns: cols.map((c) => col(c, lang)), rows: trows }]);
  }
  const db = await tenantDb(u); const s = await snapshot(db, householdScope(u));
  const rows = [
    { metric: L('households', lang), draft: s.households.DRAFT, submitted: s.households.SUBMITTED, verified: s.households.VERIFIED, rejected: s.households.REJECTED, published: 0 },
    { metric: L('persons', lang), draft: s.persons.DRAFT.total, submitted: s.persons.SUBMITTED.total, verified: s.persons.VERIFIED.total, rejected: s.persons.REJECTED.total, published: 0 },
    { metric: L('male', lang), draft: s.persons.DRAFT.male, submitted: s.persons.SUBMITTED.male, verified: s.persons.VERIFIED.male, rejected: s.persons.REJECTED.male, published: 0 },
    { metric: L('female', lang), draft: s.persons.DRAFT.female, submitted: s.persons.SUBMITTED.female, verified: s.persons.VERIFIED.female, rejected: s.persons.REJECTED.female, published: 0 },
    { metric: L('children', lang), draft: s.persons.DRAFT.children, submitted: s.persons.SUBMITTED.children, verified: s.persons.VERIFIED.children, rejected: s.persons.REJECTED.children, published: 0 },
  ];
  return wrap('summary', u, 'all', notes, [{ id: 'summary', title: L('t_summary', lang), columns: ['metric', 'draft', 'submitted', 'verified', 'rejected', 'published'].map((c) => col(c, lang)), rows }]);
}

/* ---------- geography breakdown ---------- */
export async function geography(u: AuthUser, lang: Lang): Promise<Report> {
  const notes = [L('n_unofficial', lang), L('n_suppress', lang)];
  if (u.role === 'SUPER_ADMIN') {
    const national = await summary(u, lang);
    return wrap('geography', u, 'all', [...national.notes], [{ ...national.tables[0], id: 'geo', title: L('t_geo', lang) }]);
  }
  if (u.role === 'ENUMERATOR') throw new AppError(403, 'FORBIDDEN', 'You do not have permission');
  const db = await tenantDb(u); const sc = householdScope(u);
  const nameMap = async (sql: string, p: unknown[]) => new Map((await getDb().query<any>(sql, p)).map((r) => [r.id, r.name]));
  const [colName, unitKey, names]: [string, string, () => Promise<Map<string, string>>] =
    u.role === 'STATE_ADMIN' ? ['lga_id', 'lga', () => nameMap('SELECT id, name FROM lga WHERE state_id = ?', [u.stateId])]
    : u.role === 'LGA_OFFICER' ? ['ward_id', 'ward', () => nameMap('SELECT id, name FROM ward WHERE lga_id = ?', [u.lgaId])]
    : ['enumeration_area_id', 'area', () => nameMap('SELECT id, code AS name FROM enumeration_area WHERE ward_id = ?', [u.wardId])];
  const rows = await db.query<any>(`SELECT h.${colName} AS unit_id, COUNT(DISTINCT h.id) AS households, COUNT(p.id) AS persons, COUNT(p.id) FILTER (WHERE p.status = 'VERIFIED') AS verified
    FROM household h LEFT JOIN person p ON p.household_id = h.id AND p.status <> 'REJECTED' WHERE ${sc.sql} AND h.status <> 'REJECTED' GROUP BY h.${colName}`, sc.params);
  const nm = await names(); const got = new Map(rows.map((r) => [r.unitId, r]));
  const out = [...nm.entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1]))).map(([id, name]) => { const r = got.get(id); return { unit: name, households: cell(num(r?.households), true), persons: cell(num(r?.persons), true), verified: cell(num(r?.verified), true) }; });
  return wrap('geography', u, 'all', notes, [{ id: 'geo', title: `${L('t_geo', lang)} (${L(unitKey, lang)})`, columns: [col('unit', lang), col('households', lang), col('persons', lang), col('verified', lang)], rows: out }]);
}

/* ---------- demographics, education, employment, housing ---------- */
const GROUPS: [string, number, number][] = [['0-4', 0, 4], ['5-9', 5, 9], ['10-14', 10, 14], ['15-19', 15, 19], ['20-24', 20, 24], ['25-34', 25, 34], ['35-44', 35, 44], ['45-54', 45, 54], ['55-64', 55, 64], ['65+', 65, 200]];
export async function demographics(u: AuthUser, lang: Lang, statusIn: unknown): Promise<Report> {
  if (u.role === 'SUPER_ADMIN') {
    const rows = await aggregateRows(); const t: Record<string, number> = {};
    for (const r of rows) if (r.metric.startsWith('persons_') && !r.metric.endsWith('rejected')) t[r.metric] = (t[r.metric] ?? 0) + num(r.value);
    const tot = (m: string) => t[m] ?? 0;
    return wrap('demographics', u, 'all', [L('n_unofficial', lang), L('n_national', lang)], [{ id: 'sex', title: L('t_age', lang), columns: [col('metric', lang), col('count', lang)],
      rows: [{ metric: L('male', lang), count: tot('persons_male') }, { metric: L('female', lang), count: tot('persons_female') }, { metric: L('children', lang), count: tot('persons_children') }] }]);
  }
  if (u.role === 'ENUMERATOR') throw new AppError(403, 'FORBIDDEN', 'You do not have permission');
  const status = parseStatus(statusIn); const db = await tenantDb(u); const sc = householdScope(u); const st = STATUS_SQL[status];
  const base = `FROM person p JOIN household h ON h.id = p.household_id WHERE ${sc.sql} AND ${st}`;
  const ageRows = await db.query<any>(`SELECT CASE ${GROUPS.map(([g, a, b]) => `WHEN ${AGE} BETWEEN ${a} AND ${b} THEN '${g}'`).join(' ')} ELSE 'unknown' END AS grp, p.sex, COUNT(*) AS c ${base} GROUP BY grp, p.sex`, sc.params);
  const ageTable = [...GROUPS.map(([g]) => g), 'unknown'].map((g) => { const m = num(ageRows.find((r) => r.grp === g && r.sex === 'MALE')?.c); const f = num(ageRows.find((r) => r.grp === g && r.sex === 'FEMALE')?.c);
    return { ageGroup: g === 'unknown' ? L('unknown', lang) : g, male: cell(m, true), female: cell(f, true), total: cell(m + f, true) }; });
  const dist = async (sql: string) => (await db.query<any>(sql, sc.params)).map((r) => ({ category: r.k ?? L('unknown', lang), count: cell(num(r.c), true) }));
  const edu = await dist(`SELECT p.education_level AS k, COUNT(*) AS c ${base} AND p.education_level IS NOT NULL GROUP BY k ORDER BY c DESC`);
  const emp = await dist(`SELECT p.employment_status AS k, COUNT(*) AS c ${base} AND p.employment_status IS NOT NULL GROUP BY k ORDER BY c DESC`);
  const hsql = (c: string) => `SELECT g.${c} AS k, COUNT(*) AS c FROM housing_characteristic g JOIN household h ON h.id = g.household_id WHERE ${sc.sql} AND h.status <> 'REJECTED' AND g.${c} IS NOT NULL GROUP BY k ORDER BY c DESC`;
  const housing = [...(await dist(hsql('dwelling_type'))).map((r) => ({ ...r, category: `${L('dwelling', lang)}: ${r.category}` })), ...(await dist(hsql('drinking_water'))).map((r) => ({ ...r, category: `${L('water', lang)}: ${r.category}` })), ...(await dist(hsql('toilet_facility'))).map((r) => ({ ...r, category: `${L('toilet', lang)}: ${r.category}` }))];
  const c2 = [col('category', lang), col('count', lang)];
  return wrap('demographics', u, status, [L('n_unofficial', lang), L('n_suppress', lang)], [
    { id: 'age', title: L('t_age', lang), columns: [col('ageGroup', lang), col('male', lang), col('female', lang), col('total', lang)], rows: ageTable },
    { id: 'edu', title: L('t_edu', lang), columns: c2, rows: edu }, { id: 'emp', title: L('t_emp', lang), columns: c2, rows: emp }, { id: 'housing', title: L('t_housing', lang), columns: c2, rows: housing }]);
}

/* ---------- verification and productivity ---------- */
export async function verification(u: AuthUser, lang: Lang): Promise<Report> {
  if (u.role === 'SUPER_ADMIN') {
    const rows = await aggregateRows(); const by = new Map<string, any>();
    for (const r of rows) { const s = by.get(r.stateId) ?? { name: r.name }; s[`${r.metric}:${r.dataStatus}`] = num(r.value); by.set(r.stateId, s); }
    const out = [...by.values()].map((s) => ({ state: s.name, submitted: s['households:SUBMITTED'] ?? 0, verified: s['households:VERIFIED'] ?? 0, rejected: s['households_rejected:SUBMITTED'] ?? 0 }));
    return wrap('verification', u, 'all', [L('n_national', lang)], [{ id: 'states', title: L('t_states', lang), columns: ['state', 'submitted', 'verified', 'rejected'].map((c) => col(c, lang)), rows: out }]);
  }
  if (u.role === 'ENUMERATOR') throw new AppError(403, 'FORBIDDEN', 'You do not have permission');
  const db = await tenantDb(u); const sc = householdScope(u);
  const st = await db.query<any>(`SELECT h.status AS k, COUNT(*) AS c FROM household h WHERE ${sc.sql} GROUP BY k`, sc.params);
  const dec = await db.query<any>(`SELECT v.decision AS k, COUNT(*) AS c FROM verification_record v JOIN household h ON h.id = v.target_id WHERE v.target_type = 'HOUSEHOLD' AND ${sc.sql} GROUP BY k`, sc.params);
  const prod = await db.query<any>(`SELECT h.created_by_id AS id, COUNT(*) AS households, COUNT(*) FILTER (WHERE h.status = 'VERIFIED') AS verified, COUNT(*) FILTER (WHERE h.status = 'CORRECTION_REQUIRED') AS corrections,
    COUNT(*) FILTER (WHERE h.status = 'REJECTED') AS rejected, COALESCE(SUM((SELECT COUNT(*) FROM person p WHERE p.household_id = h.id)), 0) AS persons FROM household h WHERE ${sc.sql} GROUP BY h.created_by_id`, sc.params);
  const names = prod.length ? new Map((await getDb().query<any>('SELECT id, full_name, staff_id FROM app_user WHERE id = ANY(?)', [prod.map((p) => p.id)])).map((r) => [r.id, r])) : new Map<string, any>();
  const decKey: Record<string, string> = { ACCEPT: 'accept', RETURN: 'return', REJECT: 'reject' };
  return wrap('verification', u, 'all', [L('n_unofficial', lang)], [
    { id: 'status', title: L('t_status', lang), columns: [col('status', lang), col('count', lang)], rows: st.map((r) => ({ status: r.k, count: num(r.c) })) },
    { id: 'decisions', title: L('t_decisions', lang), columns: [col('decision', lang), col('count', lang)], rows: dec.map((r) => ({ decision: L(decKey[r.k] ?? r.k, lang), count: num(r.c) })) },
    { id: 'prod', title: L('t_prod', lang), columns: ['enumerator', 'staffId', 'households', 'persons', 'verified', 'corrections', 'rejected'].map((c) => col(c, lang)),
      rows: prod.map((r) => ({ enumerator: names.get(r.id)?.fullName ?? '-', staffId: names.get(r.id)?.staffId ?? '-', households: num(r.households), persons: num(r.persons), verified: num(r.verified), corrections: num(r.corrections), rejected: num(r.rejected) })) }]);
}

export async function buildReport(u: AuthUser, name: string, lang: Lang, status?: unknown): Promise<Report> {
  switch (name) {
    case 'summary': return summary(u, lang);
    case 'geography': return geography(u, lang);
    case 'demographics': return demographics(u, lang, status);
    case 'verification': return verification(u, lang);
    default: throw new AppError(400, 'VALIDATION_ERROR', 'Unknown report');
  }
}

/* ---------- exports ---------- */
const safeCsv = (v: unknown) => { let s = v === null || v === undefined ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export async function exportReport(u: AuthUser, r: Report, format: 'csv' | 'xlsx' | 'pdf', lang: Lang): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
  const base = `npcms-${r.report}-${new Date().toISOString().slice(0, 10)}`;
  const footer = [L('n_independent', lang), ...r.notes];
  if (format === 'csv') {
    const lines: string[] = [];
    for (const t of r.tables) { lines.push(safeCsv(t.title), t.columns.map((c) => safeCsv(c.label)).join(',')); for (const row of t.rows) lines.push(t.columns.map((c) => safeCsv(row[c.key])).join(',')); lines.push(''); }
    lines.push(...footer.map(safeCsv));
    return { buffer: Buffer.from(`\uFEFF${lines.join('\n')}`, 'utf8'), contentType: 'text/csv; charset=utf-8', filename: `${base}.csv` };
  }
  if (format === 'xlsx') {
    const wb = new ExcelJS.Workbook();
    r.tables.forEach((t, i) => {
      const ws = wb.addWorksheet(`${i + 1} ${t.id}`.slice(0, 31));
      ws.addRow([t.title]).font = { bold: true, size: 14 };
      const h = ws.addRow(t.columns.map((c) => c.label)); h.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      h.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF005C35' } }; });
      for (const row of t.rows) ws.addRow(t.columns.map((c) => { const v = row[c.key]; return typeof v === 'string' && /^[=+\-@]/.test(v) ? `'${v}` : v; }));
      ws.columns.forEach((c) => { c.width = 22; });
      ws.addRow([]); footer.forEach((f) => ws.addRow([f]));
    });
    return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename: `${base}.xlsx` };
  }
  const doc = new PDFDocument({ size: 'A4', margin: 40 }); const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res) => doc.on('end', () => res(Buffer.concat(chunks))));
  doc.fontSize(16).fillColor('#005C35').text('NPCMS', { continued: true }).fontSize(10).fillColor('#587164').text(`   ${new Date(r.generatedAt).toUTCString()}`);
  doc.moveDown(0.5);
  for (const t of r.tables) {
    doc.moveDown().fontSize(12).fillColor('#142D24').text(t.title);
    const w = (doc.page.width - 80) / t.columns.length;
    const rowOut = (vals: unknown[], bold = false) => {
      if (doc.y > doc.page.height - 80) doc.addPage();
      const y = doc.y; doc.fontSize(8).fillColor(bold ? '#005C35' : '#142D24');
      vals.forEach((v, i) => doc.text(String(v ?? ''), 40 + i * w, y, { width: w - 4, height: 12, ellipsis: true }));
      doc.y = y + 14;
    };
    rowOut(t.columns.map((c) => c.label), true);
    for (const row of t.rows) rowOut(t.columns.map((c) => row[c.key]));
  }
  doc.moveDown(); doc.fontSize(8).fillColor('#B42318'); footer.forEach((f) => doc.text(f, 40));
  doc.end();
  return { buffer: await done, contentType: 'application/pdf', filename: `${base}.pdf` };
}

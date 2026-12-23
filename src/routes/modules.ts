import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../database';
import { ah, ok, paged, paging, parse } from '../lib/http';
import { requirePermission } from '../lib/permissions';
import { requireAuth } from '../middleware/auth';
import * as geo from '../services/geography.service';
import * as hh from '../services/household.service';
import * as person from '../services/person.service';
import * as review from '../services/review.service';
import * as reports from '../services/report.service';
import * as staff from '../services/staff.service';
import * as stats from '../services/stats.service';
import { AppError } from '../lib/errors';
import { auditMaster } from '../services/audit';

const r = Router();
const A = requireAuth;
const id = (req: { params: Record<string, string> }, k = 'id') => parse(z.string().uuid(), req.params[k]);
const lang = (q: unknown) => (q === 'ha' ? 'ha' : 'en') as reports.Lang;

/* geography (Module 04) */
r.get('/geography/states', A, requirePermission('geography.read'), ah(async (req, res) => ok(res, await geo.listStates(req.user!))));
r.get('/geography/states/:id/lgas', A, requirePermission('geography.read'), ah(async (req, res) => ok(res, await geo.listLgas(req.user!, id(req)))));
r.get('/geography/lgas/:id/wards', A, requirePermission('geography.read'), ah(async (req, res) => ok(res, await geo.listWards(req.user!, id(req)))));
r.get('/geography/wards/:id/areas', A, requirePermission('geography.read'), ah(async (req, res) => ok(res, await geo.listAreas(req.user!, id(req)))));
r.post('/geography/lgas', A, requirePermission('geography.manage'), ah(async (req, res) => ok(res, await geo.createLga(req.user!, parse(geo.createLgaSchema, req.body)), 'Created', 201)));
r.post('/geography/wards', A, requirePermission('geography.manage'), ah(async (req, res) => ok(res, await geo.createWard(req.user!, parse(geo.createWardSchema, req.body)), 'Created', 201)));
r.post('/geography/areas', A, requirePermission('geography.manage'), ah(async (req, res) => ok(res, await geo.createArea(req.user!, parse(geo.createAreaSchema, req.body)), 'Created', 201)));
r.post('/geography/import', A, requirePermission('geography.manage'), ah(async (req, res) => {
  const out = await geo.importGeography(req.user!, parse(geo.importSchema, req.body));
  await auditMaster(req, { actorUserId: req.user!.id, action: 'GEOGRAPHY_IMPORTED', entityType: 'State', stateId: req.body.stateId, metadata: out });
  ok(res, out, 'Import complete');
}));

/* staff and assignments (Module 09 / 04) */
r.get('/staff', A, requirePermission('staff.read'), ah(async (req, res) => {
  const { page, pageSize, offset } = paging(req.query);
  const q = req.query as Record<string, string>;
  const out = await staff.listStaff(req.user!, { search: q.search, role: q.role, status: q.status, offset, pageSize });
  ok(res, paged(out.items, out.total, page, pageSize));
}));
r.post('/staff', A, requirePermission('staff.manage'), ah(async (req, res) => ok(res, await staff.createStaff(req.user!, parse(staff.createStaffSchema, req.body), req), 'Staff account created', 201)));
r.get('/staff/:id', A, requirePermission('staff.read'), ah(async (req, res) => ok(res, await staff.getStaff(req.user!, id(req)))));
r.patch('/staff/:id', A, requirePermission('staff.manage'), ah(async (req, res) => ok(res, await staff.updateStaff(req.user!, id(req), parse(staff.updateStaffSchema, req.body), req))));
r.post('/staff/:id/disable', A, requirePermission('staff.manage'), ah(async (req, res) => ok(res, await staff.setStatus(req.user!, id(req), 'DISABLED', parse(staff.reauthSchema, req.body), req))));
r.post('/staff/:id/enable', A, requirePermission('staff.manage'), ah(async (req, res) => ok(res, await staff.setStatus(req.user!, id(req), 'ACTIVE', parse(staff.reauthSchema, req.body), req))));
r.post('/staff/:id/reset-password', A, requirePermission('staff.manage'), ah(async (req, res) => ok(res, await staff.resetPassword(req.user!, id(req), parse(staff.reauthSchema, req.body), req))));
r.get('/staff/:id/assignments', A, requirePermission('staff.read'), ah(async (req, res) => ok(res, await staff.assignmentHistory(req.user!, id(req)))));
const assignBody = z.object({ userId: z.string().uuid(), stateId: z.string().uuid().optional(), lgaId: z.string().uuid().optional(), wardId: z.string().uuid().optional(), enumerationAreaId: z.string().uuid().optional(), confirmPassword: z.string().min(1), mfaCode: z.string().regex(/^\d{6}$/).optional() });
r.post('/assignments', A, requirePermission('staff.manage'), ah(async (req, res) => {
  const b = parse(assignBody, req.body); const { reauthenticate } = await import('../services/auth.service');
  await reauthenticate(req.user!, b.confirmPassword, b.mfaCode);
  await staff.reassign(req.user!, b.userId, b, req);
  ok(res, await staff.getStaff(req.user!, b.userId), 'Assignment updated', 201);
}));
r.patch('/assignments/:id', A, requirePermission('staff.manage'), ah(async (req, res) => {
  const b = parse(z.object({ status: z.literal('ENDED'), confirmPassword: z.string().min(1), mfaCode: z.string().regex(/^\d{6}$/).optional() }), req.body);
  const { reauthenticate } = await import('../services/auth.service');
  await reauthenticate(req.user!, b.confirmPassword, b.mfaCode);
  const a = (await getDb().query<{ userId: string }>('SELECT user_id FROM user_assignment WHERE id = ?', [id(req)]))[0];
  if (!a) throw new AppError(404, 'NOT_FOUND', 'Assignment not found');
  await staff.getStaff(req.user!, a.userId);
  await getDb().exec("UPDATE user_assignment SET status = 'ENDED', ends_at = now() WHERE id = ? AND status = 'ACTIVE'", [id(req)]);
  await getDb().exec('UPDATE app_user SET token_version = token_version + 1 WHERE id = ?', [a.userId]);
  await auditMaster(req, { actorUserId: req.user!.id, action: 'ASSIGNMENT_ENDED', entityType: 'UserAssignment', entityId: id(req) });
  ok(res, {}, 'Assignment ended');
}));

/* registration (Modules 06, 07) */
r.post('/households', A, requirePermission('household.write'), ah(async (req, res) => ok(res, await hh.createHousehold(req.user!, parse(hh.createHouseholdSchema, req.body)), 'Created', 201)));
r.get('/households', A, requirePermission('household.read'), ah(async (req, res) => {
  const { page, pageSize, offset } = paging(req.query); const q = req.query as Record<string, string>;
  const out = await hh.listHouseholds(req.user!, { status: q.status, search: q.search, offset, pageSize });
  ok(res, paged(out.items, out.total, page, pageSize));
}));
r.get('/households/:id', A, requirePermission('household.read'), ah(async (req, res) => ok(res, await hh.getHousehold(req.user!, id(req)))));
r.patch('/households/:id', A, requirePermission('household.write'), ah(async (req, res) => ok(res, await hh.patchHousehold(req.user!, id(req), parse(hh.patchHouseholdSchema, req.body)))));
r.post('/households/:id/submit', A, requirePermission('household.write'), ah(async (req, res) => ok(res, await hh.submitHousehold(req.user!, id(req)), 'Submitted for review')));
r.post('/households/:id/persons', A, requirePermission('household.write'), ah(async (req, res) => ok(res, await person.createPerson(req.user!, id(req), parse(person.personSchema, req.body)), 'Created', 201)));
r.get('/households/:id/persons', A, requirePermission('household.read'), ah(async (req, res) => ok(res, await person.listPersons(req.user!, id(req)))));
r.get('/persons/:id', A, requirePermission('household.read'), ah(async (req, res) => ok(res, await person.getPerson(req.user!, id(req)))));
r.patch('/persons/:id', A, requirePermission('household.write'), ah(async (req, res) => ok(res, await person.patchPerson(req.user!, id(req), parse(person.patchPersonSchema, req.body)))));

/* verification (Module 08) */
r.get('/reviews', A, requirePermission('review.read'), ah(async (req, res) => {
  const { page, pageSize, offset } = paging(req.query);
  const out = await review.listReviews(req.user!, { status: (req.query as Record<string, string>).status, offset, pageSize });
  ok(res, { ...paged(out.items, out.total, page, pageSize), counts: out.counts });
}));
r.get('/reviews/:id', A, requirePermission('review.read'), ah(async (req, res) => ok(res, await review.getReview(req.user!, id(req)))));
r.post('/reviews/:id/decision', A, requirePermission('review.decide'), ah(async (req, res) => ok(res, await review.decide(req.user!, id(req), parse(review.decisionSchema, req.body)), 'Decision recorded')));

/* dashboards (Module 05) */
r.get('/dashboards/national', A, requirePermission('dashboard.national'), ah(async (_req, res) => ok(res, await stats.nationalDashboard())));
r.get('/dashboards/state', A, requirePermission('dashboard.state'), ah(async (req, res) => ok(res, await stats.stateDashboard(req.user!))));
r.get('/dashboards/lga', A, requirePermission('dashboard.lga'), ah(async (req, res) => ok(res, await stats.lgaDashboard(req.user!))));
r.get('/dashboards/ward', A, requirePermission('dashboard.ward'), ah(async (req, res) => ok(res, await stats.wardDashboard(req.user!))));
r.get('/dashboards/enumerator', A, requirePermission('dashboard.enumerator'), ah(async (req, res) => ok(res, await stats.enumeratorDashboard(req.user!))));

/* reports (Module 10) */
for (const name of ['summary', 'geography', 'demographics', 'verification']) {
  r.get(`/reports/${name}`, A, requirePermission('report.read'), ah(async (req, res) => ok(res, await reports.buildReport(req.user!, name, lang(req.query.lang), req.query.status))));
}
r.post('/reports/export', A, requirePermission('report.read'), ah(async (req, res) => {
  const b = parse(z.object({ report: z.enum(['summary', 'geography', 'demographics', 'verification']), format: z.enum(['csv', 'xlsx', 'pdf']), lang: z.enum(['en', 'ha']).default('en'), status: z.string().optional() }), req.body);
  const rep = await reports.buildReport(req.user!, b.report, b.lang, b.status); // same role-scoped data as the screen, nothing more
  const f = await reports.exportReport(req.user!, rep, b.format, b.lang);
  await auditMaster(req, { actorUserId: req.user!.id, action: 'REPORT_EXPORTED', entityType: 'Report', metadata: { report: b.report, format: b.format } });
  res.setHeader('Content-Type', f.contentType); res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`); res.send(f.buffer);
}));

export default r;

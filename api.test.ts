import bcrypt from 'bcryptjs';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';

let app: import('express').Express;
const H = { 'X-NPCMS-Client': 'web' };

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.COOKIE_SAMESITE = 'lax'; // secure cookies are not resent over plain http in tests
  process.env.JWT_SECRET = 'x'.repeat(40);
  process.env.FRONTEND_ORIGINS = 'http://localhost:5173';
  process.env.BOOTSTRAP_ADMIN_EMAIL = 'admin@test.local';
  process.env.BOOTSTRAP_ADMIN_PASSWORD_HASH = bcrypt.hashSync('CorrectHorse-Battery-9', 4);
  app = (await import('../src/app')).createApp();
});

describe('NPCMS backend', () => {
  it('health works', async () => {
    const r = await request(app).get('/api/v1/health');
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
  });
  it('rejects wrong password', async () => {
    const r = await request(app).post('/api/v1/auth/login').set(H).send({ identifier: 'admin@test.local', password: 'nope' });
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('INVALID_CREDENTIALS');
  });
  it('rejects login without client header', async () => {
    const r = await request(app).post('/api/v1/auth/login').send({ identifier: 'admin@test.local', password: 'x' });
    expect(r.status).toBe(403);
  });
  it('logs in, sets httpOnly cookie, and /me works', async () => {
    const agent = request.agent(app);
    const r = await agent.post('/api/v1/auth/login').set(H).send({ identifier: 'ADMIN@test.local', password: 'CorrectHorse-Battery-9' });
    expect(r.status).toBe(200);
    expect(r.body.data.dashboardRoute).toBe('/dashboard/national');
    expect(String(r.headers['set-cookie'])).toContain('HttpOnly');
    const me = await agent.get('/api/v1/auth/me');
    expect(me.body.data.user.role).toBe('SUPER_ADMIN');
    expect(JSON.stringify(me.body)).not.toContain('Hash');
  });
  it('/me requires auth', async () => {
    const r = await request(app).get('/api/v1/auth/me');
    expect(r.status).toBe(401);
  });
});

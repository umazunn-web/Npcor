import request from 'supertest';
import { describe, expect, it } from 'vitest';

const PW = process.env.NPCMS_INITIAL_PASSWORD; // never stored in the repository
describe.skipIf(!PW)('default initial admin (no env vars)', () => {
  it('signs in with the built-in account', async () => {
    for (const k of ['JWT_SECRET','FRONTEND_ORIGINS','BOOTSTRAP_ADMIN_EMAIL','BOOTSTRAP_ADMIN_PASSWORD_HASH']) delete process.env[k];
    process.env.NODE_ENV = 'test';
    const app = (await import('../src/app')).createApp();
    const r = await request(app).post('/api/v1/auth/login').set('X-NPCMS-Client', 'web')
      .send({ identifier: 'zunnurain224@gmail.com', password: PW! });
    expect(r.status).toBe(200);
    expect(r.body.data.user.role).toBe('SUPER_ADMIN');
    const bad = await request(app).post('/api/v1/auth/login').set('X-NPCMS-Client', 'web')
      .send({ identifier: 'zunnurain224@gmail.com', password: 'wrong' });
    expect(bad.status).toBe(401);
  });
});

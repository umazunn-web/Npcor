import { describe, expect, it } from 'vitest';
import { numberPlaceholders, poolConfig } from '../src/database/pg';
import { decryptSecret, encryptSecret } from '../src/lib/secretBox';
import { nextRegistrationNumber } from '../src/lib/counter';
import { Db } from '../src/database/types';

describe('database helpers', () => {
  it('numbers placeholders and ignores question marks inside quotes', () => {
    expect(numberPlaceholders("SELECT * FROM t WHERE a = ? AND b = '?' AND c = ?")).toBe("SELECT * FROM t WHERE a = $1 AND b = '?' AND c = $2");
  });
  it('removes sslmode from the URL and verifies certificates by default', () => {
    const c = poolConfig('postgres://u:p@host.example.com:5432/postgres?sslmode=require', {}, 5);
    expect(c.connectionString).not.toContain('sslmode'); expect(c.ssl).toEqual({ rejectUnauthorized: true });
    expect(poolConfig('postgres://u:p@host.example.com/db', { strict: false }, 5).ssl).toEqual({ rejectUnauthorized: false });
    expect(poolConfig('postgres://u:p@localhost/db', {}, 5).ssl).toBe(false);
  });
  it('encrypts secrets, detects tampering', () => {
    const k = 'ab'.repeat(32); const a = encryptSecret('x', k);
    expect(decryptSecret(a, k)).toBe('x'); expect(() => decryptSecret(a.slice(0, -2) + 'AA', k)).toThrow(); expect(() => decryptSecret(a, 'cd'.repeat(32))).toThrow();
  });
  it('builds registration numbers in the ORG/PREFIX/YEAR/000001 format', async () => {
    const db = { query: async () => [{ value: 7 }] } as unknown as Db;
    expect(await nextRegistrationNumber(db, 'NPC', 'ENM', 2026)).toBe('NPC/ENM/2026/000007');
  });
});

import { Db } from '../database/types';
/** Atomic, gap-tolerant counter (safe under concurrency). */
export async function nextCounter(db: Db, name: string): Promise<number> {
  const r = await db.query<{ value: number }>('INSERT INTO counter (name, value) VALUES (?, 1) ON CONFLICT (name) DO UPDATE SET value = counter.value + 1 RETURNING value', [name]);
  return Number(r[0].value);
}
/** Registration number in the Lawyers-Association format: ORG/PREFIX/YEAR/000001 (one counter per prefix and year). */
export async function nextRegistrationNumber(db: Db, orgCode: string, prefix: string, year = new Date().getFullYear()): Promise<string> {
  const n = await nextCounter(db, `reg:${prefix}:${year}`);
  return `${orgCode}/${prefix}/${year}/${String(n).padStart(6, '0')}`;
}

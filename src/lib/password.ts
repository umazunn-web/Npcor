import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { env } from '../config/env';
import { AppError } from './errors';

export const hashPassword = (pw: string) => bcrypt.hash(pw, env.BCRYPT_COST);
export const verifyPassword = (pw: string, hash: string) => bcrypt.compare(pw, hash);

export function assertStrongPassword(pw: string, email?: string) {
  const problems: string[] = [];
  if (pw.length < 10) problems.push('at least 10 characters');
  if (pw.length > 128) problems.push('at most 128 characters');
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) problems.push('letters and numbers');
  if (email && pw.toLowerCase().includes(email.split('@')[0].toLowerCase()) && email.split('@')[0].length >= 4) problems.push('must not contain your email name');
  if (problems.length) throw new AppError(400, 'WEAK_PASSWORD', 'Password is too weak', problems.map((p) => ({ message: p })));
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
export function generateTemporaryPassword(): string {
  for (;;) {
    const pw = Array.from(crypto.randomBytes(12), (b) => ALPHABET[b % ALPHABET.length]).join('');
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw) && /\d/.test(pw)) return pw;
  }
}

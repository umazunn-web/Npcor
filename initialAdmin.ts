// First Super Admin (National level). Only a bcrypt HASH is stored here, never the plain password.
// Override on the server with BOOTSTRAP_ADMIN_EMAIL / BOOTSTRAP_ADMIN_NAME / BOOTSTRAP_ADMIN_PASSWORD_HASH,
// or with GM_EMAIL + GM_PASSWORD (same names as the Lawyers Association app).
export const INITIAL_ADMIN = {
  email: 'zunnurain224@gmail.com',
  fullName: 'Super Administrator',
  passwordHash: '$2a$12$tAndz09IcVNfoMA2tQG2PuXdR9KVwNaw/X2KfE0xDv7DqGMfmyHJG',
};

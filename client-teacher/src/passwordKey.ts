// The password never leaves the browser: the server gets a key derived from it (WebCrypto).
//
//   password ──PBKDF2──▶ master secret ──HKDF──▶ auth key: goes to the server instead of the password
//
// Anyone holding the auth key's hash could guess the password instead: that's why the slow
// PBKDF2 and the password checks (passwordStrength.ts) matter.

/** Changing any of it means a new login scheme: the server can only tell the auth key apart by comparing */
const PBKDF2_ITERATIONS = 1_000_000;
const SCHEME = 'co-learn/v1';

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');

export async function deriveAuthKey(email: string, password: string): Promise<string> {
  const material = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const salt = enc.encode(`${SCHEME}/${email.trim().toLowerCase()}`);
  const master = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS }, material, 256);
  const hkdf = await crypto.subtle.importKey('raw', master, 'HKDF', false, ['deriveBits']);
  const params = { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode(`${SCHEME}/auth`) };
  return hex(await crypto.subtle.deriveBits(params, hkdf, 256));
}

// Logging in: the password stays in the browser; the server gets a key derived from it.
import { deriveAuthKey } from './passwordKey';

export interface Teacher {
  id: number;
  email: string;
  name: string;
}

export type LoginResult =
  | { ok: true; teacher: Teacher; token: string }
  | { ok: false; error: 'wrong' | 'tooMany' }
  | { ok: false; error: 'terms' }; // the agreement (this edition) isn't accepted yet: tick it and log in again

/** acceptTerms: the edition of the agreement the teacher has just ticked, if the form shows the checkbox */
export async function logIn(email: string, password: string, acceptTerms?: string): Promise<LoginResult> {
  const authKey = await deriveAuthKey(email, password);
  const post = (extra: object) => fetch(`${import.meta.env.VITE_API_URL}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), authKey, acceptTerms, ...extra }),
  });
  let res = await post({});
  // an account made before this scheme: the password goes to the server once, to replace its hash
  if (res.status === 428) res = await post({ password });
  if (res.status === 429) return { ok: false, error: 'tooMany' };
  if (res.status === 409) return { ok: false, error: 'terms' };
  if (!res.ok) return { ok: false, error: 'wrong' };
  const { teacher, token } = await res.json();
  return { ok: true, teacher, token };
}

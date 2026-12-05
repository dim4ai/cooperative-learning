// The teacher's journal, in two halves:
//   on the server — numbers only: class 3, student 5 sits at g1r0c1, these are the student's browsers.
//     It follows the teacher from computer to computer and keeps the seating;
//   here, in this browser — the names for those numbers. They never go to the server;
//     a file of them carries them to another computer, with the teacher's name and photo for students.
// Without the names the journal still works: classes and students show by number.
import { useSyncExternalStore } from 'react';
import { deriveAuthKey } from './passwordKey';
import { adoptTeacherProfile, getTeacherProfile } from './teacherProfile';

export interface JournalStudent {
  id: string;
  n?: number;        // the number on the server; set on the first save
  name: string;      // as the teacher writes it; only in this browser and the teacher's file
  uuids: string[];   // profiles in students' browsers (a new one appears if a browser was cleaned)
  seat: string | null;
}
export interface JournalClass {
  id: string;
  n?: number;
  name: string;
  capacity: number; // 0 — seating wasn't saved yet
  students: JournalStudent[];
  lastCode?: string; // the class comes in by the same code from lesson to lesson
}
export interface JournalData {
  classes: JournalClass[];
}

export type JournalStatus =
  | 'loading'
  | 'open'
  | 'unavailable'; // no connection, or the server has no journal table

export class WrongPassword extends Error {}
export class JournalConflict extends Error {}
export class WrongCode extends Error {}          // the code from the letter
export class TooManyAttempts extends Error {}
export class BadNamesFile extends Error {}

const API = import.meta.env.VITE_API_URL;

interface State {
  status: JournalStatus;
  data: JournalData | null;
  saveError: string;
  namesUnsaved: boolean;   // names changed since the file was last saved
  namesMissing: number;    // classes and students known by number only on this computer
}

let state: State = { status: 'loading', data: null, saveError: '', namesUnsaved: false, namesMissing: 0 };
const listeners = new Set<() => void>();
function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach(l => l());
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function useJournal(): State {
  return useSyncExternalStore(subscribe, () => state);
}

// ---------- the server's half: numbers ----------

interface ServerStudent { id: string; n: number; uuids: string[]; seat: string | null }
interface ServerClass { id: string; n: number; capacity: number; lastCode?: string; students: ServerStudent[] }
interface ServerJournal { v: 2; classes: ServerClass[] }

let token = '';
let teacherId = 0;
let version = 0;
let serverJson = '';

function request(path: string, method = 'GET', body?: unknown) {
  return fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
}

function parseServer(data: string | undefined): ServerJournal {
  try {
    const d = data ? JSON.parse(data) : null;
    if (d?.v === 2 && Array.isArray(d.classes)) return d;
  } catch { /* an old or broken record: start over */ }
  return { v: 2, classes: [] };
}

// ---------- this browser's half: names ----------

interface Names {
  classes: Record<string, string>;
  students: Record<string, string>;
}

const namesKey = () => `journalNames:${teacherId}`;
const unsavedKey = () => `journalNamesUnsaved:${teacherId}`;
const EMPTY_NAMES: Names = { classes: {}, students: {} };

function cleanNames(v: unknown): Names | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const map = (m: unknown): Record<string, string> | null => {
    if (typeof m !== 'object' || m === null || Array.isArray(m)) return null;
    const out: Record<string, string> = {};
    for (const [k, name] of Object.entries(m)) if (typeof name === 'string' && name.trim()) out[k] = name.slice(0, 200);
    return out;
  };
  const classes = map(o.classes);
  const students = map(o.students);
  if (!classes || !students) return null;
  return { classes, students };
}

function loadNames(): Names {
  try {
    return cleanNames(JSON.parse(localStorage.getItem(namesKey()) ?? 'null')) ?? EMPTY_NAMES;
  } catch {
    return EMPTY_NAMES;
  }
}

function storeNames(names: Names, unsaved: boolean) {
  try {
    localStorage.setItem(namesKey(), JSON.stringify(names));
    if (unsaved) localStorage.setItem(unsavedKey(), '1'); else localStorage.removeItem(unsavedKey());
  } catch { /* private mode or full: stays for this tab */ }
}

let names: Names = EMPTY_NAMES;

export const classFallback = (n?: number) => n ? `Класс №${n}` : 'Класс';
export const studentFallback = (n?: number) => n ? `Ученик №${n}` : 'Ученик';

function join(server: ServerJournal, nm: Names): JournalData {
  return {
    classes: server.classes.map(c => ({
      ...c,
      name: nm.classes[c.id] ?? classFallback(c.n),
      students: c.students.map(s => ({ ...s, name: nm.students[s.id] ?? studentFallback(s.n) })),
    })),
  };
}

function missingIn(server: ServerJournal, nm: Names): number {
  let n = 0;
  for (const c of server.classes) {
    if (!nm.classes[c.id]) n++;
    for (const s of c.students) if (!nm.students[s.id]) n++;
  }
  return n;
}

/** The journal as the screens see it → the numbers for the server and the names for here */
function split(data: JournalData): { server: ServerJournal; names: Names } {
  const nm: Names = { classes: {}, students: {} };
  let nextClass = Math.max(0, ...data.classes.map(c => c.n ?? 0)) + 1;
  const classes = data.classes.map(c => {
    const n = c.n ?? nextClass++;
    const name = c.name.trim();
    if (name && name !== classFallback(n)) nm.classes[c.id] = name;
    let nextStudent = Math.max(0, ...c.students.map(s => s.n ?? 0)) + 1;
    const students = c.students.map(s => {
      const sn = s.n ?? nextStudent++;
      const sname = s.name.trim();
      if (sname && sname !== studentFallback(sn)) nm.students[s.id] = sname;
      return { id: s.id, n: sn, uuids: s.uuids, seat: s.seat };
    });
    return { id: c.id, n, capacity: c.capacity, ...(c.lastCode ? { lastCode: c.lastCode } : {}), students };
  });
  return { server: { v: 2, classes }, names: nm };
}

function mergeNames(base: Names, next: Names): Names {
  return {
    classes: { ...base.classes, ...next.classes },
    students: { ...base.students, ...next.students },
  };
}

function prune(nm: Names, server: ServerJournal): Names {
  const classIds = new Set(server.classes.map(c => c.id));
  const studentIds = new Set(server.classes.flatMap(c => c.students.map(s => s.id)));
  return {
    classes: Object.fromEntries(Object.entries(nm.classes).filter(([id]) => classIds.has(id))),
    students: Object.fromEntries(Object.entries(nm.students).filter(([id]) => studentIds.has(id))),
  };
}

function show(server: ServerJournal) {
  set({
    status: 'open',
    data: join(server, names),
    namesMissing: missingIn(server, names),
    namesUnsaved: (() => { try { return !!localStorage.getItem(unsavedKey()); } catch { return false; } })(),
  });
}

export async function loadJournal(sessionToken: string, teacher: number) {
  token = sessionToken;
  teacherId = teacher;
  names = loadNames();
  try {
    const res = await request('/journal');
    if (!res.ok) { set({ status: 'unavailable' }); return; }
    const { journal } = await res.json() as { journal: { version: number; data: string } | null };
    version = journal?.version ?? 0;
    const server = parseServer(journal?.data);
    serverJson = journal ? JSON.stringify(server) : '';
    show(server);
  } catch {
    set({ status: 'unavailable' });
  }
}

/** On logout: out of memory; the names stay on this computer unless the teacher removes them */
export function forgetJournal() {
  token = '';
  teacherId = 0;
  version = 0;
  serverJson = '';
  names = EMPTY_NAMES;
  set({ status: 'loading', data: null, saveError: '', namesUnsaved: false, namesMissing: 0 });
}

async function put(baseVersion: number, json: string) {
  const res = await request('/journal', 'PUT', { version: baseVersion, data: json });
  if (res.status === 409) throw new JournalConflict();
  if (!res.ok) throw new Error(`journal save: ${res.status}`);
  version = (await res.json()).version;
  serverJson = json;
}

// Saves go one at a time: each is made from the version the previous one produced
let queue: Promise<void> = Promise.resolve();

export function updateJournal(change: (data: JournalData) => JournalData) {
  if (state.status !== 'open' || !state.data) return;
  const { server, names: fresh } = split(change(state.data));
  // names of deleted classes and students leave this computer with them
  const nextNames = prune(mergeNames(names, fresh), server);
  if (JSON.stringify(nextNames) !== JSON.stringify(names)) {
    names = nextNames;
    storeNames(names, true);
    set({ namesUnsaved: true });
  }
  set({ data: join(server, names), namesMissing: missingIn(server, names) });
  const json = JSON.stringify(server);
  const owner = teacherId;
  queue = queue.then(async () => {
    if (teacherId !== owner || json === serverJson) return; // logged out, or nothing new for the server
    try {
      await put(version, json);
      if (state.saveError) set({ saveError: '' });
    } catch (e) {
      set({ saveError: e instanceof JournalConflict
        ? 'Журнал изменён в другом окне. Обновите страницу, эти изменения не сохранились'
        : 'Не удалось сохранить журнал. Изменения сохранятся со следующим действием' });
    }
  });
}

// ---------- the names file ----------

const FILE_KIND = 'co-learn: имена к журналу';

/** Everything this computer knows, for the teacher to keep */
export function exportNames() {
  const server = state.data ? split(state.data).server : { v: 2 as const, classes: [] };
  const kept = prune(names, server);
  const file = {
    kind: FILE_KIND,
    saved: new Date().toISOString(),
    note: 'Имена учеников и классов к журналу на co-learn.ru. На сайте они хранятся только номерами. Храните файл у себя и не пересылайте.',
    ...kept,
    profile: getTeacherProfile(),
  };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
  a.download = `co-learn-имена-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  storeNames(names, false);
  set({ namesUnsaved: false });
}

/** Names from a file join these: for the same class or student the file's name wins */
export async function importNames(file: File): Promise<number> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    throw new BadNamesFile();
  }
  const got = (parsed as { kind?: unknown })?.kind === FILE_KIND ? cleanNames(parsed) : null;
  if (!got) throw new BadNamesFile();
  const { profile } = parsed as { profile?: unknown };
  if (profile && typeof profile === 'object') adoptTeacherProfile(profile);
  const server = state.data ? split(state.data).server : { v: 2 as const, classes: [] };
  const before = missingIn(server, names);
  names = mergeNames(names, got);
  storeNames(names, false);
  show(server);
  set({ namesUnsaved: false });
  return before - missingIn(server, names);
}

/** For a shared computer: the names leave this browser (the numbers stay on the server) */
export function removeNamesHere() {
  try {
    localStorage.removeItem(namesKey());
    localStorage.removeItem(unsavedKey());
  } catch { /* nothing kept anyway */ }
  names = EMPTY_NAMES;
  if (state.data) show(split(state.data).server);
}

/** Seat plan for the server: only who sits where, without names */
export function seatPlanOf(cls: JournalClass): { capacity?: number; seats: Record<string, string> } {
  const seats: Record<string, string> = {};
  for (const s of cls.students) if (s.seat) for (const u of s.uuids) seats[u] = s.seat;
  return { capacity: cls.capacity || undefined, seats };
}

export function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), x => x.toString(16).padStart(2, '0')).join('');
}

// ---------- password ----------

export async function changePassword(email: string, current: string, next: string) {
  const authKey = await deriveAuthKey(email, current);
  const newAuthKey = await deriveAuthKey(email, next);
  const res = await request('/password', 'POST', { authKey, newAuthKey });
  if (res.status === 401) throw new WrongPassword();
  if (res.status === 429) throw new TooManyAttempts();
  if (!res.ok) throw new Error(`password change: ${res.status}`);
}

// Forgotten password: no session here, the teacher proves the mailbox by a code from a letter.
// The journal isn't tied to the password, so nothing of it is lost.

async function post(path: string, body: unknown): Promise<Response> {
  const res = await fetch(`${API}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (res.status === 429) throw new TooManyAttempts();
  return res;
}

export async function requestPasswordReset(email: string) {
  const res = await post('/password/forgot', { email: email.trim() });
  if (!res.ok) throw new Error(`password forgot: ${res.status}`);
}

export async function checkResetCode(email: string, code: string) {
  const res = await post('/password/reset/check', { email: email.trim(), code });
  if (res.status === 401) throw new WrongCode();
  if (!res.ok) throw new Error(`reset check: ${res.status}`);
}

export async function resetPassword(email: string, code: string, password: string) {
  const newAuthKey = await deriveAuthKey(email, password);
  const res = await post('/password/reset', { email: email.trim(), code, newAuthKey });
  if (res.status === 401) throw new WrongCode();
  if (!res.ok) throw new Error(`password reset: ${res.status}`);
}

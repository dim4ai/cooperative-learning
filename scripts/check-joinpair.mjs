// joinPair: a teacher gets a LiveKit token only for rooms of their own lesson where its students are.
// Usage: node scripts/check-joinpair.mjs <api base>   (dev: http://127.0.0.1:13113)
import { createRequire } from 'module'
const { io } = createRequire(new URL('../client-teacher/', import.meta.url))('socket.io-client')
const API = process.argv[2] ?? 'http://127.0.0.1:13113'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const j = async (path, opt = {}) => { const r = await fetch(API + path, { ...opt, headers: { 'content-type': 'application/json', ...(opt.headers ?? {}) } }); return { status: r.status, body: await r.json().catch(() => ({})) } }

async function demoLesson(ip) {
  const { body: { slots } } = await j('/demo/slots')
  const slot = slots.find((s) => s.teacher)
  const b = await j('/demo/bookings', { method: 'POST', body: JSON.stringify({ startsAt: slot.startsAt, videoMode: 'teacher' }), headers: { 'x-forwarded-for': ip } })
  if (!b.body.token) throw new Error('booking ' + b.status + ' ' + JSON.stringify(b.body))
  const auth = { authorization: 'Bearer ' + b.body.token }
  const e = await j('/demo/bookings/mine/enter', { method: 'POST', headers: auth })
  if (!e.body.code) throw new Error('enter ' + e.status + ' ' + JSON.stringify(e.body))
  return { code: e.body.code, token: e.body.token, cancel: () => j('/demo/bookings/mine', { method: 'DELETE', headers: auth }) }
}
const connect = (auth) => new Promise((res, rej) => {
  const s = io(API, { auth, transports: ['websocket'] })
  s.livekit = []; s.on('livekit', (m) => s.livekit.push(m.room))
  s.on('connect', () => res(s)); s.on('connect_error', rej)
})

const A = await demoLesson('10.99.0.1'), B = await demoLesson('10.99.0.2')
const tA = await connect({ name: 'Учитель А', role: 'teacher', lessonId: A.code, token: A.token })
const tB = await connect({ name: 'Учитель Б', role: 'teacher', lessonId: B.code, token: B.token })
const sA = await connect({ name: 'Ученик', role: 'student', lessonId: A.code, uuid: crypto.randomUUID() })
const sB = await connect({ name: 'Ученица', role: 'student', lessonId: B.code, uuid: crypto.randomUUID() })
await wait(2500)
const roomA = sA.livekit.at(-1), roomB = sB.livekit.at(-1)
console.log('student rooms:', roomA, '|', roomB)

const tryJoin = async (label, room, quiet, expect) => {
  const n = tA.livekit.length; tA.emit('joinPair', { room, quiet }); await wait(1200)
  const got = tA.livekit.length > n
  console.log((got === expect ? 'ok  ' : 'FAIL') + ' ' + label + ': ' + (got ? 'token for ' + tA.livekit.at(-1) : 'refused'))
  return got === expect
}
const results = [
  await tryJoin('own student room, quiet', roomA, true, true),
  await tryJoin('other lesson student room, quiet', roomB, true, false),
  await tryJoin('other lesson class-cams', `${B.code}:class-cams`, true, false),
  await tryJoin('own lesson room nobody is in', `${A.code}:fours-9`, true, false),
  await tryJoin('not a string', { x: 1 }, true, false),
]
for (const s of [tA, tB, sA, sB]) s.close()
await A.cancel(); await B.cancel()
console.log(results.every(Boolean) ? 'ALL OK' : 'SOME FAILED')
process.exit(0)

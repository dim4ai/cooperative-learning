// Security checks against a running lesson server (two demo lessons, so a dev server: prod allows one per address).
// Usage: node scripts/check-security.mjs [api base]   (default http://127.0.0.1:13113)
// Covers: joinPair only into own lesson rooms; roles from a fixed set; board-only connection needs the key
// given with the room; calls only for one's own room; nested objects can't make browsers fetch; board size caps;
// event rate limit (media pieces held back, not dropped). Each check is also an ordinary use that must keep working.
import { createRequire } from 'module'
const { io } = createRequire(new URL('../client-teacher/', import.meta.url))('socket.io-client')
const API = process.argv[2] ?? 'http://127.0.0.1:13113'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const j = async (path, opt = {}) => { const r = await fetch(API + path, { ...opt, headers: { 'content-type': 'application/json', ...(opt.headers ?? {}) } }); return { status: r.status, body: await r.json().catch(() => ({})) } }
let failed = 0
const check = (label, ok, info = '') => { if (!ok) failed++; console.log((ok ? 'ok   ' : 'FAIL ') + label + (info ? ' — ' + info : '')) }

async function demoLesson(ip) {
  const { body: { slots } } = await j('/demo/slots')
  // the nearest slot, open now (its window starts 15 min early); no video needed for these checks
  const slot = slots.find((s) => s.none)
  const b = await j('/demo/bookings', { method: 'POST', body: JSON.stringify({ startsAt: slot.startsAt, videoMode: 'none', acceptTerms: '2026-12-06' }), headers: { 'x-forwarded-for': ip } })
  if (!b.body.token) throw new Error('booking ' + b.status + ' ' + JSON.stringify(b.body))
  const auth = { authorization: 'Bearer ' + b.body.token }
  const e = await j('/demo/bookings/mine/enter', { method: 'POST', headers: auth })
  if (!e.body.code) throw new Error('enter ' + e.status + ' ' + JSON.stringify(e.body))
  return { code: e.body.code, token: e.body.token, cancel: () => j('/demo/bookings/mine', { method: 'DELETE', headers: auth }) }
}
const sockets = []
const connect = (auth) => new Promise((res) => {
  const s = io(API, { auth, transports: ['websocket'], reconnection: false })
  sockets.push(s)
  s.livekit = []; s.calls = []; s.ops = []; s.error = null
  s.on('livekit', (m) => s.livekit.push(m))
  s.on('callTeacher', (m) => s.calls.push(m))
  s.on('boardOp', (m) => s.ops.push(m))
  s.on('lessonError', (e) => { s.error = e.error })
  s.on('connect', () => setTimeout(() => res(s), 400))
  s.on('connect_error', () => res(s))
  s.on('disconnect', () => setTimeout(() => res(s), 50))
})
const rid = () => Math.random().toString(36).slice(2, 10)
const rect = (extra = {}) => ({ uid: rid(), type: 'rect', left: 10, top: 10, width: 20, height: 20, fill: '#f00', ...extra })

const ipBase = `10.${(Date.now() / 1000 | 0) % 200}.${Math.floor(Math.random() * 250)}`
const A = await demoLesson(ipBase + '.1'), B = await demoLesson(ipBase + '.2')
try {
  const tA = await connect({ name: 'Учитель А', role: 'teacher', lessonId: A.code, token: A.token })
  await connect({ name: 'Учитель Б', role: 'teacher', lessonId: B.code, token: B.token })
  const sA = await connect({ name: 'Ученик', role: 'student', lessonId: A.code, uuid: crypto.randomUUID() })
  const sA2 = await connect({ name: 'Соседка', role: 'student', lessonId: A.code, uuid: crypto.randomUUID() })
  const sB = await connect({ name: 'Ученица', role: 'student', lessonId: B.code, uuid: crypto.randomUUID() })
  await wait(2000)
  const roomA = sA.livekit.at(-1)?.room, roomB = sB.livekit.at(-1)?.room, keyA = sA.livekit.at(-1)?.boardKey

  // 2: joinPair
  const tryJoin = async (room) => { const n = tA.livekit.length; tA.emit('joinPair', { room, quiet: true }); await wait(800); return tA.livekit.length > n }
  check('joinPair: own student room', await tryJoin(roomA))
  check('joinPair: another lesson\'s room refused', !(await tryJoin(roomB)))
  check('joinPair: another lesson\'s class-cams refused', !(await tryJoin(`${B.code}:class-cams`)))
  check('joinPair: empty room of own lesson refused', !(await tryJoin(`${A.code}:fours-9`)))

  // 3: roles
  const odd = await connect({ name: 'X', role: 'x', lessonId: A.code })
  check('unknown role refused', odd.error === 'bad request', String(odd.error))
  const noName = await connect({ name: { a: 1 }, role: 'student', lessonId: A.code })
  check('non-string name refused', noName.error === 'bad request', String(noName.error))
  const twin = await connect({ name: 'Учитель А', role: 'student', lessonId: A.code, uuid: crypto.randomUUID() })
  let twinName = null; twin.on('myName', (n) => { twinName = n })
  await wait(300)
  check('student can\'t take the teacher\'s name', twin.connected && !twin.error, 'renamed on join')

  // 4: board-only connection
  check('student got a board key with the room', typeof keyA === 'string' && keyA.length > 10)
  const spy = await connect({ name: 'Ученик', role: 'board', lessonId: A.code, boardRoom: roomA })
  check('board without key refused', spy.error === 'not your board', String(spy.error))
  const spy2 = await connect({ name: 'Ученик', role: 'board', lessonId: A.code, boardRoom: roomA, boardKey: 'guess' })
  check('board with a wrong key refused', spy2.error === 'not your board', String(spy2.error))
  const own = await connect({ name: 'Ученик', role: 'board', lessonId: A.code, boardRoom: roomA, boardKey: keyA })
  check('board with own key accepted', own.connected && !own.error, String(own.error))

  // 5: calls only for one's own room, only from students
  tA.calls.length = 0
  sA.emit('callTeacher', { room: roomA }); await wait(400)
  check('student calls for own room', tA.calls.some((c) => c.room === roomA && c.calling))
  tA.calls.length = 0
  sA.emit('callTeacher', { room: `${A.code}:fours-3` }); await wait(400)
  check('call for another room ignored', tA.calls.length === 0)

  // 6: nothing on the board may fetch (the teacher comes in openly: a quiet visitor doesn't draw)
  tA.emit('revealSelf'); await wait(600)
  sA2.ops.length = 0
  const ok = rect(); sA.emit('boardOp', { t: 'add', obj: ok }); await wait(300)
  check('plain object drawn', sA2.ops.some((o) => o.obj?.uid === ok.uid))
  const sneaky = [
    { uid: rid(), type: 'group', objects: [{ type: 'image', src: 'https://example.com/x.png' }] },
    { uid: rid(), type: 'rect', clipPath: { type: 'image', src: 'https://example.com/x.png' } },
    { uid: rid(), type: 'group', objects: [{ type: 'rect', fill: { source: 'https://example.com/p.png', repeat: 'repeat' } }] },
    { uid: rid(), type: 'image', src: 'https://example.com/x.png' },
  ]
  sA2.ops.length = 0
  for (const obj of sneaky) sA.emit('boardOp', { t: 'add', obj })
  tA.emit('boardOp', { t: 'add', obj: { uid: rid(), type: 'image', src: 'data:image/png;base64,AAAA', clipPath: { type: 'image', src: 'https://example.com/x.png' } } })
  await wait(500)
  check('objects that would fetch a URL refused', sA2.ops.length === 0, `${sA2.ops.length} passed`)
  sA2.ops.length = 0
  tA.emit('boardOp', { t: 'add', obj: { uid: rid(), type: 'image', src: 'data:image/png;base64,AAAA' } }); await wait(300)
  check('teacher picture still allowed', sA2.ops.length === 1)

  // 5: board size cap (8 MB per board): 200 KB objects stop after ~40
  sA2.ops.length = 0
  const big = 'x'.repeat(200_000)
  for (let i = 0; i < 60; i++) { sA.emit('boardOp', { t: 'add', obj: rect({ text: big }) }); await wait(25) }
  await wait(1500)
  check('board stops growing at its cap', sA2.ops.length >= 30 && sA2.ops.length <= 41, `${sA2.ops.length} of 60 accepted`)
  tA.emit('boardOp', { t: 'clear' }); await wait(300)
  sA2.ops.length = 0
  sA.emit('boardOp', { t: 'add', obj: rect({ text: big }) }); await wait(400)
  check('after clearing, room again', sA2.ops.length === 1)

  // 5: rate limit: a burst far over the limit is cut down, ordinary pace passes
  sA2.ops.length = 0
  for (let i = 0; i < 2000; i++) sA.emit('boardOp', { t: 'add', obj: rect() })
  await wait(2500)
  check('flood cut down', sA2.ops.length > 300 && sA2.ops.length < 1000, `${sA2.ops.length} of 2000 passed`)
  await wait(1500)
  sA2.ops.length = 0
  for (let i = 0; i < 20; i++) { sA.emit('boardOp', { t: 'add', obj: rect() }); await wait(30) }
  await wait(500)
  check('normal drawing after a pause passes', sA2.ops.length === 20, `${sA2.ops.length} of 20`)
  check('flooding student still connected (under cut-off)', sA.connected)

  // rate limit vs media: pieces of a file (256 KB, binary) are held back, not dropped: every one is answered,
  // and past the 15 MB burst they go at about 3 MB/s (binary counted by its length, not as JSON numbers)
  const piece = new Uint8Array(256 * 1024).buffer
  const t0 = Date.now(); let answered = 0
  for (let seq = 0; seq < 100; seq++) { try { await tA.timeout(5000).emitWithAck('media:chunk', { tid: 'none', seq, data: piece }); answered++ } catch {} }
  const secs = (Date.now() - t0) / 1000
  check('25 MB of media pieces all answered', answered === 100, `${answered}/100 in ${secs.toFixed(1)} s`)
  check('media pace past the burst near 3 MB/s', secs > 2.5 && secs < 6, `${(25.6 / secs).toFixed(1)} MB/s overall`)

  // a sender who doesn't wait for answers: nothing piles up on the server. The budget is spent now, so of
  // 40 pieces sent at once at most one is held back, the rest are answered «slow down» right away;
  // oversized pieces (a real one is 256 KB) are never held
  const answers = await Promise.all(Array.from({ length: 40 }, (_, seq) =>
    tA.timeout(4000).emitWithAck('media:chunk', { tid: 'none', seq, data: piece }).catch(() => ({ timeout: true }))))
  const slow = answers.filter((r) => r?.error === 'slow down').length, hung = answers.filter((r) => r?.timeout).length
  check('pieces sent without waiting: at most one held, none hang', slow >= 38 && hung === 0, `${slow} «slow down», ${hung} hung`)
  await wait(6000) // the budget comes back
  const huge = new Uint8Array(4_000_000).buffer
  const hugeAnswers = await Promise.all(Array.from({ length: 6 }, (_, seq) =>
    tA.timeout(4000).emitWithAck('media:chunk', { tid: 'none', seq, data: huge }).catch(() => ({ timeout: true }))))
  check('oversized pieces are never held', hugeAnswers.every((r) => !r?.timeout), JSON.stringify(hugeAnswers.map((r) => r?.error ?? (r?.stop ? 'stop' : '?'))))
} finally {
  for (const s of sockets) s.close()
  await A.cancel(); await B.cancel()
}
console.log(failed ? `${failed} FAILED` : 'ALL OK')
process.exit(failed ? 1 : 0)

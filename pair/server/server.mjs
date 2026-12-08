// Signaling-only server for one-on-one lessons.
//
// It does exactly one job: lets the browsers in a room find each other and
// exchange WebRTC offers/answers/ICE candidates. Video, audio and the board go
// directly between the browsers; nothing heavy ever passes through here, so a
// misbehaving client can cost us a few kilobytes, not bandwidth.
// There is deliberately no TURN relay: if two browsers can't reach each other
// directly, the client tells the user so instead of us paying for their traffic.

import http from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { WebSocketServer } from 'ws'

const PORT = Number(process.env.PORT ?? 13119)
const HOST = process.env.HOST ?? '127.0.0.1'

export const LIMITS = {
  maxPayload: 64 * 1024, // an SDP offer is a few KB; anything bigger is not signaling
  roomSize: 4, // two people, plus a phone camera each later
  maxRooms: 5000,
  maxSockets: 10000,
  // a whole school often sits behind one IP; a signaling socket costs almost nothing
  socketsPerIp: Number(process.env.SOCKETS_PER_IP ?? 100),
  connectsPerIpPerMinute: Number(process.env.CONNECTS_PER_IP_PER_MINUTE ?? 120),
  msgsPerSecond: 30, // token bucket per socket; ICE trickle bursts fit comfortably
  msgsBurst: 120,
  roomTtlMs: 12 * 60 * 60 * 1000, // nobody holds a lesson for 12 hours
  pingMs: 30_000,
}

const ROOM_RE = /^[a-z0-9]{6,32}$/
const KEY_RE = /^[a-z0-9]{16,40}$/
const ROLES = new Set(['main', 'cam'])
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz' // no look-alikes: codes are dictated and typed

/**
 * The teacher's link carries a secret key; the room code is derived from it.
 * Holding the key proves you're the teacher, and the student's link (the code)
 * can't be turned back into the key. Nothing is stored on the server.
 * Must match roomFromKey() in client/src/roles.ts.
 */
export function roomFromKey(key) {
  const h = createHash('sha256').update(`co-learn-pair:${key}`).digest()
  let code = ''
  for (let i = 0; i < 12; i++) code += ALPHABET[h[i] % ALPHABET.length]
  return code
}

// a letter from the feedback form: what kind, the text, an optional way to answer
export const FEEDBACK = {
  kinds: ['bug', 'idea', 'other'],
  maxText: 4000,
  maxContact: 200,
  maxWhere: 300,
  perIpPerHour: 5,
  // pictures (a screenshot of the error): JPEG only, made in the browser; sent in parts, as a
  // socket message stays small (maxPayload); held here only until the letter goes
  maxPics: 2,
  maxPicBytes: 1024 * 1024,
  partChars: 48 * 1024, // base64 characters in one part
  maxPendingBytes: 32 * 1024 * 1024, // all sockets together
}

/** Is it a whole JPEG file: starts with FF D8 FF and ends with FF D9 */
export function isJpeg(b) {
  return b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff && b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9
}

/** Checks a feedback message from a browser; returns the clean letter or an error word. */
export function cleanFeedback(msg, ua = '') {
  const kind = FEEDBACK.kinds.includes(msg.kind) ? msg.kind : null
  if (!kind) return { error: 'bad kind' }
  const str = (v, max) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim().slice(0, max) : '')
  const text = str(msg.text, FEEDBACK.maxText)
  if (text.length < 3) return { error: 'empty' }
  // one line each: these end up in the letter's body, never in its headers
  const line = (v, max) => str(v, max).replace(/[\x00-\x1f\x7f]+/g, ' ')
  return { kind, text, contact: line(msg.contact, FEEDBACK.maxContact), where: line(msg.where, FEEDBACK.maxWhere), ua: line(ua, FEEDBACK.maxWhere) }
}

/** How a browser-to-browser link went, as the browser tells it: kept for the numbers, nothing personal in it */
const CANDIDATE_TYPES = new Set(['host', 'srflx', 'prflx', 'relay'])
export const LINK_REPORTS_PER_SOCKET = 50
export function cleanLinkReport(msg) {
  if (typeof msg.ok !== 'boolean') return null
  const int = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : null)
  const attempts = int(msg.attempts, 100)
  const ms = int(msg.ms, 3_600_000)
  if (attempts === null || ms === null) return null
  const type = (v) => (CANDIDATE_TYPES.has(v) ? v : null)
  return { ok: msg.ok, again: msg.again === true, attempts, ms, cam: msg.cam === true, localType: type(msg.localType), remoteType: type(msg.remoteType) }
}

export function createServer({ log = console.log, iceServers = [], feedback = null, links = null } = {}) {
  /** @type {Map<string, {peers: Map<string, any>, created: number}>} */
  const rooms = new Map()
  /** @type {Map<string, number>} */
  const socketsByIp = new Map()
  /** @type {Map<string, number[]>} */
  const connectTimes = new Map()
  /** @type {Map<string, number[]>} */
  const feedbackTimes = new Map()
  let pendingBytes = 0
  const dropPics = (ws) => {
    pendingBytes -= ws.picBytes ?? 0
    ws.pics = []
    ws.picBytes = 0
  }
  const lettersLeft = (ip, now) => FEEDBACK.perIpPerHour - (feedbackTimes.get(ip) ?? []).filter((t) => now - t < 3_600_000).length

  const httpServer = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, rooms: rooms.size, sockets: wss.clients.size }))
      return
    }
    res.writeHead(404).end()
  })

  const wss = new WebSocketServer({ noServer: true, maxPayload: LIMITS.maxPayload, perMessageDeflate: false })

  // nginx overwrites X-Real-IP with the real client address; only trust it from nginx itself
  function clientIp(req) {
    const remote = req.socket.remoteAddress ?? ''
    const local = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
    const header = req.headers['x-real-ip']
    return local && typeof header === 'string' && header ? header : remote
  }

  function admit(ip) {
    if (wss.clients.size >= LIMITS.maxSockets) return 'server busy'
    if ((socketsByIp.get(ip) ?? 0) >= LIMITS.socketsPerIp) return 'too many connections'
    const now = Date.now()
    const recent = (connectTimes.get(ip) ?? []).filter((t) => now - t < 60_000)
    if (recent.length >= LIMITS.connectsPerIpPerMinute) return 'too many connections'
    recent.push(now)
    connectTimes.set(ip, recent)
    return null
  }

  httpServer.on('upgrade', (req, socket, head) => {
    if (!req.url?.startsWith('/ws')) return socket.destroy()
    const ip = clientIp(req)
    const refused = admit(ip)
    if (refused) {
      socket.end(`HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n`)
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, ip, req))
  })

  function send(ws, msg) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg))
  }

  function leave(ws) {
    const room = ws.room && rooms.get(ws.room)
    if (!room) return
    room.peers.delete(ws.id)
    for (const other of room.peers.values()) send(other, { t: 'peer-left', id: ws.id })
    if (room.peers.size === 0) rooms.delete(ws.room)
    ws.room = null
  }

  wss.on('connection', (ws, ip, req) => {
    ws.id = randomUUID().slice(0, 8)
    ws.ip = ip
    ws.ua = req?.headers['user-agent'] ?? ''
    ws.room = null
    ws.alive = true
    ws.tokens = LIMITS.msgsBurst
    ws.lastRefill = Date.now()
    socketsByIp.set(ip, (socketsByIp.get(ip) ?? 0) + 1)

    ws.on('pong', () => (ws.alive = true))

    ws.on('message', (raw, isBinary) => {
      const now = Date.now()
      ws.tokens = Math.min(LIMITS.msgsBurst, ws.tokens + ((now - ws.lastRefill) / 1000) * LIMITS.msgsPerSecond)
      ws.lastRefill = now
      if (--ws.tokens < 0) return ws.close(4008, 'rate limit')
      if (isBinary) return ws.close(4003, 'binary not allowed')

      let msg
      try {
        msg = JSON.parse(raw.toString())
      } catch {
        return ws.close(4003, 'bad json')
      }
      if (!msg || typeof msg !== 'object') return ws.close(4003, 'bad message')

      if (msg.t === 'join') {
        if (ws.room) return send(ws, { t: 'error', error: 'already joined' })
        if (typeof msg.room !== 'string' || !ROOM_RE.test(msg.room)) return send(ws, { t: 'error', error: 'bad room' })
        const role = ROLES.has(msg.role) ? msg.role : 'main'
        // no names here: people tell theirs to each other straight; a phone camera gives only the tag that ties it to its owner
        const name = role === 'cam' && typeof msg.name === 'string' && /^[a-z0-9]{1,16}$/.test(msg.name) ? msg.name : ''
        let teacher = false
        if (msg.key !== undefined) {
          if (typeof msg.key !== 'string' || !KEY_RE.test(msg.key) || roomFromKey(msg.key) !== msg.room)
            return send(ws, { t: 'error', error: 'bad key' })
          teacher = true
        }
        let room = rooms.get(msg.room)
        if (!room) {
          if (rooms.size >= LIMITS.maxRooms) return send(ws, { t: 'error', error: 'server busy' })
          room = { peers: new Map(), created: now }
          rooms.set(msg.room, room)
        }
        if (room.peers.size >= LIMITS.roomSize) return send(ws, { t: 'full' })
        ws.role = role
        ws.name = name
        ws.teacher = teacher
        const others = [...room.peers.values()].map((p) => ({ id: p.id, role: p.role, name: p.name, teacher: p.teacher }))
        room.peers.set(ws.id, ws)
        ws.room = msg.room
        send(ws, { t: 'joined', id: ws.id, peers: others, teacher, iceServers })
        for (const other of room.peers.values()) {
          if (other !== ws) send(other, { t: 'peer-joined', id: ws.id, role, name, teacher })
        }
        return
      }

      if (msg.t === 'signal') {
        const room = ws.room && rooms.get(ws.room)
        const target = room?.peers.get(msg.to)
        if (!target) return
        send(target, { t: 'signal', from: ws.id, data: msg.data })
        return
      }

      if (msg.t === 'leave') return leave(ws)

      // how a link to the other side went: connected (after how many tries) or given up
      if (msg.t === 'link') {
        if (!ws.room || (ws.linkReports = (ws.linkReports ?? 0) + 1) > LINK_REPORTS_PER_SOCKET) return
        const report = cleanLinkReport(msg)
        if (!report) return
        report.ua = ws.ua.slice(0, 300)
        if (!links) return log(`link ${report.ok ? 'ok' : 'FAILED'} after ${report.attempts} attempt(s), ${report.ms} ms${report.again ? ' (again)' : ''}`)
        Promise.resolve()
          .then(() => links(report))
          .catch((e) => log(`link report not saved: ${e?.message ?? e}`))
        return
      }

      // a part of a picture for the next letter: { t, n: which picture, data: base64 }
      if (msg.t === 'feedback-pic') {
        const n = msg.n
        const bad = (error) => {
          dropPics(ws)
          send(ws, { t: 'feedback', ok: false, error })
        }
        if (!feedback) return bad('not configured')
        if (lettersLeft(ws.ip, now) <= 0) return bad('too many')
        if (!Number.isInteger(n) || n < 0 || n >= FEEDBACK.maxPics || n > (ws.pics?.length ?? 0)) return bad('bad picture')
        if (typeof msg.data !== 'string' || !msg.data || msg.data.length > FEEDBACK.partChars || msg.data.length % 4 || !/^[A-Za-z0-9+/]+=*$/.test(msg.data))
          return bad('bad picture')
        const part = Buffer.from(msg.data, 'base64')
        ws.pics ??= []
        ws.picBytes ??= 0
        const have = ws.pics[n]?.reduce((a, b) => a + b.length, 0) ?? 0
        if (have + part.length > FEEDBACK.maxPicBytes) return bad('picture too big')
        if (pendingBytes + part.length > FEEDBACK.maxPendingBytes) return bad('busy')
        ;(ws.pics[n] ??= []).push(part)
        ws.picBytes += part.length
        pendingBytes += part.length
        return
      }

      // the feedback form: any socket, joined or not; a few letters an hour per address
      if (msg.t === 'feedback') {
        if (!feedback) return send(ws, { t: 'feedback', ok: false, error: 'not configured' })
        const letter = cleanFeedback(msg, ws.ua)
        const pics = (ws.pics ?? []).map((parts) => Buffer.concat(parts))
        dropPics(ws)
        if (letter.error) return send(ws, { t: 'feedback', ok: false, error: letter.error })
        if (pics.length !== (Number.isInteger(msg.pics) ? msg.pics : 0) || !pics.every(isJpeg))
          return send(ws, { t: 'feedback', ok: false, error: 'bad picture' })
        letter.pics = pics
        const recent = (feedbackTimes.get(ws.ip) ?? []).filter((t) => now - t < 3_600_000)
        if (recent.length >= FEEDBACK.perIpPerHour) return send(ws, { t: 'feedback', ok: false, error: 'too many' })
        recent.push(now)
        feedbackTimes.set(ws.ip, recent)
        Promise.resolve()
          .then(() => feedback(letter))
          .then(
            () => send(ws, { t: 'feedback', ok: true }),
            (e) => {
              log(`feedback not sent: ${e?.message ?? e}`)
              send(ws, { t: 'feedback', ok: false, error: 'not sent' })
            },
          )
        return
      }

      ws.close(4003, 'unknown message')
    })

    ws.on('close', () => {
      leave(ws)
      dropPics(ws)
      const n = (socketsByIp.get(ip) ?? 1) - 1
      if (n <= 0) socketsByIp.delete(ip)
      else socketsByIp.set(ip, n)
    })

    ws.on('error', () => {})
  })

  const sweeper = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) {
        ws.terminate()
        continue
      }
      ws.alive = false
      ws.ping()
    }
    const now = Date.now()
    for (const [code, room] of rooms) {
      if (now - room.created > LIMITS.roomTtlMs) {
        for (const ws of room.peers.values()) ws.close(4000, 'room expired')
        rooms.delete(code)
      }
    }
    for (const [ip, times] of connectTimes) {
      if (times.every((t) => now - t >= 60_000)) connectTimes.delete(ip)
    }
    for (const [ip, times] of feedbackTimes) {
      if (times.every((t) => now - t >= 3_600_000)) feedbackTimes.delete(ip)
    }
  }, LIMITS.pingMs)

  httpServer.on('close', () => clearInterval(sweeper))

  return {
    httpServer,
    listen(port = PORT, host = HOST) {
      return new Promise((resolve) =>
        httpServer.listen(port, host, () => {
          log(`pair signaling on ${host}:${httpServer.address().port}`)
          resolve(httpServer.address().port)
        }),
      )
    },
    close() {
      for (const ws of wss.clients) ws.terminate()
      return new Promise((resolve) => httpServer.close(resolve))
    },
  }
}

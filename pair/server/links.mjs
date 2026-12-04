// Link reports into the platform's Postgres (the same PG_* as the main server), table pair_links:
// how many one-on-one links came up, after how many tries, and how many never did.
// Without PG_DATABASE in .env: null, and the server only logs them.

/** Returns links(report) for createServer, or null when the database isn't set up. */
export async function linksStore(env = process.env, log = console.log) {
  if (!env.PG_DATABASE) {
    log('link reports are only logged: set PG_HOST, PG_PORT, PG_USER, PG_PASSWORD and PG_DATABASE in .env')
    return null
  }
  const { default: pg } = await import('pg')
  const pool = new pg.Pool({
    host: env.PG_HOST || 'localhost',
    port: Number(env.PG_PORT) || 5432,
    user: env.PG_USER,
    password: env.PG_PASSWORD,
    database: env.PG_DATABASE,
    max: 2,
  })
  pool.on('error', (e) => log(`pair_links: ${e.message}`))
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS pair_links (
      id bigserial PRIMARY KEY,
      at timestamptz NOT NULL DEFAULT now(),
      ok boolean NOT NULL,           -- connected, or given up
      again boolean NOT NULL,        -- after a drop, not the first connection
      attempts smallint NOT NULL,    -- tries it took (1: the first one)
      ms integer NOT NULL,           -- from the start (or the drop) till connected or given up
      cam boolean NOT NULL,          -- a phone camera's link, not between people
      local_type text,               -- connected: host (same network), srflx (through NAT), relay
      remote_type text,
      ua text
    )`)
  } catch (e) {
    log(`pair_links is off: ${e.message}`)
    await pool.end().catch(() => {})
    return null
  }
  log(`link reports go to ${env.PG_DATABASE}.pair_links`)
  return (r) =>
    pool.query('INSERT INTO pair_links (ok, again, attempts, ms, cam, local_type, remote_type, ua) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [
      r.ok, r.again, r.attempts, r.ms, r.cam, r.localType, r.remoteType, r.ua,
    ])
}

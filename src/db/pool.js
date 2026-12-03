const mysql = require('mysql2/promise');
const config = require('../config/env');

// One shared connection pool for the whole application (singleton).
// A pool keeps a few open connections and lends one to each query, so
// concurrent requests do not queue behind a single connection and a broken
// connection is replaced automatically.
let pool = null;

// Builds a pool whose connections all work in UTC (see below). Used by the
// app and by the real-MySQL tests.
function createPool(overrides = {}) {
  const created = mysql.createPool({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.database,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    // Dates come back as JS Date objects in UTC.
    timezone: 'Z',
    ...overrides,
  });
  // `timezone: 'Z'` only tells the DRIVER to read dates as UTC. MySQL
  // itself writes CURRENT_TIMESTAMP in the server's own zone (e.g. Nepal,
  // +05:45), so without this a game's start time was read 5h45m in the
  // future, every play time came out as 0 s and finished games were
  // rejected as "cleared too quickly". Each connection now runs in UTC.
  created.pool.on('connection', (connection) => {
    connection.query("SET time_zone = '+00:00'");
  });
  return created;
}

function getPool() {
  if (!pool) pool = createPool();
  return pool;
}

// Used by the health endpoint and startup check.
async function checkConnection(target = getPool()) {
  const started = Date.now();
  await target.query('SELECT 1');
  return { ok: true, latencyMs: Date.now() - started };
}

async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

module.exports = { createPool, getPool, checkConnection, closePool };

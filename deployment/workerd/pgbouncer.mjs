import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { connect, isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkServerIdentity, connect as connectTls } from 'node:tls';

// Renders PgBouncer's configuration from KONDIS_DATABASE_URL and starts it. workerd connects here
// once per request, and PgBouncer keeps the PostgreSQL connections open between requests.
const env = process.env;

let upstream;
try {
  upstream = new URL(env.KONDIS_DATABASE_URL);
  if (!['postgres:', 'postgresql:'].includes(upstream.protocol) || !upstream.hostname) throw new Error();
} catch {
  throw new Error('KONDIS_DATABASE_URL must be a PostgreSQL connection URL');
}

const user = decodeURIComponent(upstream.username);
const password = decodeURIComponent(upstream.password);
if (!user || !password) {
  throw new Error('KONDIS_DATABASE_URL must include the database user and password');
}
const host = upstream.hostname.replace(/^\[|\]$/g, '');
const port = Number(upstream.port || 5432);
const database = decodeURIComponent(upstream.pathname.slice(1)) || user;

const positive = (name, fallback) => {
  const value = Number(env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive whole number`);
  return value;
};
const poolSize = positive('KONDIS_PGBOUNCER_POOL_SIZE', 20);
const maxClients = positive('KONDIS_PGBOUNCER_MAX_CLIENTS', 500);

const sslModes = ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'];
const sslMode = upstream.searchParams.get('sslmode') ?? 'prefer';
if (!sslModes.includes(sslMode)) throw new Error(`Unsupported sslmode in KONDIS_DATABASE_URL: ${sslMode}`);
const caFile = upstream.searchParams.get('sslrootcert');

const plain = (value, name) => {
  if (/[\0\r\n]/.test(value)) throw new Error(`The database ${name} must not contain control characters`);
  return value;
};
// Values in a [databases] connection string are quoted as in libpq: single quotes, backslash escapes.
const connectionValue = (value, name) => `'${plain(value, name).replace(/[\\']/g, '\\$&')}'`;
// The auth file quotes with double quotes and doubles any double quote inside.
const authValue = (value, name) => `"${plain(value, name).replace(/"/g, '""')}"`;

// Given a plain password, PgBouncer salts it afresh for every client login, so PgBouncer and
// workerd both run 4096 PBKDF2 rounds per request. Given PostgreSQL's own SCRAM verifier instead,
// the salt never changes, workerd reuses its salted password, PgBouncer only checks a proof, and
// PgBouncer passes the client's key through to PostgreSQL. PostgreSQL tells any client the salt
// and iteration count at the start of a SCRAM login, before the client proves anything.
const scramParameters = async () => {
  const int32 = (value) => {
    const bytes = Buffer.alloc(4);
    bytes.writeInt32BE(value);
    return bytes;
  };
  const cstring = (value) => Buffer.from(`${value}\0`);
  const message = (type, body) => Buffer.concat([Buffer.from(type), int32(body.length + 4), body]);

  let socket = connect({ host, port });
  socket.setTimeout(10_000, () => socket.destroy(new Error('Timed out talking to PostgreSQL')));
  await once(socket, 'connect');
  try {
    if (!['disable', 'allow'].includes(sslMode)) {
      socket.write(Buffer.concat([int32(8), int32(80877103)]));
      const [answer] = await once(socket, 'data');
      if (answer.toString() === 'S') {
        socket = connectTls({
          socket,
          servername: isIP(host) ? undefined : host,
          ca: caFile ? readFileSync(caFile) : undefined,
          rejectUnauthorized: sslMode.startsWith('verify'),
          checkServerIdentity: sslMode === 'verify-full' ? checkServerIdentity : () => undefined,
        });
        await once(socket, 'secureConnect');
      } else if (sslMode !== 'prefer') {
        throw new Error(`PostgreSQL does not offer TLS, which sslmode=${sslMode} requires`);
      }
    }

    let buffered = Buffer.alloc(0);
    let failure;
    let wake = () => {};
    socket.on('data', (chunk) => { buffered = Buffer.concat([buffered, chunk]); wake(); });
    socket.on('error', (error) => { failure = error; wake(); });
    socket.on('close', () => { failure ??= new Error('PostgreSQL closed the connection'); wake(); });
    const read = async (length) => {
      while (buffered.length < length) {
        if (failure) throw failure;
        await new Promise((resolve) => { wake = resolve; });
      }
      const bytes = buffered.subarray(0, length);
      buffered = buffered.subarray(length);
      return bytes;
    };

    const startup = Buffer.concat([int32(196608), cstring('user'), cstring(user), cstring('database'), cstring(database), Buffer.from([0])]);
    socket.write(Buffer.concat([int32(startup.length + 4), startup]));
    for (;;) {
      const type = String.fromCharCode((await read(1))[0]);
      const body = await read((await read(4)).readInt32BE() - 4);
      if (type === 'E') {
        const fields = Object.fromEntries(body.toString().split('\0').filter(Boolean).map((field) => [field[0], field.slice(1)]));
        throw new Error(`PostgreSQL refused the login: ${fields.M ?? 'unknown error'}`);
      }
      if (type !== 'R') continue;
      const request = body.readInt32BE();
      if (request === 10) {
        if (!body.subarray(4).toString().split('\0').includes('SCRAM-SHA-256')) return undefined;
        const first = Buffer.from(`n,,n=,r=${randomBytes(18).toString('base64')}`);
        socket.write(message('p', Buffer.concat([cstring('SCRAM-SHA-256'), int32(first.length), first])));
      } else if (request === 11) {
        const fields = Object.fromEntries(body.subarray(4).toString().split(',').map((field) => [field[0], field.slice(2)]));
        const iterations = Number(fields.i);
        if (!fields.s || !Number.isInteger(iterations) || iterations < 1) throw new Error('PostgreSQL sent a malformed SCRAM challenge');
        return { salt: fields.s, iterations };
      } else {
        // Any other request means the role does not log in with SCRAM.
        return undefined;
      }
    }
  } finally {
    socket.destroy();
  }
};

// The password is prepared as node-postgres's SCRAM client prepares it (SASLprep's mapping steps).
const saslprep = (secret) =>
  secret
    .replace(/[   -​  　]/g, ' ')
    // eslint-disable-next-line no-misleading-character-class
    .replace(/[­͏᠆᠋᠌᠍‌‍⁠︀-️﻿]/g, '')
    .normalize('NFKC');

const scramVerifier = ({ salt, iterations }) => {
  const salted = pbkdf2Sync(saslprep(password), Buffer.from(salt, 'base64'), iterations, 32, 'sha256');
  const hmac = (label) => createHmac('sha256', salted).update(label).digest();
  const storedKey = createHash('sha256').update(hmac('Client Key')).digest('base64');
  return `SCRAM-SHA-256$${iterations}:${salt}$${storedKey}:${hmac('Server Key').toString('base64')}`;
};

// PostgreSQL may still be starting next to PgBouncer.
let parameters;
for (let attempt = 1; ; attempt++) {
  try {
    parameters = await scramParameters();
    break;
  } catch (error) {
    if (attempt === 30) throw error;
    console.warn(`Waiting for PostgreSQL at ${host}:${port}: ${error.message}`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}
if (!parameters) {
  console.warn('PostgreSQL does not use SCRAM for this role, so every login through PgBouncer derives a new key');
}

const directory = mkdtempSync(join(tmpdir(), 'kondis-pgbouncer-'));
const authFile = join(directory, 'userlist.txt');
const configFile = join(directory, 'pgbouncer.ini');
const secret = parameters ? scramVerifier(parameters) : plain(password, 'password');
writeFileSync(authFile, `${authValue(user, 'user')} ${authValue(secret, 'password')}\n`, { mode: 0o600 });
writeFileSync(configFile, `[databases]
; The fallback entry passes the database name the client asks for, KONDIS_DATABASE_URL's, through.
* = host=${connectionValue(host, 'host')} port=${port}

[pgbouncer]
listen_addr = ${plain(env.KONDIS_PGBOUNCER_LISTEN_ADDRESS ?? '0.0.0.0', 'listen address')}
listen_port = ${positive('KONDIS_PGBOUNCER_PORT', 6432)}
unix_socket_dir =
auth_type = scram-sha-256
auth_file = ${authFile}
; Session pooling: each workerd request holds one connection for its whole life, so it behaves
; exactly like a direct connection while PgBouncer reuses PostgreSQL backends between requests.
pool_mode = session
server_reset_query = DISCARD ALL
default_pool_size = ${poolSize}
; By default PgBouncer closes a connection after 10 idle minutes, and any after an hour. The first visit after a quiet
; spell then waited for new PostgreSQL backends, which also start with empty caches. So a few stay open for a day.
min_pool_size = ${Math.min(5, poolSize)}
server_lifetime = 86400
; Firewalls between PgBouncer and PostgreSQL may forget a connection that says nothing for long.
tcp_keepidle = 300
max_client_conn = ${maxClients}
ignore_startup_parameters = extra_float_digits
; Every request connects, so these would write two lines per request. Failed logins and other errors are still logged.
log_connections = 0
log_disconnections = 0
server_tls_sslmode = ${sslMode}
${caFile ? `server_tls_ca_file = ${plain(caFile, 'CA file')}\n` : ''}`, { mode: 0o600 });

const binary = env.KONDIS_PGBOUNCER_BIN ?? '/usr/sbin/pgbouncer';
process.execve(binary, [binary, configFile], env);

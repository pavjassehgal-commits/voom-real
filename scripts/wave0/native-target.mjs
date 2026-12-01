/** Local target verification. No dotenv, URLs, TCP, credential files or providers. */
import assert from 'node:assert/strict';
import { realpathSync, statSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

export const CANDIDATE = '8a2295a94eb0284cfe285c87302e7083575c239c';
export const BASELINE = 'f588ec15164b08ce866f9fc662842602da3909fe';
export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const git = (...args) => execFileSync('/usr/bin/git', args, {
  cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' },
});
export const quote = s => `'${s.replaceAll("'", "''")}'`;

export function settings() {
  for (const key of ['PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER', 'WAVE0_PG_DRIVER']) {
    assert.ok(process.env[key], `${key} must be explicitly set`);
  }
  for (const key of ['PGHOSTADDR', 'PGPASSWORD', 'PGPASSFILE', 'PGSERVICE', 'PGSERVICEFILE', 'PGOPTIONS', 'PGSSLMODE', 'NODE_OPTIONS']) {
    assert.ok(!process.env[key], `${key} is forbidden; use the clean-environment command in README.md`);
  }
  assert.equal(process.env.PGPORT, '55433', 'Only disposable-cluster port 55433 is permitted');
  assert.ok(path.isAbsolute(process.env.PGHOST), 'PGHOST must be an absolute Unix socket directory; TCP is forbidden');
  const host = realpathSync(process.env.PGHOST);
  const cluster = path.dirname(host);
  assert.equal(path.basename(host), 'socket');
  assert.match(path.basename(cluster), /^voom-wave0-pg[.-][A-Za-z0-9_-]+$/, 'Refusing a cluster not explicitly named for disposable Wave 0 work');
  assert.ok(!/e1|production|supabase/i.test(cluster), 'Protected/hosted targets are forbidden');
  assert.equal(statSync(host).uid, process.getuid(), 'Socket directory must belong to this OS user');
  assert.equal(statSync(host).mode & 0o022, 0, 'Socket directory must not be group/world writable');
  const socket = statSync(path.join(host, '.s.PGSQL.55433'));
  assert.ok(socket.isSocket(), 'Expected PostgreSQL Unix socket does not exist');
  assert.equal(socket.uid, process.getuid());
  assert.match(process.env.PGDATABASE, /^voom_wave0_[a-z0-9_]{1,40}$/, 'PGDATABASE must name a dedicated disposable Wave 0 database');
  assert.match(process.env.PGUSER, /^[A-Za-z_][A-Za-z0-9_-]*$/, 'Set the existing local administrator role explicitly');
  assert.ok(path.isAbsolute(process.env.WAVE0_PG_DRIVER), 'Driver path must be explicit and absolute');
  assert.equal(git('rev-parse', 'HEAD').trim(), CANDIDATE, 'Checkout is not the requested candidate');
  const { Client } = createRequire(import.meta.url)(process.env.WAVE0_PG_DRIVER);
  return { host, cluster, data: realpathSync(path.join(cluster, 'data')), database: process.env.PGDATABASE,
    user: process.env.PGUSER, Client };
}

export async function connect(cfg, database = cfg.database, name = 'voom-wave0-native') {
  // Explicit password callback prevents pg's ~/.pgpass fallback. This disposable
  // socket must already allow the verified local role without a password.
  const client = new cfg.Client({ host: cfg.host, port: 55433, database, user: cfg.user,
    password: () => { throw Error('Password authentication is forbidden for this local runner'); },
    ssl: false, application_name: name, connectionTimeoutMillis: 4000,
    statement_timeout: 20000, lock_timeout: 12000, idle_in_transaction_session_timeout: 30000 });
  try { await client.connect(); return client; } catch (error) { await client.end().catch(() => {}); throw error; }
}

export async function verifyServer(client, cfg) {
  const { rows: [s] } = await client.query(`select current_database() db,current_user usr,
    current_setting('data_directory') data,current_setting('port') port,
    current_setting('server_version_num') version,inet_server_addr() address,
    (select system_identifier::text from pg_control_system()) system_id,
    (select rolsuper from pg_roles where rolname=current_user) superuser`);
  assert.equal(s.address, null, 'Connection must actually use a Unix socket');
  assert.equal(s.port, '55433');
  assert.equal(s.version, '170006', 'This runner is pinned to PostgreSQL 17.6');
  assert.equal(realpathSync(s.data), cfg.data, 'Connected server does not own the supplied socket/data directory pair');
  assert.equal(s.usr, cfg.user); assert.equal(s.superuser, true, 'Use the already verified disposable-cluster administrator');
  const pid = readFileSync(path.join(cfg.data, 'postmaster.pid'), 'utf8').split('\n');
  assert.equal(pid[3], '55433'); assert.equal(realpathSync(pid[4]), cfg.host);
  const databases = (await client.query('select datname from pg_database')).rows.map(r => r.datname);
  assert.ok(databases.every(n => ['postgres', 'template0', 'template1'].includes(n) || /^voom_wave0_[a-z0-9_]+$/.test(n)),
    'Cluster contains a database outside the disposable Wave 0 allow-list');
  return { ...s, marker: `VOOM_WAVE0_DISPOSABLE:${s.system_id}:${CANDIDATE}:${cfg.database}` };
}

export async function verifyEmptyDatabase(client, cfg, server) {
  assert.equal(server.db, cfg.database);
  const { rows: [d] } = await client.query(`select pg_get_userbyid(datdba) owner,
    shobj_description(oid,'pg_database') marker from pg_database where datname=current_database()`);
  assert.equal(d.owner, cfg.user); assert.equal(d.marker, server.marker, 'Database lacks the cluster/candidate-specific disposable marker');
  const objects = await client.query(`select n.nspname from pg_namespace n
    where n.nspname not like 'pg_%' and n.nspname not in ('public','information_schema')
    union all select n.nspname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public'
    union all select n.nspname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'`);
  assert.equal(objects.rowCount, 0, 'Database must be empty; never reuse or reset an existing test database');
  assert.equal((await client.query('select pid from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()')).rowCount, 0,
    'Another session is already using this test database');
}

// Explicit preparation ONLY: creates a new marked database on the verified
// disposable cluster. The test runner itself never connects to postgres,
// creates/drops databases, resets schemas or touches an existing database.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assert.equal(process.argv[2], 'prepare', 'Use native-target.mjs prepare');
    const cfg = settings();
    const c = await connect(cfg, 'postgres', 'voom-wave0-prepare');
    try {
      const server = await verifyServer(c, cfg);
      assert.equal((await c.query('select 1 from pg_database where datname=$1', [cfg.database])).rowCount, 0, 'Database already exists; choose a NEW name');
      await c.query(`create database "${cfg.database}" template template0 encoding 'UTF8'`);
      await c.query(`comment on database "${cfg.database}" is ${quote(server.marker)}`);
      console.log(`Prepared NEW disposable database ${cfg.database} on ${cfg.host}:55433; system identifier ${server.system_id}`);
    } finally { await c.end(); }
  } catch (error) { console.error(`REFUSED: ${error.message}`); process.exitCode = 1; }
}

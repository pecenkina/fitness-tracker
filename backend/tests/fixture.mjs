import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {readdir, readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import pg from 'pg';

export async function server(t, databaseUrl, onStderr, extraEnv = {}) {
  const child = spawn(process.execPath, ['server.mjs', '--local-journal'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env: {...process.env, HOST:'127.0.0.1', PORT:'0', DATABASE_URL:databaseUrl,
      PUBLIC_ORIGIN:'', SMTP_URL:'', MAIL_FROM:'', COOKIE_SECURE:'false', WEARABLES_KEY:'', POLAR_CLIENT_ID:'', POLAR_CLIENT_SECRET:'', PUBLIC_URL:'', ...extraEnv},
    stdio:['ignore', 'pipe', onStderr ? 'pipe' : 'inherit']
  });
  if (onStderr) child.stderr.on('data',onStderr);
  const closed = once(child, 'close');
  t.after(async () => { child.kill(); await closed; });
  let log = '';
  for await (const chunk of child.stdout) {
    log += chunk;
    const match = /Fitness API: (http:\/\/127\.0\.0\.1:\d+)\r?\n/.exec(log);
    if (match) return match[1];
  }
  throw Error('Backend stopped before listening');
}

export async function journal(t, beforeMigration, extraEnv) {
  if (!process.env.TEST_DATABASE_URL) throw Error('Set TEST_DATABASE_URL to a PostgreSQL test server (CREATEDB required)');
  const url = new URL(process.env.TEST_DATABASE_URL);
  const admin = new pg.Client({connectionString:url.href});
  await admin.connect();
  const name = 'fitness_test_' + randomUUID().replaceAll('-', '');
  try { await admin.query('CREATE DATABASE ' + name); }
  catch (error) { await admin.end(); throw error; }
  url.pathname = '/' + name;
  const db = new pg.Client({connectionString:url.href});
  try {
    await db.connect();
    const dir = new URL('../migrations/', import.meta.url);
    for (const file of (await readdir(dir)).filter(f => f.endsWith('.sql')).sort()) {
      if (beforeMigration) await beforeMigration(db,file);
      await db.query(await readFile(new URL(file, dir), 'utf8'));
    }
    const origin = await server(t,url.href,undefined,extraEnv);
    return {db, origin, databaseUrl:url.href};
  } finally {
    // Register after the server teardown so its pool is closed before DROP DATABASE.
    t.after(async () => {
      try { await db.end(); await admin.query('DROP DATABASE ' + name); }
      finally { await admin.end(); }
    });
  }
}

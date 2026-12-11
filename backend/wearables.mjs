import express from 'express';
import {createHash, randomBytes, createCipheriv, createDecipheriv} from 'node:crypto';
import {adapters} from './wearables/index.mjs';
import {limiter, publicOrigin} from './security.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const key = () => /^[a-f0-9]{64}$/i.test(process.env.WEARABLES_KEY ?? '')
  ? Buffer.from(process.env.WEARABLES_KEY, 'hex') : null;
const supported = id => Object.hasOwn(adapters, id);
const seal = value => {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map(b => b.toString('hex')).join(':');
};
const unseal = value => {
  const [iv, tag, data] = value.split(':').map(p => Buffer.from(p, 'hex'));
  const cipher = createDecipheriv('aes-256-gcm', key(), iv).setAuthTag(tag);
  return Buffer.concat([cipher.update(data), cipher.final()]).toString('utf8');
};
export const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && value >= '0001-01-01' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
export const days = (count, end = new Date().toISOString().slice(0, 10)) =>
  Array.from({length: count}, (_, i) => new Date(Date.parse(end) - i * 864e5).toISOString().slice(0, 10));
const METRICS = new Set(['steps','calories_active','calories_total','distance_m','active_minutes',
  'activity_percent','heart_rate_min','heart_rate_avg','heart_rate_max','sleep_minutes','sleep_score','spo2_percent']);
export function validSamples(pulled, dates) {
  if (!Array.isArray(pulled) || pulled.length > 20000) throw Error('Invalid provider data');
  const result = new Map();
  for (const sample of pulled) {
    if (!sample || !METRICS.has(sample.metric) || !validDate(sample.local_date) || !dates.includes(sample.local_date)
      || typeof sample.value !== 'number' || !Number.isFinite(sample.value) || sample.value < 0 || sample.value >= 1e8
      || typeof sample.measured_at !== 'string' || !/(Z|[+-]\d{2}:\d{2})$/.test(sample.measured_at)
      || !Number.isFinite(Date.parse(sample.measured_at)) || typeof sample.external_id !== 'string'
      || !sample.external_id || sample.external_id.length > 200) throw Error('Invalid provider sample');
    result.set(JSON.stringify([sample.metric, sample.local_date, sample.external_id]), sample);
  }
  return [...result.values()];
}
function callback(req, provider) {
  const origin = publicOrigin || 'http://' + req.get('host');
  // The callback must return to the same host as the browser-binding cookie.
  if (process.env.PUBLIC_URL && new URL(process.env.PUBLIC_URL).origin !== origin)
    throw Error('PUBLIC_URL must match the journal origin');
  return origin + '/api/wearables/' + provider + '/callback';
}
const cookieName = state => 'forma_wearable_' + digest(state).slice(0, 24);
const cookieOptions = provider => ({httpOnly:true, sameSite:'lax', secure:Boolean(publicOrigin),
  path:'/api/wearables/' + provider + '/callback'});
const getCookie = (req, name) => (req.headers.cookie ?? '').split(';').map(s => s.trim())
  .find(s => s.startsWith(name + '='))?.slice(name.length + 1);
const syncError = error => error?.publicMessage || 'Не удалось синхронизировать данные. Проверьте подключение и повторите попытку.';
async function lock(client, userId, provider) {
  return (await client.query('SELECT pg_try_advisory_xact_lock($1,$2) AS locked',
    [userId, provider === 'polar' ? 81201 : 81202])).rows[0].locked;
}

export function wearables(db) {
  const router = express.Router();
  router.param('provider', (req, res, next, id) =>
    supported(id) ? next() : res.status(404).json({error:'Провайдер не поддерживается'}));
  router.get('/', async (req, res) => {
    const own = new Map((await db.query('SELECT provider,last_sync_at,last_error FROM wearable_connections WHERE user_id=$1',
      [req.account.id])).rows.map(row => [row.provider, row]));
    res.json(Object.entries(adapters).map(([id, adapter]) => ({provider:id, title:adapter.title,
      available:Boolean(key()) && adapter.ready(), connected:own.has(id),
      unavailable_reason:!key() ? 'Администратору нужно настроить ключ шифрования.'
        : !adapter.ready() ? 'Администратору нужно настроить доступ к Polar Flow.' : '',
      last_sync_at:own.get(id)?.last_sync_at ?? null, last_error:own.get(id)?.last_error ?? ''})));
  });
  router.get('/activity', async (req, res) => {
    const {from = days(30).at(-1), to = days(1)[0]} = req.query;
    if (!validDate(from) || !validDate(to) || from > to || Date.parse(to) - Date.parse(from) > 366 * 864e5)
      return res.status(400).json({error:'Укажите корректный период длительностью не более 367 дней.'});
    const result = await db.query(`WITH selected_provider AS (
        SELECT DISTINCT ON (local_date) local_date,provider FROM activity_samples
        WHERE user_id=$1 AND local_date BETWEEN $2::date AND $3::date
        ORDER BY local_date, CASE provider WHEN 'polar' THEN 0 ELSE 1 END
      ) SELECT DISTINCT ON (s.metric,s.local_date) s.metric,to_char(s.local_date,'YYYY-MM-DD') AS local_date,
        s.value::float8 AS value,s.provider
      FROM activity_samples s JOIN selected_provider p USING(local_date,provider)
      WHERE s.user_id=$1 ORDER BY s.metric,s.local_date,s.measured_at DESC,s.id DESC`, [req.account.id,from,to]);
    res.json(result.rows);
  });
  router.post('/:provider/connect', limiter(20, req => String(req.account.id)), async (req, res) => {
    const provider = req.params.provider, adapter = adapters[provider];
    if (!key() || !adapter.ready()) return res.status(503).json({error:'Интеграция не настроена на сервере.'});
    let redirect;
    try { redirect = callback(req, provider); }
    catch { return res.status(503).json({error:'Администратору нужно проверить адрес возврата Polar.'}); }
    const state = randomBytes(24).toString('hex'), browser = randomBytes(32).toString('hex');
    await db.query('DELETE FROM wearable_oauth_states WHERE expires_at<=now()');
    await db.query(`INSERT INTO wearable_oauth_states(digest,user_id,provider,expires_at,session_digest,browser_digest)
      VALUES($1,$2,$3,now()+interval '10 minutes',$4,$5)`,
      [digest(state),req.account.id,provider,req.sessionDigest,digest(browser)]);
    res.cookie(cookieName(state),browser,{...cookieOptions(provider),maxAge:600000});
    res.json({url:adapter.authorizeUrl(state,redirect)});
  });
  router.post('/:provider/sync', limiter(30, req => String(req.account.id)), async (req, res) => {
    if (!key()) return res.status(503).json({error:'Ключ шифрования не настроен.'});
    const count = req.query.days ?? '7', end = req.query.to ?? days(1)[0];
    if (typeof count !== 'string' || !/^\d+$/.test(count) || Number(count) < 1 || Number(count) > 28
      || !validDate(end) || Math.abs(Date.parse(end) - Date.parse(days(1)[0])) > 864e5)
      return res.status(400).json({error:'Синхронизация: от 1 до 28 дней, по текущую дату.'});
    const client = await db.connect();
    let connection;
    try {
      await client.query('BEGIN');
      if (!await lock(client,req.account.id,req.params.provider)) {
        await client.query('ROLLBACK');
        return res.status(409).json({error:'Операция с этим сервисом уже выполняется.'});
      }
      connection = (await client.query('SELECT * FROM wearable_connections WHERE user_id=$1 AND provider=$2 FOR UPDATE',
        [req.account.id,req.params.provider])).rows[0];
      if (!connection) { await client.query('ROLLBACK'); return res.status(404).json({error:'Сначала подключите сервис.'}); }
      const dates = days(Number(count),end);
      const samples = validSamples(await adapters[connection.provider].pull(unseal(connection.access_token),connection.external_user_id,dates),dates);
      const result = await client.query(`INSERT INTO activity_samples(user_id,provider,metric,local_date,measured_at,value,external_id)
        SELECT $1,$2,s->>'metric',(s->>'local_date')::date,(s->>'measured_at')::timestamptz,(s->>'value')::numeric,s->>'external_id'
        FROM jsonb_array_elements($3::jsonb) AS a(s)
        ON CONFLICT (user_id,provider,metric,local_date,external_id) DO UPDATE
        SET value=EXCLUDED.value, measured_at=EXCLUDED.measured_at`,[req.account.id,connection.provider,JSON.stringify(samples)]);
      await client.query("UPDATE wearable_connections SET last_sync_at=now(),last_error='' WHERE id=$1",[connection.id]);
      await client.query('COMMIT');
      res.json({imported:result.rowCount});
    } catch (error) {
      await client.query('ROLLBACK');
      const message = syncError(error);
      if (connection) await client.query('UPDATE wearable_connections SET last_error=$2 WHERE id=$1',[connection.id,message]);
      res.status(502).json({error:message});
    } finally { client.release(); }
  });
  router.delete('/:provider', async (req, res) => {
    const client = await db.connect();
    let warning = '';
    try {
      await client.query('BEGIN');
      if (!await lock(client,req.account.id,req.params.provider)) {
        await client.query('ROLLBACK'); return res.status(409).json({error:'Операция с этим сервисом уже выполняется.'});
      }
      const row = (await client.query('SELECT * FROM wearable_connections WHERE user_id=$1 AND provider=$2 FOR UPDATE',
        [req.account.id,req.params.provider])).rows[0];
      if (row) {
        try { await adapters[row.provider].revoke?.(unseal(row.access_token),row.external_user_id); }
        catch { warning = 'Локальные данные удалены. Отзовите доступ приложения также в аккаунте Polar Flow.'; }
      }
      for (const table of ['wearable_connections','wearable_oauth_states','activity_samples'])
        await client.query(`DELETE FROM ${table} WHERE user_id=$1 AND provider=$2`,[req.account.id,req.params.provider]);
      await client.query('COMMIT');
      res.json({warning});
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  });
  return router;
}

export function wearableCallback(db) {
  const router = express.Router();
  router.get('/:provider/callback', async (req, res) => {
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
    const {state,code} = req.query, provider = req.params.provider;
    const fail = () => res.redirect('/#wearables=error');
    if (!supported(provider) || !key() || typeof state !== 'string' || !/^[a-f0-9]{48}$/.test(state)) return fail();
    const browser = getCookie(req,cookieName(state));
    if (!browser || !/^[a-f0-9]{64}$/.test(browser)) return fail();
    res.clearCookie(cookieName(state),cookieOptions(provider));
    const pending = (await db.query(`SELECT user_id FROM wearable_oauth_states
      WHERE digest=$1 AND provider=$2 AND browser_digest=$3 AND expires_at>now()`,
      [digest(state),provider,digest(browser)])).rows[0];
    if (!pending) return fail();
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      if (!await lock(client,pending.user_id,provider)) throw Error('Busy');
      // Consume under the same lock as disconnect, so an already cancelled callback cannot reconnect.
      const saved = (await client.query(`DELETE FROM wearable_oauth_states w
        WHERE digest=$1 AND provider=$2 AND browser_digest=$3 AND expires_at>now()
        AND EXISTS(SELECT FROM sessions s WHERE s.digest=w.session_digest AND s.user_id=w.user_id AND s.expires_at>now())
        RETURNING user_id,session_digest`,[digest(state),provider,digest(browser)])).rows[0];
      if (!saved || typeof code !== 'string' || !code || code.length > 2048 || req.query.error) {
        await client.query('COMMIT'); return fail();
      }
      // Lock the initiating session through token exchange: logout/password change cannot race attachment.
      const session = await client.query('SELECT digest FROM sessions WHERE digest=$1 AND expires_at>now() FOR UPDATE',[saved.session_digest]);
      if (!session.rowCount) throw Error('Session expired');
      const token = await adapters[provider].exchange(code,callback(req,provider));
      if (typeof token?.access_token !== 'string' || !token.access_token) throw Error('Invalid token');
      const external = await adapters[provider].identify(token,saved.user_id);
      if (external == null || !String(external) || String(external).length > 200) throw Error('Invalid external user');
      const previous = (await client.query('SELECT external_user_id FROM wearable_connections WHERE user_id=$1 AND provider=$2',
        [saved.user_id,provider])).rows[0];
      if (previous && previous.external_user_id !== String(external)) throw Error('Disconnect before changing Polar account');
      await client.query(`INSERT INTO wearable_connections(user_id,provider,external_user_id,access_token) VALUES($1,$2,$3,$4)
        ON CONFLICT(user_id,provider) DO UPDATE SET access_token=EXCLUDED.access_token,last_error=''`,
        [saved.user_id,provider,String(external),seal(token.access_token)]);
      await client.query('COMMIT');
      res.redirect('/#wearables=connected');
    } catch {
      await client.query('ROLLBACK');
      await client.query('DELETE FROM wearable_oauth_states WHERE digest=$1 AND browser_digest=$2',[digest(state),digest(browser)]);
      fail();
    }
    finally { client.release(); }
  });
  return router;
}

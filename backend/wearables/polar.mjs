const API = 'https://www.polaraccesslink.com';
const clientId = process.env.POLAR_CLIENT_ID, clientSecret = process.env.POLAR_CLIENT_SECRET;
const offset = Number(process.env.POLAR_UTC_OFFSET_MINUTES ?? 0);
const basic = () => 'Basic ' + Buffer.from(clientId + ':' + clientSecret).toString('base64');
const auth = token => ({Authorization: 'Bearer ' + token, Accept: 'application/json'});

export async function call(url, options = {}, allowConflict = false) {
  const r = await fetch(url, {...options, signal: AbortSignal.timeout(15000)});
  if (r.status === 429) throw providerError('Исчерпан лимит Polar. Повторите синхронизацию позже.');
  if (r.status === 403) throw providerError('Примите обязательные согласия в account.polar.com.');
  if (r.status === 401) throw providerError('Доступ Polar отозван. Подключите сервис заново.');
  if (r.status === 204 || (r.status === 404 && (!options.method || options.method === 'DELETE')) || (r.status === 409 && allowConflict)) return null;
  if (!r.ok) throw Error('AccessLink ' + r.status);
  return r.json();
}
const providerError = message => Object.assign(new Error(message), {publicMessage:message});
export const stamp = (date, time = '12:00:00') => {
  if (!Number.isInteger(offset) || Math.abs(offset) > 840) throw Error('Invalid POLAR_UTC_OFFSET_MINUTES');
  const sign = offset < 0 ? '-' : '+', abs = Math.abs(offset);
  return date + 'T' + time + sign + String(Math.floor(abs / 60)).padStart(2, '0') + ':' + String(abs % 60).padStart(2, '0');
};
const minutes = iso => {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/.exec(iso ?? '');
  return m ? Math.round((+(m[1] ?? 0) * 3600 + +(m[2] ?? 0) * 60 + +(m[3] ?? 0)) / 60) : null;
};
const row = (metric, date, value) => value == null || !Number.isFinite(Number(value)) ? null
  : {metric, local_date: date, measured_at: stamp(date), value: Number(value), external_id: date};

export const polar = {
  title: 'Polar Flow',
  ready: () => Boolean(clientId && clientSecret),
  authorizeUrl: (state, redirect) => 'https://flow.polar.com/oauth2/authorization?' +
    new URLSearchParams({response_type: 'code', client_id: clientId, redirect_uri: redirect,
      scope: 'accesslink.read_all', state}),
  exchange: (code, redirect) => call('https://polarremote.com/v2/oauth2/token', {method: 'POST',
    headers: {Authorization: basic(), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json'},
    body: new URLSearchParams({grant_type: 'authorization_code', code, redirect_uri: redirect})}),
  identify: async (token, userId) => (await call(API + '/v3/users', {method: 'POST',
    headers: {...auth(token.access_token), 'Content-Type': 'application/json'},
    body: JSON.stringify({'member-id': 'forma-' + userId})}, true))?.['polar-user-id'] ?? token.x_user_id,
  revoke: (token, external) => call(API + '/v3/users/' + encodeURIComponent(external), {method: 'DELETE', headers: auth(token)}),

  async pull(token, _external, dates) {
    const headers = auth(token), from = dates.at(-1), to = dates[0], rows = [];
    const add = (...items) => rows.push(...items.filter(Boolean));

    for (const date of dates) {
      const day = await call(API + '/v3/users/activities/' + date, {headers});
      if (!day) continue;
      add(row('steps', date, day.steps), row('calories_active', date, day.active_calories),
        row('calories_total', date, day.calories), row('distance_m', date, day.distance_from_steps),
        row('active_minutes', date, minutes(day.active_duration)), row('activity_percent', date, day.daily_activity));
    }

    const hr = await call(API + '/v3/users/continuous-heart-rate?from=' + from + '&to=' + to, {headers});
    for (const day of Array.isArray(hr) ? hr : hr ? [hr] : []) {
      if (!dates.includes(day.date)) continue;
      const values = (day.heart_rate_samples ?? []).map(s => s.heart_rate).filter(v => Number.isFinite(v) && v > 0);
      if (!values.length) continue;
      add(row('heart_rate_min', day.date, Math.min(...values)),
        row('heart_rate_avg', day.date, Math.round(values.reduce((a, b) => a + b, 0) / values.length)),
        row('heart_rate_max', day.date, Math.max(...values)));
    }

    const sleep = await call(API + '/v3/users/sleep', {headers});
    for (const night of sleep?.nights ?? []) {
      if (night.date < from || night.date > to) continue;
      const stages = ['light_sleep', 'deep_sleep', 'rem_sleep', 'unrecognized_sleep_stage']
        .map(key => night[key]).filter(value => typeof value === 'number' && Number.isFinite(value));
      const actual = stages.length ? stages.reduce((sum,value) => sum + value, 0) : null;
      add(row('sleep_minutes', night.date, actual == null ? null : Math.round(actual / 60)), row('sleep_score', night.date, night.sleep_score));
    }

    const spo2 = await call(API + '/v3/users/biosensing/spo2?from=' + from + '&to=' + to, {headers});
    for (const test of Array.isArray(spo2) ? spo2 : []) {
      if (test.test_status !== 'SPO2_TEST_PASSED' || test.blood_oxygen_percent == null) continue;
      if (!Number.isFinite(test.test_time)) continue;
      const local = new Date((test.test_time + (test.time_zone_offset ?? offset) * 60) * 1000);
      if (!Number.isFinite(local.getTime()) || !dates.includes(local.toISOString().slice(0,10))) continue;
      rows.push({metric: 'spo2_percent', local_date: local.toISOString().slice(0, 10),
        measured_at: new Date(test.test_time * 1000).toISOString(),
        value: test.blood_oxygen_percent, external_id: String(test.test_time)});
    }
    // Exercise calories/distance are part of daily totals, so do not import them again.
    return rows;
  }
};

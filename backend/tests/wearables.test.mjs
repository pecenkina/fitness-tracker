import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {journal,server} from './fixture.mjs';
import {validDate,validSamples,days} from '../wearables.mjs';
import {polar,stamp,call} from '../wearables/polar.mjs';

const env={WEARABLES_KEY:randomBytes(32).toString('hex')};
test('Wearable date and sample validation',()=>{
  assert.equal(validDate('2026-02-29'),false);
  assert.equal(validDate('2024-02-29'),true);
  assert.equal(validDate(['2026-01-01']),false);
  assert.equal(days(30,'2026-12-11').length,30);
  const sample={metric:'steps',local_date:'2026-12-11',measured_at:'2026-12-11T12:00:00Z',value:100,external_id:'day'};
  assert.equal(validSamples([sample,sample],[sample.local_date]).length,1);
  for(const changed of [{value:Infinity},{value:-1},{value:'12'},{measured_at:'bad'},{external_id:null},{metric:'password'},{local_date:'2026-12-10'}])
    assert.throws(()=>validSamples([{...sample,...changed}],[sample.local_date]));
});
test('Polar adapter maps official response shapes and does not double-count exercises',async t=>{
  const old=global.fetch;t.after(()=>{global.fetch=old});
  const requested=[];
  global.fetch=async (url,options)=>{
    requested.push(url);
    if(url.includes('/activities/')) return Response.json({steps:9500,active_calories:350,calories:2200,distance_from_steps:6000,active_duration:'PT1H20M',daily_activity:110});
    if(url.includes('/continuous-heart-rate')) return Response.json({date:'2026-12-11',heart_rate_samples:[{heart_rate:60},{heart_rate:100},{heart_rate:0}]});
    if(url.endsWith('/sleep')) return Response.json({nights:[{date:'2026-12-11',light_sleep:14400,deep_sleep:3600,rem_sleep:3600,sleep_score:80}]});
    if(url.includes('/biosensing/spo2')) return Response.json([{test_status:'SPO2_TEST_PASSED',test_time:Date.parse('2026-12-11T12:00Z')/1000,time_zone_offset:180,blood_oxygen_percent:98}]);
    throw Error('Unexpected request '+url);
  };
  const samples=await polar.pull('fixture',1,['2026-12-11']);
  assert.equal(validSamples(samples,['2026-12-11']).length,12);
  const metric=name=>samples.find(s=>s.metric===name).value;
  assert.equal(metric('heart_rate_avg'),80);assert.equal(metric('active_minutes'),80);
  assert.equal(metric('sleep_minutes'),360);assert.equal(metric('calories_active'),350);
  assert.ok(requested.every(url=>!url.includes('/exercises')));
  assert.match(stamp('2026-12-11'),/\+00:00$/);
  global.fetch=async()=>new Response(null,{status:204});
  assert.equal(await polar.revoke('fixture',1),null);
  global.fetch=async()=>new Response(null,{status:409});
  assert.equal(await polar.identify({access_token:'fixture',x_user_id:12},1),12);
  await assert.rejects(call('https://www.polaraccesslink.com/test'),/409/);
  global.fetch=async()=>new Response(null,{status:429});
  await assert.rejects(polar.pull('fixture',1,['2026-12-11']),error=>Boolean(error.publicMessage));
});

test('Wearables API, OAuth binding, ownership and repeat sync with PostgreSQL',async t=>{
  const {db,origin,databaseUrl}=await journal(t,undefined,env);
  async function send(path,{user,method='GET',body,status=200,cookie}={}) {
    const headers={'Content-Type':'application/json'};
    if(user)Object.assign(headers,{'X-Forma-Account':String(user.id),cookie:user.cookie});
    if(cookie)headers.cookie=cookie;
    const response=await fetch(origin+path,{method,headers,body:JSON.stringify(body),redirect:'manual'});
    assert.equal(response.status,status,method+' '+path+' '+(response.status!==status?await response.text():''));
    return response;
  }
  async function register(email,complete=true){
    const response=await send('/api/auth/register',{method:'POST',body:{email,password:'Fixture password 78'}});
    const user={...await response.json(),cookie:response.headers.get('set-cookie').split(';')[0]};
    if(complete) await send('/api/local/profile',{user,method:'PUT',status:204,body:{display_name:'Тест',weight_kg:70,height_cm:175,birth_date:'2000-01-01',gender:'Мужской',goal:'Ноги'}});
    return user;
  }
  const owner=await register('wearables@example.test'),other=await register('otherwearables@example.test');
  const root='/api/local/wearables';
  async function start(user=owner){
    const response=await send(root+'/demo/connect',{user,method:'POST'});
    const url=new URL((await response.json()).url);
    return {path:url.pathname+url.search,cookie:response.headers.get('set-cookie').split(';')[0],state:url.searchParams.get('state')};
  }
  await send(root,{status:401});
  const incomplete=await register('incompletewearables@example.test',false);
  await send(root,{user:incomplete,status:403});
  for(const provider of ['constructor','toString','unknown'])await send(root+'/'+provider+'/connect',{user:owner,method:'POST',status:404});
  await t.test('Cookie-bound one-time callback and encrypted token',async()=>{
    const flow=await start();
    assert.equal((await send(flow.path,{status:302})).headers.get('location'),'/#wearables=error');
    assert.equal((await send(flow.path,{cookie:flow.cookie,status:302})).headers.get('location'),'/#wearables=connected');
    assert.equal((await send(flow.path,{cookie:flow.cookie,status:302})).headers.get('location'),'/#wearables=error');
    const row=(await db.query('SELECT * FROM wearable_connections WHERE user_id=$1',[owner.id])).rows[0];
    assert.notEqual(row.access_token,'demo-token');assert.match(row.access_token,/^[a-f0-9]+:[a-f0-9]+:[a-f0-9]+$/);
    const publicRows=await (await send(root,{user:owner})).json();
    assert.equal(publicRows.find(row=>row.provider==='demo').connected,true);
    assert.ok(!JSON.stringify(publicRows).includes(row.access_token));
    assert.equal((await (await send(root,{user:other})).json()).some(row=>row.connected),false);
  });
  await t.test('Repeated sync updates existing samples and isolates accounts',async()=>{
    const sync=()=>send(root+'/demo/sync',{user:owner,method:'POST'});
    assert.equal((await (await sync()).json()).imported,63);
    await db.query('UPDATE activity_samples SET value=1 WHERE user_id=$1',[owner.id]);
    await sync();
    const stored=await db.query('SELECT count(*)::int AS count,min(value)::float8 AS min FROM activity_samples WHERE user_id=$1',[owner.id]);
    assert.equal(stored.rows[0].count,63);assert.ok(stored.rows[0].min>1);
    assert.equal((await (await send(root+'/activity',{user:owner})).json()).length,63);
    assert.deepEqual(await (await send(root+'/activity',{user:other})).json(),[]);
    await send(root+'/demo/sync',{user:other,method:'POST',status:404});
    for(const query of ['from=2026-02-30','from=2026-12-12&to=2026-12-11','from=2020-01-01&to=2026-12-11','from=x'])
      await send(root+'/activity?'+query,{user:owner,status:400});
    for(const query of ['days=1.5','days=29','days=-1','days=x','days=1&days=2'])
      await send(root+'/demo/sync?'+query,{user:owner,method:'POST',status:400});
  });
  await t.test('Concurrent operation is rejected and failed sync preserves data',async()=>{
    await db.query('BEGIN');
    try {
      await db.query('SELECT pg_advisory_xact_lock($1,81202)',[owner.id]);
      await send(root+'/demo/sync',{user:owner,method:'POST',status:409});
      await send(root+'/demo',{user:owner,method:'DELETE',status:409});
    } finally {await db.query('ROLLBACK')}
    const before=(await db.query('SELECT * FROM wearable_connections WHERE user_id=$1',[owner.id])).rows[0];
    const originalRows=(await db.query('SELECT * FROM activity_samples WHERE user_id=$1 ORDER BY id',[owner.id])).rows;
    await db.query('UPDATE wearable_connections SET access_token=$1 WHERE id=$2',['private-broken-token',before.id]);
    const response=await send(root+'/demo/sync',{user:owner,method:'POST',status:502});
    assert.ok(!(await response.text()).includes('private-broken-token'));
    assert.deepEqual((await db.query('SELECT * FROM activity_samples WHERE user_id=$1 ORDER BY id',[owner.id])).rows,originalRows);
    assert.deepEqual((await db.query('SELECT last_sync_at FROM wearable_connections WHERE id=$1',[before.id])).rows[0].last_sync_at,before.last_sync_at);
    await db.query('UPDATE wearable_connections SET access_token=$1 WHERE id=$2',[before.access_token,before.id]);
  });
  await t.test('A day with Polar data never fills missing metrics using demo data',async()=>{
    const date=days(1)[0];
    await db.query(`INSERT INTO activity_samples(user_id,provider,metric,local_date,measured_at,value,external_id)
      VALUES($1,'polar','steps',$2,now(),1234,'fixture')`,[owner.id,date]);
    const rows=await (await send(root+'/activity?from='+date+'&to='+date,{user:owner})).json();
    assert.equal(rows.length,1);assert.equal(rows[0].provider,'polar');assert.equal(rows[0].value,1234);
  });
  await t.test('Callback rejects expired state and revoked initiating session',async()=>{
    const expired=await start();
    await db.query("UPDATE wearable_oauth_states SET expires_at=now()-interval '1 minute'");
    assert.equal((await send(expired.path,{cookie:expired.cookie,status:302})).headers.get('location'),'/#wearables=error');
    const flow=await start(other);
    await send('/api/auth/logout',{user:other,method:'POST',status:204});
    assert.equal((await send(flow.path,{cookie:flow.cookie,status:302})).headers.get('location'),'/#wearables=error');
  });
  await t.test('Missing key leaves the journal usable',async t=>{
    const disabledOrigin=await server(t,databaseUrl,undefined,{WEARABLES_KEY:''});
    const response=await fetch(disabledOrigin+root,{headers:{cookie:owner.cookie,'X-Forma-Account':String(owner.id)}});
    assert.equal(response.status,200);assert.ok((await response.json()).every(row=>!row.available));
    assert.equal((await fetch(disabledOrigin+'/api/health')).status,200);
  });
  await t.test('Migration is compatible with reapplication and grants the runtime role access',async()=>{
    await db.query(await readFile(new URL('../migrations/012_wearables.sql',import.meta.url),'utf8'));
    await db.query(await readFile(new URL('../admin/runtime-role.sql',import.meta.url),'utf8'));
    await db.query('SET ROLE fitness_app');
    try {
      await db.query('SELECT * FROM wearable_connections');
      await db.query('UPDATE activity_samples SET value=value WHERE user_id=$1',[owner.id]);
      assert.equal((await db.query("SELECT has_column_privilege(current_user,'users','moderator','UPDATE') AS excessive")).rows[0].excessive,false);
    } finally {await db.query('RESET ROLE')}
  });
  await t.test('Disconnect deletes provider data, preserves unrelated data and invalidates pending OAuth',async()=>{
    const flow=await start();
    await send(root+'/demo',{user:owner,method:'DELETE'});
    assert.equal((await db.query("SELECT count(*)::int AS count FROM activity_samples WHERE user_id=$1 AND provider='demo'",[owner.id])).rows[0].count,0);
    assert.equal((await send(flow.path,{cookie:flow.cookie,status:302})).headers.get('location'),'/#wearables=error');
    assert.equal((await (await send(root+'/activity',{user:owner})).json()).length,1);
    await send(root+'/demo',{user:owner,method:'DELETE'});
  });
});

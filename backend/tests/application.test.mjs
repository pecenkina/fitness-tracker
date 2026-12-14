import test from 'node:test';
import assert from 'node:assert/strict';
import {journal, server} from './fixture.mjs';

test('Database connection failure', async t => {
  const origin = await server(t, 'postgres://localhost:1/unavailable');
  const response = await fetch(origin + '/api/health');
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {status:'unavailable'});
  assert.equal((await fetch(origin + '/api/exercises')).status, 500);
});

test('Journal API with migrated PostgreSQL', async t => {
  const {db,origin} = await journal(t);
  const auth = '/api/auth/', workouts = '/api/local/workouts', plans = '/api/local/plans';
  const password = 'Test-only password 52';
  async function request(path, {user, method='GET', body, status=200} = {}) {
    const headers = {'Content-Type':'application/json'};
    if (user) Object.assign(headers, {'X-Forma-Account':String(user.id), Cookie:user.cookie});
    const response = await fetch(origin + path, {method, headers, body:JSON.stringify(body)});
    assert.equal(response.status,status,method + ' ' + path);
    if (response.headers.get('content-type')?.includes('application/json')) {
      const result = await response.json();
      const session = response.headers.get('set-cookie');
      if (session) result.cookie = session.split(';')[0];
      return result;
    }
  }
  const profile = {display_name:'Пользователь',weight_kg:75,height_cm:175,birth_date:'2000-01-02',gender:'Мужской',goal:'Спина,Ноги'};
  async function register(email,complete=true) {
    const user = await request(auth+'register', {method:'POST', body:{email,password,remember:true}});
    if (complete) await request('/api/local/profile',{user,method:'PUT',body:profile,status:204});
    return user;
  }
  const owner = await register('owner@example.test');
  const other = await register('other@example.test');
  const ids = (await request('/api/exercises')).map(e => e.id);
  const sets = [{reps:8,weight_kg:20,completed:true},{reps:7,weight_kg:null,completed:false}];
  const entry = {name:'Strength',workout_date:'2026-03-15',exercises:
    ids.slice(0,2).map(exercise_id => ({exercise_id,sets}))};

  await t.test('Incomplete profile gates the journal and validates every required field',async () => {
    const user = await register('setup@example.test',false);
    assert.equal(user.profile_complete,false);
    for (const path of [workouts,plans,'/api/local/moderation']) await request(path,{user,status:403});
    await request('/api/local/profile/goals',{user,method:'PUT',body:{goals:['Ноги']},status:403});
    for (const key of Object.keys(profile)) {
      const partial = {...profile};
      delete partial[key];
      await request('/api/local/profile',{user,method:'PUT',body:partial,status:400});
    }
    for (const change of [{display_name:'  '},{weight_kg:0},{height_cm:-1},{birth_date:'2001-02-29'},
      {birth_date:'9999-12-31'},{gender:'?'},{goal:'Ноги,Неизвестно'}]) {
      await request('/api/local/profile',{user,method:'PUT',body:{...profile,...change},status:400});
    }
    assert.equal((await request(auth+'me',{user})).profile_complete,false);
    await request('/api/local/profile',{user,method:'PUT',body:profile,status:204});
    assert.equal((await request(auth+'me',{user})).profile_complete,true);
    assert.equal((await request(auth+'login',{method:'POST',body:{email:user.email,password}})).profile_complete,true);
    assert.deepEqual(await request(workouts,{user}),[]);
  });

  await t.test('Login, remembered accounts, logout and session revocation',async () => {
    await request(auth+'login',{method:'POST',body:{email:owner.email,password:'wrong'},status:401});
    const login = await request(auth+'login',{method:'POST',body:{email:owner.email,password}});
    assert.equal(login.id,owner.id);
    for (const user of [owner,other,owner]) {
      const me = await request(auth+'me',{user:{...user,cookie:owner.cookie+'; '+other.cookie}});
      assert.equal(me.email,user.email);
      assert.equal(me.remembered,true);
    }
    await request(auth+'me',{user:{...other,cookie:owner.cookie},status:401});
    await request(auth+'logout',{user:login,method:'POST',status:204});
    await request(auth+'me',{user:login,status:401});
    assert.equal((await request(auth+'me',{user:other})).id,other.id);
  });

  await t.test('Profile changes belong to the active account',async () => {
    const path = '/api/local/profile';
    const before = await request(path,{user:other});
    await request(path,{method:'PUT',user:owner,status:204,body:{
      ...profile,display_name:'Athlete'
    }});
    assert.equal((await request(path,{user:owner})).display_name,'Athlete');
    assert.deepEqual(await request(path,{user:other}),before);
  });

  await t.test('Workout CRUD, ordered sets, independent template, sharing and ownership',async () => {
    const {id} = await request(workouts,{user:owner,method:'POST',body:{...entry,save_as_plan:true},status:201});
    const [plan] = await request(plans,{user:owner});
    const [saved] = await request(workouts,{user:owner});
    assert.deepEqual(saved.exercises.map(e=>e.sets),[sets,sets]);
    for (const [path,recordId] of [[plans,plan.id],[workouts,id]]) {
      assert.deepEqual(await request(path,{user:other}),[]);
      for (const method of ['PUT','DELETE']) {
        await request(path+'/'+recordId,{user:other,method,body:method==='PUT'?entry:undefined,status:404});
      }
    }
    const changed = {...entry,name:'Updated', exercises:[...entry.exercises].reverse()};
    await request(workouts+'/'+id,{user:owner,method:'PUT',body:changed});
    const [edited] = await request(workouts,{user:owner});
    assert.equal(edited.name,changed.name);
    assert.deepEqual(edited.exercises.map(e=>e.exercise_id),changed.exercises.map(e=>e.exercise_id));
    await request(workouts+'/'+id+'/share',{user:other,method:'POST',status:404});
    const {token} = await request(workouts+'/'+id+'/share',{user:owner,method:'POST'});
    for (const added of [true,false]) {
      assert.deepEqual(await request('/api/local/shares/'+token+'/import',{user:other,method:'POST'}),{own:false,added});
    }
    await request(workouts+'/'+id,{user:owner,method:'DELETE',status:204});
    assert.deepEqual(await request(workouts,{user:owner}),[]);
    assert.deepEqual(await request(plans,{user:owner}),[plan]);
    const drafts = await request(workouts+'?status=draft',{user:other});
    assert.equal(drafts.length,1);
    assert.equal(drafts[0].name,changed.name);
    assert.deepEqual(drafts[0].exercises.map(e=>e.exercise_id),edited.exercises.map(e=>e.exercise_id));
    assert.deepEqual(drafts[0].exercises[0].sets,sets.map(s=>({...s,completed:false})));
  });

  await t.test('Invalid inputs, missing records and transaction rollback',async () => {
    await request(auth+'register',{method:'POST',body:{},status:400});
    for (const body of [{},{...entry,workout_date:'2026-02-31'},{...entry,exercises:[]},
      {...entry,exercises:[entry.exercises[0],{exercise_id:2147483647,sets}]}]) {
      await request(workouts,{user:owner,method:'POST',body,status:400});
    }
    assert.deepEqual(await request(workouts,{user:owner}),[]);
    await request(plans+'/abc',{method:'PUT',user:owner,body:entry,status:400});
    await request(workouts+'/abc',{method:'DELETE',user:owner,status:400});
    await request(workouts+'/2147483647',{method:'PUT',user:owner,body:entry,status:404});
    await request('/api/local/shares/missing/import',{method:'POST',user:owner,status:404});
  });

  await t.test('Only moderator can publish or reject a pending exercise',async () => {
    const queue = '/api/local/moderation';
    const names = ['Approved fixture','Rejected fixture'];
    for (const name of names) {
      assert.deepEqual(await request('/api/local/exercises',{user:owner,method:'POST',body:{name},status:202}),{status:'pending'});
    }
    assert.deepEqual(await request('/api/exercises?q=fixture'),[]);
    await request(queue,{user:owner,status:403});
    const moderator = await register('mod@example.test');
    await db.query('UPDATE users SET moderator=true,email_verified=true WHERE id=$1',[moderator.id]);
    const {items} = await request(queue,{user:moderator});
    await db.query("UPDATE sessions SET authenticated_at=now()-interval '10 minutes' WHERE user_id=$1",[moderator.id]);
    await request(queue+'/'+items[0].id+'/approve',{user:moderator,method:'POST',status:428});
    await request(auth+'reauth',{user:moderator,method:'POST',body:{password},status:204});
    for (const [i,decision] of ['approve','reject'].entries()) {
      const item = items.find(row=>row.name===names[i]);
      const path = queue+'/'+item.id+'/'+decision;
      await request(path,{user:owner,method:'POST',status:403});
      await request(path,{user:moderator,method:'POST',status:204});
    }
    assert.deepEqual((await request(queue,{user:moderator})).items,[]);
    const catalog = await request('/api/exercises?q=fixture');
    assert.deepEqual(catalog.map(e=>[e.name,e.source]),[[names[0],'custom']]);
  });
});

test('Migration preserves existing profile values and recognizes completed profiles', async t => {
  const snapshot = `SELECT email, display_name, weight_kg, height_cm, gender, goal, birth_date::text
    FROM users WHERE email LIKE '%@legacy.test' ORDER BY email`;
  let before;
  const {db} = await journal(t, async (db,file) => {
    if (file!=='009_profile_completion.sql') return;
    await db.query(`INSERT INTO users(email,password_hash,display_name,weight_kg,height_cm,gender,goal,birth_date)
      VALUES ('complete@legacy.test','fixture','Анна',60,170,'Женский','Спина,Ноги','2000-01-02'),
             ('partial@legacy.test','fixture','Мария',70,NULL,NULL,'Ноги',NULL)`);
    before = (await db.query(snapshot)).rows;
  });
  assert.deepEqual((await db.query(snapshot)).rows,before);
  const flags = await db.query("SELECT profile_complete FROM users WHERE email LIKE '%@legacy.test' ORDER BY email");
  assert.deepEqual(flags.rows.map(row=>row.profile_complete),[true,false]);
});

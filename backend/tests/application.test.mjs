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
  async function register(email) {
    return request(auth+'register', {method:'POST', body:{email,password,remember:true}});
  }
  const owner = await register('owner@example.test');
  const other = await register('other@example.test');
  const ids = (await request('/api/exercises')).map(e => e.id);
  const sets = [{reps:8,weight_kg:20,completed:true},{reps:7,weight_kg:null,completed:false}];
  const entry = {name:'Strength',workout_date:'2026-03-15',exercises:
    ids.slice(0,2).map(exercise_id => ({exercise_id,sets}))};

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
      display_name:'Athlete',weight_kg:75,height_cm:175,birth_date:'2000-01-02',gender:'',goal:''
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

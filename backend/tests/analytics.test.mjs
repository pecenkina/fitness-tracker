import test from 'node:test';
import assert from 'node:assert/strict';
import {journal} from './fixture.mjs';

test('Analytics aggregates only performed sets within inclusive dates',async t=>{
  const {db,origin}=await journal(t);
  const login=await fetch(origin+'/api/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({email:'analytics@example.test',password:'Analytics fixture 42'})});
  const user=await login.json();
  await db.query('UPDATE users SET profile_complete=true WHERE id=$1',[user.id]);
  const headers={'Content-Type':'application/json',Cookie:login.headers.get('set-cookie').split(';')[0],'X-Forma-Account':String(user.id)};
  async function send(path,method='GET',body,status=200) {
    const response=await fetch(origin+'/api/local/'+path,{method,headers,body:JSON.stringify(body)});
    assert.equal(response.status,status);
    return status===204 ? undefined : response.json();
  }
  const ordinary=(await db.query("SELECT id FROM exercises WHERE NOT ('Гравитрон'=ANY(equipment)) ORDER BY id LIMIT 21")).rows;
  const assisted=(await db.query("SELECT id FROM exercises WHERE 'Гравитрон'=ANY(equipment) LIMIT 1")).rows[0];
  const entry={name:'Measurements',workout_date:'2026-03-01',duration_minutes:null,
    exercises:[{exercise_id:ordinary[0].id,sets:[
      {reps:8,weight_kg:20,completed:true},{reps:7,weight_kg:100,completed:false},
      {reps:2,weight_kg:null,completed:true} ]},
      {exercise_id:assisted.id,sets:[{reps:5,weight_kg:60,completed:true},{reps:5,weight_kg:30,completed:true}]}]};
  const {id}=await send('workouts','POST',entry,201);
  const historyPath='analytics/exercises/'+ordinary[0].id;
  let history=await send(historyPath);
  assert.equal(history.workouts.length,1);
  assert.equal(history.workouts[0].sets.length,2);
  assert.equal(history.workouts[0].repetitions,10);
  assert.equal(history.best,20);
  assert.equal(history.change,null);
  assert.equal((await send('analytics/exercises/'+assisted.id)).best,30);
  assert.equal((await send('analytics/exercises/'+ordinary[1].id)).workouts.length,0);
  await send('analytics/exercises/2147483647','GET',undefined,404);
  await send('analytics/exercises/invalid','GET',undefined,400);
  await send('workouts','POST',{...entry,workout_date:'2026-02-28',duration_minutes:90},201);
  await send('workouts','POST',{...entry,status:'draft',duration_minutes:60},201);
  const query='analytics?from=2026-03-01&to=2026-03-01&month=2026-03';
  let data=await send(query);
  assert.equal(data.count,1);assert.equal(data.minutes,null);assert.equal(data.volume,160);
  assert.equal(data.maxKg,20);
  assert.deepEqual(data.daily,[['2026-03-01',20]]);
  assert.deepEqual(data.exercises.find(e=>e.id===assisted.id).points,[['2026-03-01',30]]);
  assert.equal(data.ranking.length,1);
  assert.equal(data.repetitions.find(e=>e.id===ordinary[0].id).total,10);
  assert.equal(data.popular.find(e=>e.id===ordinary[0].id).count,1);
  const changed=structuredClone(entry);
  changed.exercises[0].sets[0].weight_kg=40;
  await send('workouts/'+id,'PUT',changed);
  assert.equal((await send(query)).volume,320);
  history=await send(historyPath);
  assert.equal(history.best,40);
  assert.equal(history.change,20);
  const filtered=await send(historyPath+'?from=2026-03-01&to=2026-03-01');
  assert.equal(filtered.workouts.length,1);
  assert.equal(filtered.change,null);
  assert.equal(filtered.workouts[0].maxWeight,40);
  await send('workouts/'+id,'DELETE',undefined,204);
  data=await send(query);
  assert.equal(data.count,0);assert.equal(data.volume,null);
  assert.equal((await send(historyPath)).best,20);
  assert.equal((await send(historyPath+'?from=2026-03-01')).workouts.length,0);
  await send('analytics?from=2026-02-30&to=2026-03-01&month=2026-03','GET',undefined,400);
  await send('analytics?from=2026-03-02&to=2026-03-01&month=2026-03','GET',undefined,400);
  await send('workouts','POST',{...entry,exercises:ordinary.map((e,i)=>({
    exercise_id:e.id,sets:[{reps:1,weight_kg:i,completed:true}]}))},201);
  const ranked=await send(query);
  assert.equal(ranked.ranking.length,20);
  assert.equal(ranked.ranking[0].kg,20);
  assert.equal(ranked.ranking.at(-1).kg,1);
  // A different session cannot select another user's data by adding a query parameter.
  const second=await fetch(origin+'/api/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({email:'other-analytics@example.test',password:'Analytics fixture 42'})});
  const other=await second.json();
  await db.query('UPDATE users SET profile_complete=true WHERE id=$1',[other.id]);
  const response=await fetch(origin+'/api/local/'+query+'&user_id='+user.id,{headers:{
    Cookie:second.headers.get('set-cookie').split(';')[0],'X-Forma-Account':String(other.id)}});
  assert.equal(response.status,200);
  assert.equal((await response.json()).count,0);
  const otherHistory=await fetch(origin+'/api/local/'+historyPath,{headers:{
    Cookie:second.headers.get('set-cookie').split(';')[0],'X-Forma-Account':String(other.id)}});
  assert.equal(otherHistory.status,200);
  assert.deepEqual((await otherHistory.json()).workouts,[]);
});

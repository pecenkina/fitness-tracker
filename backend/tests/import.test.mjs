import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {journal} from './fixture.mjs';
import {importExercises,fetchExercise} from '../catalog/exercisedb-import.mjs';

const raw=id=>({exerciseId:id,name:'Test source',instructions:['Source instructions'],
  equipments:['barbell'],targetMuscles:['pectorals'],secondaryMuscles:[],bodyParts:['chest']});
const request=async url=>({ok:true,json:async()=>({data:raw(url.split('/').at(-1))})});
const entry=(sourceKey,name)=>({sourceKey,name,description:'Проверенный русский текст.',difficulty:'beginner',
  equipment:['Штанга'],muscles:['Грудные мышцы']});

test('ExerciseDB import preserves catalog and handles retries, aliases and provider errors',async t=>{
  let pool;
  t.after(()=>pool?.end());
  const {db,origin}=await journal(t);
  pool=new pg.Pool(db.connectionParameters);
  const count=async()=>Number((await db.query('SELECT count(*) FROM exercises')).rows[0].count);
  const initial=await count();
  const bench=(await db.query("SELECT * FROM exercises WHERE name='Жим штанги лёжа'")).rows[0];
  const [linked]=await importExercises(pool,[{sourceKey:'EIeI8Vf',difficulty:'intermediate'}],request);
  assert.equal(linked.status,'linked');assert.equal(linked.id,bench.id);
  assert.equal(await count(),initial);
  assert.deepEqual((await db.query('SELECT * FROM exercises WHERE id=$1',[bench.id])).rows[0],bench);
  assert.equal((await importExercises(pool,[{sourceKey:'EIeI8Vf',difficulty:'intermediate'}],request))[0].status,'already_imported');
  const batch=[entry('fixture-new','Тест импорта')];
  const simultaneous=await Promise.all([importExercises(pool,batch,request),importExercises(pool,batch,request)]);
  assert.deepEqual(simultaneous.map(r=>r[0].status).sort(),['already_imported','created']);
  assert.equal(await count(),initial+1);
  const exerciseId=simultaneous[0][0].id;
  await importExercises(pool,[{...entry('fixture-alias','Другое название'),existing_id:exerciseId}],request);
  assert.equal(await count(),initial+1);
  await assert.rejects(importExercises(pool,[{sourceKey:'untranslated',difficulty:'beginner'}],request),/русские/);
  const invalid={...entry('invalid','Не должно сохраниться'),muscles:['Неизвестная мышца']};
  await assert.rejects(importExercises(pool,[entry('rollback','Откат'),invalid],request),/Неизвестные мышцы/);
  assert.equal(await count(),initial+1);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM exercise_sources WHERE source_key='rollback'")).rows[0].n,0);
  for(const status of [429,503,404]) {
    await assert.rejects(importExercises(pool,batch,async()=>({ok:false,status})),new RegExp(String(status)));
  }
  await assert.rejects(fetchExercise('x',async()=>({ok:true,json:async()=>({data:{exerciseId:'x'}})})),/некорректную/);
  await assert.rejects(importExercises(pool,batch,async()=>{throw Error('timeout')}),/timeout/);
  assert.equal(await count(),initial+1);
  assert.equal((await fetch(origin+'/api/exercises')).status,200);
  assert.equal((await (await fetch(origin+'/api/exercises/'+bench.id)).json()).exercisedb,true);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM exercise_submissions')).rows[0].n,0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from '../../frontend/node_modules/typescript/lib/typescript.js';

const source=await readFile(new URL('../../frontend/src/recommendations.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
const {recommend}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputText).toString('base64'));

const exercise=(id,region,equipment=[],difficulty='beginner')=>({
  id,name:'Exercise '+id,regions:[region],muscles:[region],equipment,difficulty,description:''
});
const catalog=[exercise(1,'Ноги'),exercise(2,'Ноги',['Штанга']),exercise(3,'Спина'),
  exercise(4,'Грудь'),exercise(5,'Ноги',[],'advanced'),exercise(6,'Спина',['Гантели','Скамья'])];
const workout=(id,sets=4,completed=true)=>({
  id,workout_date:'2026-03-'+String(id).padStart(2,'0'),status:'completed',
  exercises:[{exercise_id:1,sets:Array.from({length:sets},()=>({completed,reps:10,weight_kg:20}))}]
});

test('New users get goal exercises with difficulty and equipment selection',()=>{
  assert.deepEqual(recommend(catalog,[],['Ноги']).map(r=>r.exercise.id),[1,2,5]);
  assert.deepEqual(recommend(catalog,[],['Ноги'],{equipment:[]}).map(r=>r.exercise.id),[1,5]);
  assert.deepEqual(recommend(catalog,[],['Ноги'],{difficulty:'advanced'}).map(r=>r.exercise.id),[5]);
  assert.equal(recommend(catalog,[],['Спина'],{equipment:['Гантели']}).some(r=>r.exercise.id===6),false);
  assert.equal(recommend(catalog,[],['Спина'],{equipment:['Гантели','Скамья']}).some(r=>r.exercise.id===6),true);
});

test('History adds balance while keeping two goal slots and preferring variety',()=>{
  const rows=recommend(catalog,[workout(1)],['Ноги']);
  assert.deepEqual(rows.slice(0,2).map(r=>r.exercise.id),[2,5]);
  assert.equal(rows[2].exercise.regions[0],'Спина');
  assert.match(rows[2].reason,/Для баланса нагрузки/);
  assert.match(rows[0].reason,/По твоей цели/);
  assert.equal(new Set(rows.map(r=>r.exercise.id)).size,rows.length);
});

test('Only last six performed workouts count, with legacy completion and recent load',()=>{
  const history=Array.from({length:6},(_,i)=>workout(i+2));
  assert.deepEqual(recommend(catalog,[workout(1,100),...history],['Ноги']),recommend(catalog,history, ['Ноги']));
  assert.deepEqual(recommend(catalog,[workout(10,100,false)],['Ноги']),recommend(catalog,[],['Ноги']));
  assert.deepEqual(recommend(catalog,[{...workout(10),status:'draft'}],['Ноги']),recommend(catalog,[],['Ноги']));
  const legacy=workout(2);legacy.exercises[0].sets.forEach(s=>delete s.completed);
  assert.deepEqual(recommend(catalog,[legacy],['Ноги']),recommend(catalog,[workout(2)],['Ноги']));
  const sameGoals=[exercise(1,'Ноги'),exercise(2,'Спина')];
  const back=id=>({...workout(id,1),exercises:[{exercise_id:2,sets:[{completed:true,reps:10,weight_kg:null}]}]});
  assert.equal(recommend(sameGoals,[back(1),back(2),workout(3,1),workout(4,1)],['Ноги','Спина'])[0].exercise.id,2);
  assert.equal(recommend(sameGoals,[workout(1,1),workout(2,1),back(3),back(4)],['Ноги','Спина'])[0].exercise.id,1);
});

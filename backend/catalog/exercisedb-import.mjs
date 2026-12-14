import {localizeExercise} from './exercisedb-ru.mjs';

export async function fetchExercise(id, request=fetch) {
  if(typeof id!=='string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id))throw Error('Некорректный ExerciseDB ID.');
  const response=await request('https://oss.exercisedb.dev/api/v1/exercises/'+id,{signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw Error('ExerciseDB HTTP '+response.status+'. Повторите импорт позже.');
  const {data}=await response.json();
  const validList=value=>Array.isArray(value) && value.length<=100 &&
    value.every(item=>typeof item==='string' && item.length<=2000);
  if(data?.exerciseId!==id || typeof data.name!=='string' || data.name.length>500 ||
    !['instructions','targetMuscles','secondaryMuscles','bodyParts','equipments'].every(key=>validList(data[key]))) {
    throw Error('ExerciseDB вернул некорректную карточку '+id);
  }
  return data;
}

const normalize=name=>name.trim().toLocaleLowerCase('ru').replaceAll('ё','е').replace(/\s+/g,' ');
const russian=value=>typeof value==='string' && value.trim().length>0 && /[а-яё]/i.test(value);

function translatedEntry(entry,raw) {
  const local=localizeExercise(raw);
  const name=entry.name ?? local.name.ru;
  const description=entry.description ?? local.instructions.ru?.join('\n');
  const equipment=entry.equipment ?? local.equipment.map(item=>item.ru);
  const muscles=entry.muscles ?? [...local.targetMuscles,...local.secondaryMuscles].map(item=>item.ru);
  if(!russian(name) || name.length>120 || !russian(description) || description.length>10000 ||
    !Array.isArray(equipment) || equipment.length>20 || !equipment.every(v=>russian(v) && v.length<=120) ||
    !Array.isArray(muscles) || !muscles.length || muscles.length>30 || !muscles.every(v=>russian(v) && v.length<=120) ||
    !['beginner','intermediate','advanced'].includes(entry.difficulty)) {
    throw Error('Нужны проверенные русские поля и difficulty для '+entry.sourceKey);
  }
  return {name:name.trim(),description:description.trim(),equipment:[...new Set(equipment)],muscles:[...new Set(muscles)],difficulty:entry.difficulty};
}

// Fetch and validate the entire small batch before opening a database transaction.
export async function importExercises(pool,entries,request=fetch) {
  if(!Array.isArray(entries) || !entries.length || entries.length>20 ||
      entries.some(e=>!e || typeof e!=='object') ||
      new Set(entries.map(e=>e.sourceKey)).size!==entries.length) {
    throw Error('Укажите от 1 до 20 уникальных карточек в JSON-массиве.');
  }
  const prepared=[];
  for(const entry of entries) {
    const raw=await fetchExercise(entry.sourceKey,request);
    prepared.push({entry,raw,local:translatedEntry(entry,raw)});
  }
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialize catalog writers, including moderation inserts, while resolving aliases.
    await client.query('LOCK TABLE exercises IN SHARE ROW EXCLUSIVE MODE');
    const {rows:catalog}=await client.query('SELECT id,name,source,source_key FROM exercises ORDER BY id');
    const results=[];
    for(const {entry,raw,local} of prepared) {
      const known=await client.query('SELECT exercise_id FROM exercise_sources WHERE source=$1 AND source_key=$2',['exercisedb',entry.sourceKey]);
      if(known.rowCount){results.push({sourceKey:entry.sourceKey,id:known.rows[0].exercise_id,status:'already_imported'});continue;}
      let existing;
      if(entry.existing_id!==undefined) {
        if(!Number.isSafeInteger(entry.existing_id) || entry.existing_id<=0)throw Error('Некорректный existing_id.');
        existing=catalog.find(e=>e.id===entry.existing_id);
        if(!existing)throw Error('Упражнение existing_id не найдено.');
      } else {
        const matches=catalog.filter(e=>(e.source==='exercisedb' && e.source_key===entry.sourceKey) || normalize(e.name)===normalize(local.name));
        if(matches.length>1)throw Error('Неоднозначное совпадение. Укажите existing_id для '+entry.sourceKey);
        existing=matches[0];
      }
      let id=existing?.id;
      if(id===undefined) {
        const groups=await client.query('SELECT id,name FROM muscle_groups WHERE name=ANY($1::text[])',[local.muscles]);
        if(groups.rowCount!==local.muscles.length)throw Error('Неизвестные мышцы в '+entry.sourceKey+'. Используйте названия локального справочника.');
        const added=await client.query(`INSERT INTO exercises(name,description,difficulty,equipment,source,source_key)
          VALUES($1,$2,$3,$4,'exercisedb',$5) RETURNING id`,
          [local.name,local.description,local.difficulty,local.equipment,entry.sourceKey]);
        id=added.rows[0].id;
        await client.query('INSERT INTO exercise_muscles(exercise_id,muscle_id) SELECT $1,unnest($2::int[])',[id,groups.rows.map(g=>g.id)]);
        catalog.push({id,name:local.name,source:'exercisedb',source_key:entry.sourceKey});
      }
      await client.query('INSERT INTO exercise_sources(source,source_key,exercise_id,original) VALUES($1,$2,$3,$4)',
        ['exercisedb',entry.sourceKey,id,raw]);
      results.push({sourceKey:entry.sourceKey,id,status:existing?'linked':'created'});
    }
    await client.query('COMMIT');
    return results;
  }catch(error){await client.query('ROLLBACK');throw error;}
  finally{client.release();}
}

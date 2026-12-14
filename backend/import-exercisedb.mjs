import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {importExercises} from './catalog/exercisedb-import.mjs';

const file=process.argv[2];
if(!file)throw Error('Укажите путь к JSON-файлу переведённых карточек.');
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:4000});
try {
  const contents=await readFile(file,'utf8');
  if(Buffer.byteLength(contents)>500_000)throw Error('Файл импорта должен быть меньше 500 КБ.');
  const results=await importExercises(pool,JSON.parse(contents.replace(/^\uFEFF/,'')));
  console.log(JSON.stringify(results,null,2));
}catch(error){
  console.error(error instanceof Error ? error.message : 'Импорт завершился ошибкой.');
  process.exitCode=1;
}finally{await pool.end();}

import express from 'express';
import {randomUUID} from 'node:crypto';

export function community(db){
  const router=express.Router();
  router.get('/moderation',async(req,res)=>{
    if(!req.account.moderator) return res.sendStatus(403);
    const after=Number(req.query.after ?? 0);
    if(!Number.isSafeInteger(after) || after<0)return res.sendStatus(400);
    const rows=await db.query("SELECT id,name,description,equipment,muscle,difficulty FROM exercise_submissions WHERE status='pending' AND id>$1 ORDER BY id LIMIT 26",[after]);
    res.json({items:rows.rows.slice(0,25),more:rows.rowCount>25});
  });
  router.post('/moderation/:id/:decision',async(req,res)=>{
    if(!req.account.moderator) return res.sendStatus(403);
    if(!req.account.recent)return res.status(428).json({error:'Подтвердите пароль модератора.'});
    const {id,decision}=req.params;
    if(!/^\d{1,9}$/.test(id) || !['approve','reject'].includes(decision)) return res.sendStatus(400);
    const client=await db.connect();
    try{
      await client.query('BEGIN');
      const result=await client.query(`UPDATE exercise_submissions SET status=$2 WHERE id=$1 AND status='pending' RETURNING *`,
        [id,decision==='approve'?'approved':'rejected']);
      if(!result.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Заявка уже обработана.'})}
      if(decision==='approve'){
        const {name,description,equipment,muscle,difficulty}=result.rows[0];
        const move=await client.query(`INSERT INTO exercises(name,description,equipment,difficulty,source,source_key)
          VALUES($1,$2,$3,$4,'custom',$5) RETURNING id`,
          [name,description,equipment?[equipment]:[],difficulty,name.toLocaleLowerCase('ru').replaceAll('ё','е')]);
        await client.query('INSERT INTO exercise_muscles SELECT $1,id FROM muscle_groups WHERE name=$2',[move.rows[0].id,muscle]);
      }
      await client.query('COMMIT');
      res.sendStatus(204);
    }catch(error){
      await client.query('ROLLBACK');
      if(error.code==='23505') return res.status(409).json({error:'Упражнение уже опубликовано. Можно отклонить дубликат.'});
      throw error;
    }finally{client.release()}
  });
  router.post('/workouts/:id/share',async(req,res)=>{
    const result=await db.query(`INSERT INTO workout_shares(token,workout_id)
      SELECT $1,id FROM workouts WHERE id::text=$2 AND user_id=$3 AND status='completed'
      ON CONFLICT(workout_id) DO UPDATE SET
        token=CASE WHEN workout_shares.expires_at<=now() THEN excluded.token ELSE workout_shares.token END,
        expires_at=CASE WHEN workout_shares.expires_at<=now() THEN excluded.expires_at ELSE workout_shares.expires_at END
      RETURNING token`,
      [randomUUID(),req.params.id,req.account.id]);
    if(!result.rowCount) return res.status(404).json({error:'Тренировка не найдена.'});
    res.json(result.rows[0]);
  });
  router.delete('/workouts/:id/share',async(req,res)=>{
    await db.query(`DELETE FROM workout_shares s USING workouts w WHERE s.workout_id=w.id AND w.id::text=$1 AND w.user_id=$2`,
      [req.params.id,req.account.id]);
    res.sendStatus(204);
  });
  router.post('/shares/:token/import',async(req,res)=>{
    const result=await db.query(`WITH source AS (
      SELECT w.*,s.token FROM workout_shares s JOIN workouts w ON w.id=s.workout_id WHERE s.token::text=$1 AND s.expires_at>now() AND w.status='completed'
    ), receipt AS (
      INSERT INTO workout_imports SELECT token,$2 FROM source WHERE user_id<>$2 ON CONFLICT DO NOTHING RETURNING token
    ), copy AS (
      INSERT INTO workouts(user_id,name,workout_date,duration_minutes,status)
      SELECT $2,name,CURRENT_DATE,duration_minutes,'draft' FROM source JOIN receipt USING(token) RETURNING id
    ), moves AS (
      SELECT e.* FROM workout_exercises e JOIN source ON source.id=e.workout_id
    ), inserted AS (
      INSERT INTO workout_exercises(workout_id,exercise_id,position,completed)
      SELECT copy.id,m.exercise_id,m.position,false FROM copy CROSS JOIN moves m RETURNING id,position
    ), sets AS (
      INSERT INTO workout_sets(workout_exercise_id,position,reps,weight_kg,completed)
      SELECT i.id,s.position,s.reps,s.weight_kg,false FROM inserted i JOIN moves m USING(position)
      JOIN workout_sets s ON s.workout_exercise_id=m.id
    ) SELECT user_id=$2 AS own, EXISTS(SELECT FROM copy) AS added FROM source`,[req.params.token,req.account.id]);
    if(!result.rowCount) return res.status(404).json({error:'Ссылка недействительна или тренировка удалена.'});
    res.json(result.rows[0]);
  });
  return router;
}

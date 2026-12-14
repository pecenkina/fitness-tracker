import express from 'express';

function validDate(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value+'T00:00:00Z');
  return Number.isFinite(+date) && date.toISOString().slice(0,10)===value;
}

export function analytics(db) {
  const router = express.Router();
  router.get('/exercises/:id',async (req,res)=>{
    const {id}=req.params;
    const {from,to}=req.query;
    if (!/^[1-9]\d{0,9}$/.test(id) || Number(id)>2147483647 ||
        (from!==undefined && !validDate(from)) || (to!==undefined && !validDate(to)) ||
        (from && to && from>to)) {
      return res.status(400).json({error:'Проверьте упражнение и границы периода.'});
    }
    const {rows}=await db.query(`SELECT e.id,e.name,'Гравитрон'=ANY(e.equipment) AS assisted,
      h.workout_id,h.workout_name,h.date,h.reps,h.weight
      FROM exercises e LEFT JOIN (
        SELECT we.exercise_id,w.id AS workout_id,w.name AS workout_name,
          to_char(w.workout_date,'YYYY-MM-DD') AS date,s.reps,s.weight_kg::float8 AS weight,
          we.position AS exercise_position,s.position AS set_position
        FROM workouts w JOIN workout_exercises we ON we.workout_id=w.id
        JOIN workout_sets s ON s.workout_exercise_id=we.id AND s.completed
        WHERE w.user_id=$2 AND w.status='completed'
      ) h ON h.exercise_id=e.id WHERE e.id=$1
      ORDER BY h.date,h.workout_id,h.exercise_position,h.set_position`,[id,req.account.id]);
    if (!rows.length) return res.status(404).json({error:'Упражнение не найдено.'});
    const {name,assisted}=rows[0];
    const workouts=new Map();
    let best=null;
    for (const row of rows) {
      if (row.workout_id===null) continue;
      if (row.weight!==null) best=best===null ? row.weight :
        assisted ? Math.min(best,row.weight) : Math.max(best,row.weight);
      if ((from && row.date<from) || (to && row.date>to)) continue;
      const workout=workouts.get(row.workout_id) ?? {
        id:row.workout_id,name:row.workout_name,date:row.date,sets:[],repetitions:0,maxWeight:null,bestWeight:null};
      workout.sets.push({reps:row.reps,weight:row.weight});
      workout.repetitions+=row.reps;
      if (row.weight!==null) {
        workout.maxWeight=Math.max(workout.maxWeight??row.weight,row.weight);
        workout.bestWeight=workout.bestWeight===null ? row.weight :
          assisted ? Math.min(workout.bestWeight,row.weight) : Math.max(workout.bestWeight,row.weight);
      }
      workouts.set(workout.id,workout);
    }
    const dates=new Map();
    for (const row of workouts.values()) {
      if (row.bestWeight===null) continue;
      const previous=dates.get(row.date) ?? row.bestWeight;
      dates.set(row.date,assisted ? Math.min(previous,row.bestWeight) : Math.max(previous,row.bestWeight));
    }
    const points=[...dates];
    const change=points.length<2 ? null : points.at(-1)[1]-points[0][1];
    res.set('Cache-Control','no-store').json({id:Number(id),name,assisted,best,change,points,
      workouts:[...workouts.values()].reverse()});
  });
  router.get('/',async (req,res) => {
    const {from,to,month} = req.query;
    if (!validDate(from) || !validDate(to) || from>to ||
        typeof month!=='string' || !validDate(month+'-01')) {
      return res.status(400).json({error:'Укажите корректные границы периода и месяц.'});
    }
    // A single statement gives every aggregate the same database snapshot.
    const {rows} = await db.query(`SELECT w.id,w.name,w.duration_minutes,
      to_char(w.workout_date,'YYYY-MM-DD') AS date,
      e.id AS exercise_id,e.name AS exercise_name,e.equipment,
      ARRAY(SELECT m.name FROM exercise_muscles em JOIN muscle_groups m ON m.id=em.muscle_id
        WHERE em.exercise_id=e.id ORDER BY m.name) AS muscles,
      s.reps,s.weight_kg::float8 AS weight
      FROM workouts w
      LEFT JOIN workout_exercises we ON we.workout_id=w.id
      LEFT JOIN workout_sets s ON s.workout_exercise_id=we.id AND s.completed
      LEFT JOIN exercises e ON e.id=we.exercise_id
      WHERE w.user_id=$1 AND w.status='completed'
        AND (w.workout_date BETWEEN $2::date AND $3::date OR
          to_char(w.workout_date,'YYYY-MM')=$4)
      ORDER BY w.workout_date,w.id,we.position,s.position`,[req.account.id,from,to,month]);
    const workouts = new Map(), exercises = new Map(), daily = new Map(), muscles = new Map(), frequency = new Map();
    let volume=null, maxKg=null;
    for (const row of rows) {
      if (row.reps===null) continue;
      if (row.date.startsWith(month)) {
        const item=frequency.get(row.exercise_id) ?? {id:row.exercise_id,name:row.exercise_name,workouts:new Set()};
        item.workouts.add(row.id);
        frequency.set(item.id,item);
      }
      if (row.date<from || row.date>to) continue;
      workouts.set(row.id,row.duration_minutes);
      const assisted=row.equipment.includes('Гравитрон');
      const item=exercises.get(row.exercise_id) ?? {id:row.exercise_id,name:row.exercise_name,assisted,total:0,dates:new Map()};
      item.total+=row.reps;
      exercises.set(item.id,item);
      if (row.weight===null) continue;
      const previous=item.dates.get(row.date) ?? row.weight;
      item.dates.set(row.date,assisted ? Math.min(previous,row.weight) : Math.max(previous,row.weight));
      if (assisted) continue;
      const work=row.weight*row.reps;
      volume=(volume??0)+work;
      maxKg=Math.max(maxKg??0,row.weight);
      const groups=row.muscles.length ? row.muscles : ['Не указано'];
      for (const group of groups) muscles.set(group,(muscles.get(group)??0)+work/groups.length);
      if (row.weight>0) {
        const day=daily.get(row.date) ?? {sum:0,count:0};
        day.sum+=row.weight; day.count++;
        daily.set(row.date,day);
      }
    }
    const items=[...exercises.values()];
    const byName=(a,b)=>a.name.localeCompare(b.name,'ru') || a.id-b.id;
    const durations=[...workouts.values()].filter(v=>v!==null);
    res.set('Cache-Control','no-store').json({
      count:workouts.size, minutes:durations.length ? durations.reduce((a,b)=>a+b,0) : null,
      volume,maxKg,
      daily:[...daily].map(([date,d])=>[date,d.sum/d.count]),
      exercises:items.filter(e=>e.dates.size).map(({dates,...e})=>({...e,points:[...dates]})),
      muscles:[...muscles].filter(([,v])=>v>0).sort((a,b)=>b[1]-a[1]),
      popular:[...frequency.values()].map(({workouts,...e})=>({...e,count:workouts.size}))
        .sort((a,b)=>b.count-a.count || byName(a,b)).slice(0,5),
      repetitions:items.map(e=>({id:e.id,name:e.name,total:e.total}))
        .sort((a,b)=>b.total-a.total || byName(a,b)).slice(0,5),
      ranking:items.filter(e=>!e.assisted && e.dates.size)
        .map(e=>({id:e.id,name:e.name,kg:Math.max(...e.dates.values())}))
        .sort((a,b)=>b.kg-a.kg || byName(a,b)).slice(0,20)
    });
  });
  return router;
}

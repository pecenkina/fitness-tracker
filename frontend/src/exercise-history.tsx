import {useEffect,useState} from 'react';
import {api} from './session';
import {Trend} from './overview';

type History = {
  id:number;name:string;assisted:boolean;best:number|null;change:number|null;points:[string,number][];
  workouts:{id:number;name:string;date:string;repetitions:number;maxWeight:number|null;bestWeight:number|null;
    sets:{reps:number;weight:number|null}[]}[];
};
const weight=(value:number|null)=>value===null?'—':value.toLocaleString('ru-RU')+' кг';

export function ExerciseHistory({id,onClose}:{id:number;onClose:()=>void}) {
  const [from,setFrom]=useState('');
  const [to,setTo]=useState('');
  const [data,setData]=useState<History>();
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setData(undefined);setError('');
    if(from && to && from>to){setError('Начало периода должно быть раньше его окончания.');return}
    const query=new URLSearchParams();
    if(from)query.set('from',from);
    if(to)query.set('to',to);
    api('/api/local/analytics/exercises/'+id+'?'+query,{signal:controller.signal})
      .then(async response=>{
        const body=await response.json();
        if(!response.ok)throw Error(body.error);
        if(!controller.signal.aborted)setData(body);
      }).catch(e=>{if(!controller.signal.aborted)setError(e.message)});
    return ()=>controller.abort();
  },[id,from,to,revision]);
  return <section aria-label="История результатов упражнения">
    <button onClick={onClose}>← В каталог</button>
    <h2>{data?.name ?? 'История результатов'}</h2>
    <div className="period">
      <label>С<input aria-label="История с даты" type="date" value={from} max={to} onChange={e=>setFrom(e.target.value)}/></label>
      <label>По<input aria-label="История по дату" type="date" value={to} min={from} onChange={e=>setTo(e.target.value)}/></label>
      <button onClick={()=>{setFrom('');setTo('')}}>За всё время</button>
      <button onClick={()=>setRevision(n=>n+1)}>Обновить</button>
    </div>
    {error ? <p role="alert">{error}</p> : !data ? <p role="status">Загружаем историю…</p> : <>
      <div className="stats">
        <section className="tile"><span>{data.assisted?'Лучший противовес за всё время':'Лучший вес за всё время'}</span><strong>{weight(data.best)}</strong></section>
        <section className="tile"><span>Изменение за период</span><strong>{data.change!==null && data.change>0?'+':''}{weight(data.change)}</strong></section>
      </div>
      <section className="card"><h3>Динамика рабочего веса</h3>
        <p>{data.assisted?'Минимальный противовес по датам. Уменьшение означает улучшение.':'Максимальный вес по датам.'} Изменение рассчитано между первой и последней датами с указанным весом.</p>
        <Trend points={data.points} label={data.assisted?'Противовес по датам':'Рабочий вес по датам'}/>
      </section>
      {!data.workouts.length && <p>За этот период выполненных подходов нет.</p>}
      {data.workouts.map(workout=><article className="card" key={workout.id}>
        <h3>{new Date(workout.date+'T12:00:00').toLocaleDateString('ru-RU')} · {workout.name}</h3>
        <p>Подходов — {workout.sets.length} · Повторений — {workout.repetitions}</p>
        <p>{data.assisted?'Максимальный противовес':'Максимальный вес'} — {weight(workout.maxWeight)}
          {data.assisted && <> · Минимальный противовес — {weight(workout.bestWeight)}</>}</p>
        <ol>{workout.sets.map((set,index)=><li key={index}>{set.reps} повт. · {data.assisted?'Противовес ':''}{weight(set.weight)}</li>)}</ol>
      </article>)}
    </>}
  </section>;
}

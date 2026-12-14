import {useEffect,useState} from 'react';
import {api} from './session';
import type {Workout} from './main';

const format = (value: number) => value.toLocaleString('ru-RU', {maximumFractionDigits:2});
const swatches = ['#34875b','#82bc98','#b3d3bd','#b5a0d0','#578980','#7b8574'];
const dayLabel = (date: string) => new Date(date+'T12:00').toLocaleDateString('ru-RU',{day:'numeric',month:'short'});

export function Trend({points,label}: {label:string; points: [string,number][]}) {
  if (!points.length) return <p className="empty">Укажите вес в подходах, чтобы увидеть динамику.</p>;
  const peak = Math.max(1,...points.map(([,kg]) => kg));
  const day = (date: string) => Date.parse(date+'T00:00Z')/86400000;
  const first = day(points[0][0]), last = day(points[points.length-1][0]);
  const x = (date: string) => first === last ? 172 : 40+(day(date)-first)/(last-first)*270;
  const y = (kg: number) => 120-kg/peak*90;
  return <><svg viewBox="0 0 330 150" className="trend" role="img" aria-label={label+': '+points.map(([d,v])=>dayLabel(d)+' — '+format(v)+' кг').join(', ')}>
    {[0,.5,1].map(f => <g key={f}><line x1="40" x2="310" y1={y(peak*f)} y2={y(peak*f)} stroke="#dde7e0"/>
      <text x="34" y={y(peak*f)+3} textAnchor="end">{format(peak*f)}</text></g>)}
    <polyline points={points.map(([d,v]) => x(d)+','+y(v)).join(' ')} fill="none" stroke="#33885a" strokeWidth="2.4"/>
    {points.map(([d,v]) => <circle key={d} cx={x(d)} cy={y(v)} r="4" fill="#33885a"><title>{dayLabel(d)} · {format(v)} кг</title></circle>)}
    <text x={x(points[0][0])} y="141" textAnchor="middle">{dayLabel(points[0][0])}</text>
    {last!==first && <text x="310" y="141" textAnchor="middle">{dayLabel(points[points.length-1][0])}</text>}</svg></>;
}

type Summary = {
  count:number; minutes:number|null; volume:number|null; maxKg:number|null;
  daily:[string,number][]; muscles:[string,number][];
  exercises:{id:number;name:string;assisted:boolean;points:[string,number][]}[];
  popular:{id:number;name:string;count:number}[];
  repetitions:{id:number;name:string;total:number}[];
  ranking:{id:number;name:string;kg:number}[];
};

export function Overview({history,month,from,to,openJournal}: {from:string;to:string; history: Workout[]; month: string; openJournal: (id?: number)=>void}) {
  const [choice,setChoice] = useState('');
  const [expanded,setExpanded] = useState(false);
  const [data,setData] = useState<Summary>();
  const [error,setError] = useState('');
  const [retry,setRetry] = useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setData(undefined);setError('');
    if (!from || !to || from>to) {setError('Укажите начало и конец периода.');return}
    const query=new URLSearchParams({from,to,month});
    api('/api/local/analytics?'+query,{signal:controller.signal})
      .then(async response=>{
        const body=await response.json();
        if (!response.ok) throw Error(body.error);
        if (!controller.signal.aborted) setData(body);
      }).catch(e=>{if (!controller.signal.aborted) setError(e.message)});
    return ()=>controller.abort();
  },[from,to,month,history,retry]);
  if (error) return <p role="alert">{error} <button onClick={()=>setRetry(n=>n+1)}>Повторить</button></p>;
  if (!data) return <p role="status">Загружаем аналитику…</p>;
  const {volume,minutes,maxKg}=data;
  const options=data.exercises;
  const chosen=options.find(e=>String(e.id)===choice);
  const trendLabel=!chosen ? 'Средний вес выполненного подхода с отягощением по дням, кг'
    : chosen.assisted ? 'Минимальный противовес по датам, кг' : 'Максимальный вес по датам, кг';
  const points=chosen?.points ?? data.daily;
  const muscleRows=data.muscles;
  const popular=data.popular;
  const topReps=data.repetitions;
  let angle=0;
  const stops=muscleRows.map(([,v],i)=>{const start=angle;angle+=v/(volume||1)*360;return swatches[i%swatches.length]+' '+start+'deg '+angle+'deg'});
  const top=data.ranking.slice(0,expanded?20:5);
  const stats=[['Тренировки',format(data.count)],['Общий объём',volume===null?'—':format(volume)+' кг'],
    ['Время занятий',minutes===null?'—':format(minutes)+' мин'],['Макс. вес',maxKg===null?'—':format(maxKg)+' кг']];
  return <><div className="stats">{stats.map(([label,value])=><section className="tile" key={label}><span>{label}</span><strong>{value}</strong></section>)}</div>
    <div className="dashboard"><section className="card"><h2>Прогресс рабочего веса</h2>
      <p className="muted">{trendLabel}</p>
      {!!options.length && <select aria-label="Упражнение для графика" value={chosen?.id ?? ''} onChange={e=>setChoice(e.target.value)}><option value="">Все упражнения</option>{options.map(e=><option key={e.id} value={e.id}>{e.name}</option>)}</select>}
      <Trend points={points} label={trendLabel}/></section>
    <section className="card"><h2>Нагрузка по мышцам</h2><p className="muted">Доля тренировочного объёма</p>
      {muscleRows.length ? <div className="allocation"><div aria-hidden="true" className="ring" style={{background:'conic-gradient('+stops.join(',')+')'}}/>
      <ul>{muscleRows.map(([name,v],i)=><li key={name}><i style={{background:swatches[i%swatches.length]}}/>{name} <b>{format(v/(volume||1)*100)}%</b></li>)}</ul></div> : <p className="empty">Для расчёта нужен хотя бы один подход с отягощением.</p>}</section>
    <section className="card"><div className="line"><h2>Последние тренировки</h2><button className="link" onClick={()=>openJournal()}>Все записи →</button></div>
      {history.slice(0,3).map(w=><button key={w.id} className="data-row" onClick={()=>openJournal(w.id)}><b>{w.name}</b><span>{dayLabel(w.workout_date)} →</span></button>)}
      {!history.length && <p className="empty">Здесь появится первая сохранённая тренировка.</p>}</section>
    <section className="card"><h2>Популярные упражнения за месяц</h2>
      <p className="muted">Число тренировок за {new Date(month + '-01T12:00').toLocaleDateString('ru-RU', {month: 'long', year: 'numeric'})}</p>
      {popular.map(item => <div className="data-row" key={item.id}><span>{item.name}</span><b>{item.count}</b></div>)}
      {!popular.length && <p className="empty">В этом месяце пока нет выполненных подходов.</p>}
    </section>
    <section className="card"><h2>Топ упражнений по повторениям</h2>
      <p className="muted">Сумма повторений в выполненных подходах за выбранный период</p>
      {topReps.map(item=><div className="data-row" key={item.id}><span>{item.name}</span><b>{format(item.total)} повт.</b></div>)}
      {!topReps.length && <p className="empty">За этот период пока нет выполненных подходов.</p>}</section>
    <section className="card"><h2>Топ-20 по рабочему весу</h2><p className="muted">По максимальному весу за период</p>
      {top.map(e=><div className="data-row" key={e.id}><span>{e.name}</span><b>{format(e.kg)} кг</b></div>)}
      {data.ranking.length>5 && <button onClick={()=>setExpanded(!expanded)}>{expanded?'Свернуть':'Показать все ('+data.ranking.length+')'}</button>}
      {!top.length && <p className="empty">Пока нет подходов с указанным весом.</p>}</section></div></>;
}

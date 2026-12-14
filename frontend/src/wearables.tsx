import {useEffect, useState} from 'react';
import {api} from './session';

type Provider = {provider:string; title:string; available:boolean; connected:boolean;
  unavailable_reason:string; last_sync_at:string|null; last_error:string};
type Sample = {metric:string; local_date:string; value:number; provider:string};
const today = () => new Date().toLocaleDateString('sv-SE');
const weekStart = () => {const date = new Date(); date.setDate(date.getDate()-6); return date.toLocaleDateString('sv-SE')};
const message = (error:unknown) => error instanceof Error ? error.message : 'Не удалось выполнить запрос.';
async function request<T>(url:string, options?:RequestInit):Promise<T> {
  const response = await api(url,options);
  if (!response.ok) {
    const body = await response.json().catch(()=>({}));
    throw Error(body.error || 'Не удалось выполнить запрос.');
  }
  return response.status === 204 ? undefined as T : response.json();
}

export function Wearables() {
  const [list,setList] = useState<Provider[]>([]);
  const [loading,setLoading] = useState(true), [loadError,setLoadError] = useState('');
  const [busy,setBusy] = useState(false), [notice,setNotice] = useState('');
  const [revision,setRevision] = useState(0), [retry,setRetry] = useState(0);
  useEffect(()=>{
    const controller = new AbortController();
    setLoading(true); setLoadError('');
    request<Provider[]>('/api/local/wearables',{signal:controller.signal})
      .then(data=>{if(!controller.signal.aborted)setList(data)})
      .catch(error=>{if(!controller.signal.aborted)setLoadError(message(error))})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false)});
    return ()=>controller.abort();
  },[retry]);
  useEffect(()=>{
    if (!/^#wearables=(connected|error)$/.test(location.hash)) return;
    setNotice(location.hash === '#wearables=connected'
      ? 'Сервис подключён. Нажмите «Синхронизировать», чтобы загрузить показатели.'
      : 'Не удалось подключить сервис. Повторите подключение из этого аккаунта.');
    history.replaceState(null,'',location.pathname+location.search);
  },[]);
  async function action(provider:Provider, kind:'connect'|'sync'|'disconnect') {
    if (kind==='disconnect' && !window.confirm(`Отключить ${provider.title} и удалить его импортированные показатели из FORMA? Тренировки журнала сохранятся.`)) return;
    setBusy(true);setNotice('');
    try {
      const path='/api/local/wearables/'+provider.provider;
      if (kind==='connect') {
        const {url}=await request<{url:string}>(path+'/connect',{method:'POST'});
        location.assign(url);
        return;
      }
      if (kind==='sync') {
        const {imported}=await request<{imported:number}>(path+'/sync?days=7&to='+today(),{method:'POST'});
        setNotice(imported ? `Синхронизация завершена. Сохранено или обновлено показателей: ${imported}.`
          : 'Синхронизация завершена. Новых данных за последние 7 дней нет. Сначала синхронизируйте устройство с Polar Flow.');
      } else {
        const result=await request<{warning:string}>(path,{method:'DELETE'});
        setNotice(result.warning || 'Сервис отключён, импортированные показатели удалены.');
      }
      setRevision(value=>value+1);setRetry(value=>value+1);
    } catch(error) {setNotice(message(error));setRetry(value=>value+1)}
    finally {setBusy(false)}
  }
  return <>
    <section className="card wearables" aria-label="Фитнес-сервисы">
      <h2>Фитнес-сервисы</h2>
      <p>Подключите Polar Flow и синхронизируйте браслет с приложением Polar. Затем загрузите сюда показатели за последние 7 дней.</p>
      {loading && <p role="status">Загружаем список сервисов…</p>}
      {loadError && <p role="alert">{loadError} <button onClick={()=>setRetry(value=>value+1)}>Повторить</button></p>}
      {!loadError && list.map(provider=><article className="wearable-provider" key={provider.provider}>
        <div><h3>{provider.title}</h3>
          <p>{provider.connected ? 'Подключён' : 'Не подключён'}
            {provider.last_sync_at && ' · Обновлено: '+new Date(provider.last_sync_at).toLocaleString('ru-RU')}</p>
          {provider.provider==='demo' && <p>Искусственные данные для проверки интерфейса. Они не отражают вашу активность.</p>}
          {provider.unavailable_reason && <p>{provider.unavailable_reason}</p>}
          {provider.last_error && <p role="alert">{provider.last_error}</p>}
        </div>
        <div className="wearable-actions">
          <button disabled={busy || !provider.available} onClick={()=>action(provider,'connect')}>
            {provider.connected ? 'Переподключить' : 'Подключить'}</button>
          {provider.connected && <>
            <button disabled={busy || !provider.available} onClick={()=>action(provider,'sync')}>Синхронизировать</button>
            <button disabled={busy} onClick={()=>action(provider,'disconnect')}>Отключить</button>
          </>}
        </div>
      </article>)}
      {busy && <p role="status">Выполняем операцию…</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
    <DailyActivity from={weekStart()} to={today()} revision={revision}/>
  </>;
}

const shown:[string,string,string][] = [
  ['steps','Шаги',''], ['active_minutes','Активность','мин'], ['distance_m','Дистанция','м'],
  ['calories_active','Активные калории','ккал'], ['calories_total','Всего калорий','ккал'],
  ['activity_percent','Цель активности','%'], ['heart_rate_min','Пульс мин.','уд/мин'],
  ['heart_rate_avg','Пульс сред.','уд/мин'], ['heart_rate_max','Пульс макс.','уд/мин'],
  ['sleep_minutes','Сон','мин'], ['sleep_score','Оценка сна',''], ['spo2_percent','SpO₂','%']
];
export function DailyActivity({from,to,revision=0}:{from:string;to:string;revision?:number}) {
  const [rows,setRows] = useState<Sample[]>([]), [loading,setLoading] = useState(true);
  const [error,setError] = useState(''), [retry,setRetry] = useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setLoading(true);setError('');setRows([]);
    request<Sample[]>(`/api/local/wearables/activity?${new URLSearchParams({from,to})}`,{signal:controller.signal})
      .then(data=>{if(!controller.signal.aborted)setRows(data)})
      .catch(error=>{if(!controller.signal.aborted)setError(message(error))})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false)});
    return ()=>controller.abort();
  },[from,to,revision,retry]);
  const dates=[...new Set(rows.map(row=>row.local_date))].sort().reverse();
  return <section className="card" aria-label="Активность с браслета">
    <h2>Активность с браслета</h2>
    {loading ? <p role="status">Загружаем показатели…</p> : error
      ? <p role="alert">{error} <button onClick={()=>setRetry(value=>value+1)}>Повторить</button></p>
      : !dates.length ? <p className="empty">За выбранный период данных нет. В профиле подключите сервис и нажмите «Синхронизировать».</p>
      : dates.map(date=><article className="wearable-day" key={date}>
        <h3>{new Date(date+'T12:00:00').toLocaleDateString('ru-RU',{day:'numeric',month:'long',year:'numeric'})}
          <small> · {rows.find(row=>row.local_date===date)?.provider==='demo' ? 'Демо-данные' : 'Polar Flow'}</small></h3>
        <dl className="wearable-metrics">{shown.map(([metric,title,unit])=>{
          const value=rows.find(row=>row.local_date===date && row.metric===metric)?.value;
          return <div key={metric}><dt>{title}</dt><dd>{value===undefined ? '—' : value.toLocaleString('ru-RU')+(unit?' '+unit:'')}</dd></div>;
        })}</dl>
      </article>)}
  </section>;
}

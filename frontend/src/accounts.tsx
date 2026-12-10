import {useState,useEffect,type FormEvent,type ReactNode} from 'react';
import {api,type Account} from './session';

type Remembered=Pick<Account,'id'|'email'>;
function remembered():Remembered[]{
  try{return JSON.parse(localStorage.getItem('forma.rememberedAccounts') || '[]')}catch{return []}
}
export function Accounts({children}:{children:(user:Account,choose:(forget?:boolean)=>void,registered:boolean)=>ReactNode}){
  const [user,setUser]=useState<Account>();
  const [registered,setRegistered]=useState(false);
  const [list,setList]=useState(remembered);
  const [mode,setMode]=useState<'login'|'register'>('login');
  const [email,setEmail]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(true);
  const [registrationOpen,setRegistrationOpen]=useState(false);
  const [remember,setRemember]=useState(false);
  const [mail,setMail]=useState(false);
  const [code,setCode]=useState('');
  const [sent,setSent]=useState(false);
  useEffect(()=>{api('/api/auth/settings').then(r=>r.json()).then(s=>{setMail(s.mailEnabled);setRegistrationOpen(s.registrationOpen)}).catch(()=>setError('Не удалось получить настройки входа.'))},[]);
  function activate(account:Account, afterRegistration=false){
    setRegistered(afterRegistration);
    sessionStorage.setItem('forma.active',String(account.id));
    const next=remembered().filter(x=>x.id!==account.id);
    if(account.remembered)next.unshift({id:account.id,email:account.email});
    localStorage.setItem('forma.rememberedAccounts',JSON.stringify(next));
    setList(next);setUser(account);setError('');
  }
  function choose(forget=false){
    setRemember(false);setCode('');setSent(false);
    if(forget && user){
      const next=remembered().filter(a=>a.id!==user.id);
      localStorage.setItem('forma.rememberedAccounts',JSON.stringify(next));setList(next);
    }
    setUser(undefined);setError('');setEmail('');setMode('login');sessionStorage.removeItem('forma.active')}
  async function resume(id:string){
    setBusy(true);setError('');
    try{
      const res=await api('/api/auth/me',{},id);
      if(res.ok) activate(await res.json());
      else {choose();setEmail(remembered().find(x=>String(x.id)===id)?.email ?? '')}
    }catch{setError('Сервер недоступен. Повторите вход.')}
    finally{setBusy(false)}
  }
  useEffect(()=>{
    localStorage.removeItem('forma.accounts'); // Accounts saved before the remember-device option.
    const id=sessionStorage.getItem('forma.active') || (location.hash.startsWith('#share=') && remembered().length>1 ? '' : String(remembered()[0]?.id ?? ''));
    if(id) void resume(id);else setBusy(false);
    const expired=()=>choose();
    window.addEventListener('forma-login',expired);
    return ()=>window.removeEventListener('forma-login',expired);
  },[]);
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();const password=new FormData(e.currentTarget).get('password');
    setBusy(true);setError('');
    try{
      const res=await api('/api/auth/'+mode,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password,code,remember})});
      const data=await res.json();if(!res.ok) throw Error(data.error);
      activate(data,mode==='register');
    }catch(err){setError(err instanceof Error?err.message:'Ошибка входа')}
    finally{setBusy(false)}
  }
  if(user) return children(user,choose,registered);
  return <main className="account-page"><section className="card"><b className="brand"><i/>FORMA</b><h1>{mode==='register'?'Регистрация':'Вход'}</h1>
    {location.hash.startsWith('#share=') && <p>Войдите в аккаунт, в который хотите добавить тренировку.</p>}
    {list.length>0 && <div><h3>Аккаунты на устройстве</h3>{list.map(a=><button key={a.id} disabled={busy} onClick={()=>resume(String(a.id))}>{a.email}</button>)}</div>}
    <form onSubmit={submit}><label>Электронная почта<input type="email" required value={email} onChange={e=>setEmail(e.target.value)} autoComplete="username"/></label>
    <label>Пароль<input key={mode} name="password" required type="password" minLength={mode==='register'?10:1} maxLength={256} autoComplete={mode==='register'?'new-password':'current-password'}/></label>
    <label><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)}/>Запомнить на личном устройстве на 30 дней</label>
    {mode==='register' && mail && <><button type="button" disabled={busy} onClick={async()=>{
      try{await sendEmailCode(email);setSent(true);setError('')}catch(err){setError(String(err))}
    }}>Получить код на почту</button>{sent && <small>Проверьте почту. Код действует 15 минут.</small>}
    <label>Код из письма<input required value={code} onChange={e=>setCode(e.target.value.trim())} autoComplete="one-time-code"/></label></>}
    {mode==='register' && <small>Минимум 10 символов</small>}
    <div className="record-actions"><button className="primary" disabled={busy}>{mode==='register'?'Зарегистрироваться':'Войти'}</button>
    <button type="button" disabled={busy || !registrationOpen} title={registrationOpen?undefined:'Регистрация закрыта'} onClick={()=>{setMode(mode==='login'?'register':'login');setError('')}}>{mode==='login'?'Создать аккаунт':'Уже есть аккаунт'}</button></div></form>
    {error && <p role="alert">{error}</p>}</section></main>;
}

async function sendEmailCode(email:string){
  const r=await api('/api/auth/code',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email})});
  if(!r.ok)throw Error((await r.json()).error);
}
export function VerifyEmail({user}:{user:Account}){
  const [mail,setMail]=useState(false);
  const [code,setCode]=useState('');
  const [notice,setNotice]=useState('');
  useEffect(()=>{api('/api/auth/settings').then(r=>r.json()).then(s=>setMail(s.mailEnabled)).catch(()=>{})},[]);
  if(user.email_verified || !mail)return null;
  return <form onSubmit={async e=>{e.preventDefault();try{
    const r=await api('/api/auth/verify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code})});
    if(!r.ok)throw Error((await r.json()).error);
    location.reload();
  }catch(err){setNotice(String(err))}}}><button type="button" onClick={async()=>{
    try{await sendEmailCode(user.email);setNotice('Код отправлен на вашу почту.')}catch(err){setNotice(String(err))}
  }}>Получить код подтверждения почты</button><label>Код из письма<input required value={code} onChange={e=>setCode(e.target.value)}/></label>
  <button>Подтвердить почту</button><small role="status">{notice}</small></form>;
}

type Submission={id:number;name:string;description:string;muscle:string;equipment:string;difficulty:string};
export function Moderation({refresh}:{refresh:()=>void}){
  const [rows,setRows]=useState<Submission[]>([]);
  const [error,setError]=useState('');
  const [revision,reload]=useState(0);
  const [after,setAfter]=useState(0);
  const [more,setMore]=useState(false);
  const [confirm,setConfirm]=useState(false);
  const [password,setPassword]=useState('');
  useEffect(()=>{let active=true;api('/api/local/moderation?after='+after).then(async r=>{
    if(!r.ok) throw Error('Не удалось загрузить очередь.');
    const page=await r.json();if(active){setRows(page.items);setMore(page.more)}
  }).catch(e=>setError(e.message));return ()=>{active=false}},[revision,after]);
  async function decide(id:number,decision:string){
    try{
      const r=await api('/api/local/moderation/'+id+'/'+decision,{method:'POST'});
      if(r.status===428){setConfirm(true);throw Error('Введите пароль, затем повторите решение.')}
      if(!r.ok)throw Error((await r.json()).error);
      setError('');reload(n=>n+1);refresh();
    }catch(e){setError(e instanceof Error?e.message:'Ошибка')}
  }
  return <section className="card"><h2>Модерация упражнений</h2>{!rows.length && <p>Очередь пуста.</p>}
    {confirm && <form onSubmit={async e=>{e.preventDefault();try{
      const r=await api('/api/auth/reauth',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password})});
      if(!r.ok)throw Error((await r.json()).error);
      setConfirm(false);setError('');
    }catch(err){setError(String(err))}finally{setPassword('')}}}><label>Пароль модератора<input type="password" required value={password} onChange={e=>setPassword(e.target.value)}/></label><button>Подтвердить</button></form>}
    {after>0 && <button onClick={()=>setAfter(0)}>В начало очереди</button>}
    {more && <button onClick={()=>setAfter(rows[rows.length-1].id)}>Следующая страница</button>}
    {rows.map(s=><article key={s.id}><h3>{s.name}</h3><p>{s.description}</p><p>{[s.muscle,s.equipment,({beginner:'Начальный',intermediate:'Средний',advanced:'Продвинутый'})[s.difficulty]].filter(Boolean).join(' · ')}</p>
    <button onClick={()=>decide(s.id,'approve')}>Одобрить</button> <button onClick={()=>decide(s.id,'reject')}>Отклонить</button></article>)}
    {error && <p role="alert">{error}</p>}</section>;
}

import {useEffect,useState,type FormEvent} from 'react';
import {api,type Account} from './session';

export function AccountSettings({user,onSave}:{user:Account;onSave:(user:Account)=>void}) {
  const [mail,setMail]=useState(false);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{
    api('/api/auth/settings').then(r=>r.json()).then(s=>setMail(s.mailEnabled))
      .catch(()=>setError('Не удалось получить настройки почты.'));
  },[]);
  async function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget;
    const fields=new FormData(form);
    const email=String(fields.get('email')).trim().toLowerCase();
    const password=String(fields.get('new_password'));
    if(password!==fields.get('confirm_password')) {setError('Новые пароли не совпадают.');return}
    if(email===user.email && !password) {setError('Укажите новый email или пароль.');return}
    setBusy(true);setError('');setNotice('');
    try {
      const response=await api('/api/auth/credentials',{method:'PUT',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({current_password:fields.get('current_password'),code:fields.get('code'),
          ...(email!==user.email?{email}:{}),...(password?{new_password:password}:{})})});
      const result=await response.json();
      if(!response.ok)throw Error(result.error);
      onSave(result);
      form.reset();
      setNotice('Данные аккаунта сохранены. Другие сеансы этого аккаунта завершены.');
    }catch(e){setError(e instanceof Error?e.message:'Не удалось сохранить аккаунт.')}
    finally {
      for(const field of form.querySelectorAll<HTMLInputElement>('input[type=password]'))field.value='';
      setBusy(false);
    }
  }
  return <form onSubmit={save} aria-label="Настройки аккаунта">
    <fieldset disabled={busy} className="plain personal-fields">
      <legend>Данные аккаунта</legend>
      <label>Email<input key={user.email} name="email" type="email" required maxLength={254} defaultValue={user.email} autoComplete="username"/></label>
      <label>Текущий пароль<input name="current_password" type="password" required maxLength={256} autoComplete="current-password"/></label>
      <label>Новый пароль<input name="new_password" type="password" minLength={10} maxLength={256} autoComplete="new-password"/></label>
      <label>Повторите новый пароль<input name="confirm_password" type="password" minLength={10} maxLength={256} autoComplete="new-password"/></label>
      {mail && <>
        <button type="button" onClick={async e=>{
          const form=e.currentTarget.form!;
          const email=new FormData(form).get('email');
          setBusy(true);setError('');setNotice('');
          try {
            const response=await api('/api/auth/code',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email})});
            if(!response.ok)throw Error((await response.json()).error);
            setNotice('Код отправлен на новую почту.');
          }catch(e){setError(e instanceof Error?e.message:'Не удалось отправить код.')}
          finally{setBusy(false)}
        }}>Получить код для нового email</button>
        <label>Код для смены email<input name="code" autoComplete="one-time-code"/></label>
      </>}
      <button>Сохранить данные аккаунта</button>
    </fieldset>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
  </form>;
}

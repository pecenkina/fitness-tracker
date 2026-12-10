import express from 'express';
import {randomBytes,createHash,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {limiter,mailEnabled,publicOrigin,sendCode} from './security.mjs';

const derive=promisify(scrypt);
const digest=token=>createHash('sha256').update(token).digest('hex');
const cookieName=id=>'forma_session_'+id;
const cookieOptions={httpOnly:true,sameSite:'strict',path:'/api',secure:Boolean(publicOrigin)||process.env.COOKIE_SECURE==='true'};
const emailOf=req=>typeof req.body?.email==='string'?req.body.email.trim().toLowerCase():'';
const validEmail=email=>email.length<=254 && /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email);
async function matches(password,hash){
  const [salt,expected]=String(hash ?? '').split(':');
  const actual=await derive(password,salt || 'unknown-account',64);
  return /^[0-9a-f]{128}$/.test(expected) && timingSafeEqual(actual,Buffer.from(expected,'hex'));
}

function sessionToken(req,id) {
  const name = cookieName(id)+'=';
  const value = (req.headers.cookie ?? '').split(';').map(p=>p.trim()).find(p=>p.startsWith(name))?.slice(name.length);
  return /^[a-f0-9]{64}$/.test(value) ? value : null;
}

export function requireAccount(db){
  return async(req,res,next)=>{
    const id=req.get('X-Forma-Account');
    const token=/^[1-9]\d{0,9}$/.test(id) && sessionToken(req,id);
    const user=token && (await db.query(`SELECT u.id,u.email,u.email_verified,u.profile_complete,
      (u.moderator AND u.email_verified) AS moderator,s.remembered,
      s.authenticated_at>now()-interval '5 minutes' AS recent
      FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE digest=$1 AND u.id::text=$2 AND expires_at>now()`,[digest(token),id])).rows[0];
    if(!user)return res.status(401).json({error:'Войдите в аккаунт.'});
    req.account=user;
    req.sessionDigest=digest(token);
    res.set('Cache-Control','no-store');
    next();
  };
}

export function accounts(db){
  const router=express.Router();
  router.get('/settings',(_req,res)=>res.json({mailEnabled,registrationOpen:!publicOrigin || mailEnabled}));
  const byEmail=limiter(10,req=>digest(emailOf(req)));
  router.post('/code',limiter(12),limiter(3,req=>digest(emailOf(req))),async(req,res)=>{
    const email=emailOf(req);
    if(!mailEnabled || !validEmail(email))return res.status(400).json({error:'Проверьте адрес и настройку почты.'});
    const code=randomBytes(12).toString('hex');
    await db.query("DELETE FROM email_challenges WHERE expires_at<=now()");
    await db.query(`INSERT INTO email_challenges VALUES($1,$2,now()+interval '15 minutes')
      ON CONFLICT(email) DO UPDATE SET digest=excluded.digest,expires_at=excluded.expires_at`,[email,digest(code)]);
    await sendCode(email,code);
    res.sendStatus(204);
  });
  for(const action of ['register','login']){
    router.post('/'+action,limiter(action==='register'?12:50),byEmail,async(req,res)=>{
      if(action==='register' && publicOrigin && !mailEnabled)return res.status(403).json({error:'Сетевая регистрация закрыта до настройки почты.'});
      const email=emailOf(req);
      const {password,code,remember=false}=req.body ?? {};
      if(!email || email.length>254 || typeof password!=='string' || !password.length || password.length>256 ||
         (action==='register' && (!validEmail(email) || password.length<10)))
        return res.status(400).json({error:'Проверьте email и пароль (от 10 символов для регистрации).'});
      let user;
      if(action==='register'){
        const salt=randomBytes(16).toString('hex');
        const hash=salt+':'+(await derive(password,salt,64)).toString('hex');
        const result=await db.query(`WITH proof AS (
          DELETE FROM email_challenges WHERE email=$1 AND digest=$3 AND expires_at>now() RETURNING email
        ) INSERT INTO users(email,password_hash,email_verified)
          SELECT $1,$2,EXISTS(SELECT FROM proof) WHERE NOT $4 OR EXISTS(SELECT FROM proof)
          ON CONFLICT DO NOTHING RETURNING id,email,email_verified,moderator,profile_complete`,
          [email,hash,digest(typeof code==='string'?code.trim():''),mailEnabled]);
        if(!result.rowCount)return res.status(400).json({error:'Регистрация не завершена. Проверьте код или войдите в существующий аккаунт.'});
        user=result.rows[0];
      }else{
        user=(await db.query('SELECT id,email,email_verified,profile_complete,(moderator AND email_verified) AS moderator,password_hash FROM users WHERE lower(email)=$1',[email])).rows[0];
        if(!await matches(password,user?.password_hash))return res.status(401).json({error:'Проверьте почту и пароль.'});
        delete user.password_hash;
      }
      const token=randomBytes(32).toString('hex');
      const remembered=remember===true;
      const age=(remembered?720:8)*3600_000;
      await db.query('DELETE FROM sessions WHERE expires_at<=now()');
      const previous = sessionToken(req,user.id);
      await db.query(`WITH replaced AS (
        DELETE FROM sessions WHERE user_id=$2 AND digest=$5
      ) INSERT INTO sessions(digest,user_id,expires_at,remembered,authenticated_at)
        VALUES($1,$2,now()+$3::bigint*interval '1 millisecond',$4,now())`,[digest(token),user.id,age,remembered,previous ? digest(previous) : null]);
      res.cookie(cookieName(user.id),token,{...cookieOptions,...(remembered?{maxAge:age}:{})})
        .set('Cache-Control','no-store').json({...user,remembered});
    });
  }
  router.use(requireAccount(db));
  router.get('/me',(req,res)=>res.json(req.account));
  router.post('/verify',limiter(20),async(req,res)=>{
    const result=await db.query(`WITH proof AS (DELETE FROM email_challenges
      WHERE email=$1 AND digest=$2 AND expires_at>now() RETURNING email)
      UPDATE users SET email_verified=true WHERE id=$3 AND EXISTS(SELECT FROM proof)`,
      [req.account.email,digest(String(req.body?.code ?? '').trim()),req.account.id]);
    if(!result.rowCount)return res.status(400).json({error:'Код неверен или истёк.'});
    res.sendStatus(204);
  });
  router.post('/reauth',limiter(20),limiter(8,req=>String(req.account.id)),async(req,res)=>{
    const password=req.body?.password;
    const user=(await db.query('SELECT password_hash FROM users WHERE id=$1',[req.account.id])).rows[0];
    if(typeof password!=='string' || password.length>256 || !await matches(password,user.password_hash))
      return res.status(403).json({error:'Проверьте пароль.'});
    await db.query('UPDATE sessions SET authenticated_at=now() WHERE digest=$1',[req.sessionDigest]);
    res.sendStatus(204);
  });
  router.post('/logout',async(req,res)=>{
    await db.query('DELETE FROM sessions WHERE digest=$1',[req.sessionDigest]);
    res.clearCookie(cookieName(req.account.id),cookieOptions).sendStatus(204);
  });
  return router;
}

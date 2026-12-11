import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {journal} from './fixture.mjs';

test('Changing credentials preserves ownership and revokes other sessions',async t=>{
  const {db,origin}=await journal(t);
  const password='Initial password 42';
  async function auth(action,body,session,status=200) {
    const response=await fetch(origin+'/api/auth/'+action,{method:action==='me'?'GET':action==='credentials'?'PUT':'POST',
      headers:{'Content-Type':'application/json',...(session?{Cookie:session.cookie,'X-Forma-Account':String(session.id)}:{})},
      body:body?JSON.stringify(body):undefined});
    assert.equal(response.status,status,action);
    const data=await response.json();
    if(response.headers.has('set-cookie'))data.cookie=response.headers.get('set-cookie').split(';')[0];
    return data;
  }
  const owner=await auth('register',{email:'credentials@example.test',password});
  const other=await auth('register',{email:'occupied@example.test',password});
  const device=await auth('login',{email:owner.email,password});
  await auth('credentials',{current_password:'wrong',new_password:'Replacement password 42'},owner,403);
  await auth('credentials',{current_password:password,email:other.email},owner,409);
  await auth('credentials',{current_password:password,new_password:'short'},owner,400);
  assert.equal((await auth('me',null,device)).id,owner.id);
  const changed=await auth('credentials',{current_password:password,email:' New@example.test ',new_password:'Replacement password 42'},owner);
  assert.equal(changed.email,'new@example.test');
  assert.equal(changed.email_verified,false);
  assert.equal(changed.id,owner.id);
  for(const key of ['password','password_hash','new_password','current_password']) assert.equal(Object.hasOwn(changed,key),false);
  await auth('me',null,device,401);
  assert.equal((await auth('me',null,owner)).email,changed.email);
  assert.equal((await auth('me',null,other)).email,other.email);
  await auth('login',{email:owner.email,password},null,401);
  await auth('login',{email:changed.email,password},null,401);
  await auth('login',{email:changed.email,password:'Replacement password 42'});
  const stored=(await db.query('SELECT password_hash FROM users WHERE id=$1',[owner.id])).rows[0].password_hash;
  assert.ok(!stored.includes('Replacement'));
  await auth('credentials',{current_password:'Replacement password 42',email:'invalid'},owner,400);
  const responses=await Promise.all(['Concurrent password 1','Concurrent password 2'].map(new_password=>
    fetch(origin+'/api/auth/credentials',{method:'PUT',headers:{'Content-Type':'application/json',
      Cookie:owner.cookie,'X-Forma-Account':String(owner.id)},
      body:JSON.stringify({current_password:'Replacement password 42',new_password})})));
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,403]);

  await t.test('Configured email requires a single-use proof for the new address',async t=>{
    const pool=new pg.Pool(db.connectionParameters);
    t.after(()=>pool.end());
    process.env.SMTP_URL='smtps://localhost:465';
    process.env.MAIL_FROM='fixture@example.test';
    const {accounts}=await import('../accounts.mjs');
    const app=express();
    app.use(express.json(),accounts(pool));
    const listener=app.listen(0,'127.0.0.1');
    t.after(()=>new Promise(resolve=>listener.close(resolve)));
    await once(listener,'listening');
    const url='http://127.0.0.1:'+listener.address().port+'/credentials';
    const headers={'Content-Type':'application/json',Cookie:other.cookie,'X-Forma-Account':String(other.id)};
    const change=code=>fetch(url,{method:'PUT',headers,
      body:JSON.stringify({current_password:password,email:'verified@example.test',code})});
    assert.equal((await change('wrong')).status,400);
    const code='test-email-proof';
    await db.query("INSERT INTO email_challenges VALUES($1,$2,now()+interval '5 minutes')",
      ['verified@example.test',createHash('sha256').update(code).digest('hex')]);
    const verified=await change(code);
    assert.equal(verified.status,200);
    assert.equal((await verified.json()).email_verified,true);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM email_challenges')).rows[0].count,0);
  });
});

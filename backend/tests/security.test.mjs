import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import express from 'express';
import {journal,server} from './fixture.mjs';

test('Parser diagnostics do not disclose request contents',async t => {
  let diagnostics = '';
  const origin = await server(t,'postgres://localhost:1/unavailable',chunk=>{diagnostics+=chunk});
  const marker = 'private-fixture-marker';
  const response = await fetch(origin+'/api/auth/login',{method:'POST',
    headers:{'Content-Type':'application/json'},body:marker});
  assert.equal(response.status,400);
  assert.ok(!(await response.text()).includes(marker));
  // Check after the fixture's child has exited and stderr has been drained.
  t.after(()=>assert.ok(!diagnostics.includes(marker)));
});

test('Security controls on the local journal',async t => {
  const {db,origin} = await journal(t);
  const credentials = {email:'security@example.test',password:'Test fixture password 58'};
  const json = {'Content-Type':'application/json'};
  const send = (path, body, headers=json) => fetch(origin+'/api/auth/'+path,{method:'POST',headers,body});
  const initial = await send('register',JSON.stringify(credentials));
  assert.equal(initial.status,200);
  const {id} = await initial.json();
  const cookie = initial.headers.get('set-cookie');
  const original = cookie.split(';')[0];
  const me = session => fetch(origin+'/api/auth/me',{headers:{cookie:session,'X-Forma-Account':String(id)}});

  await t.test('Local cookie and stored credentials', async () => {
    assert.match(cookie,/; HttpOnly/i);
    assert.match(cookie,/; SameSite=Strict/i);
    assert.match(cookie,/; Path=\/api(?:;|$)/i);
    assert.doesNotMatch(cookie,/; (Secure|Max-Age|Expires)/i);
    const {rows:[row]} = await db.query('SELECT password_hash,digest FROM users JOIN sessions ON users.id=sessions.user_id WHERE users.id=$1',[id]);
    assert.match(row.password_hash,/^[0-9a-f]{32}:[0-9a-f]{128}$/);
    const token = original.split('=')[1];
    assert.equal(row.digest,createHash('sha256').update(token).digest('hex'));
    const account = await (await me(original)).json();
    assert.equal(account.id,id);
    for (const field of ['password','password_hash','digest','token']) assert.equal(Object.hasOwn(account,field),false);
  });

  await t.test('Origin checks and bounded JSON errors', async () => {
    for (const headers of [{Origin:'https://other.invalid'}, {'Sec-Fetch-Site':'cross-site',...json},
      {'Sec-Fetch-Site':'same-site',...json}, {}]) {
      assert.equal((await send('logout',undefined,{...headers,Cookie:original})).status,403);
    }
    for (const [body,headers,status] of [['{',json,400],['x'.repeat(5000),json,413],
      ['unsupported',{Origin:origin,'Content-Type':'text/plain'},415]]) {
      const response = await send('login',body,headers);
      assert.equal(response.status,status);
      assert.deepEqual(Object.keys(await response.json()),['error']);
    }
    assert.equal((await me(original)).status,200);
  });

  await t.test('Replacing a browser cookie retires only that session; expiry is enforced', async () => {
    const independent = await send('login',JSON.stringify(credentials));
    const separateCookie = independent.headers.get('set-cookie').split(';')[0];
    const replacement = await send('login',JSON.stringify({...credentials,remember:true}),{...json,Cookie:original});
    assert.equal(replacement.status,200);
    const persistent = replacement.headers.get('set-cookie');
    assert.match(persistent,/; Max-Age=2592000/i);
    assert.equal((await me(original)).status,401);
    assert.equal((await me(separateCookie)).status,200);
    const current = persistent.split(';')[0];
    assert.equal((await me(current)).status,200);
    await db.query("UPDATE sessions SET expires_at=now()-interval '1 second' WHERE digest=$1",
      [createHash('sha256').update(current.split('=')[1]).digest('hex')]);
    assert.equal((await me(current)).status,401);
  });

  await t.test('Login and registration enforce their request quotas', async () => {
    // Invalid fixture input exercises the middleware without creating accounts.
    for (let i=0;i<10;i++) assert.equal((await send('login',JSON.stringify({email:'limit@example.test'}))).status,400);
    const limited = await send('login',JSON.stringify({email:'limit@example.test'}));
    assert.equal(limited.status,429);
    assert.ok(Number(limited.headers.get('retry-after'))>0);
    // One registration was used for the fixture above.
    for (let i=0;i<11;i++) assert.equal((await send('register',JSON.stringify({email:i+'@example.test'}))).status,400);
    assert.equal((await send('register',JSON.stringify({email:'new@example.test'}))).status,429);
  });

  await t.test('HTTPS proxy contract and Secure cookie',async t => {
    // The test process is isolated from the real journal child. Use the same
    // middleware and accounts router with a simulated loopback reverse proxy.
    const app = express();
    const listener = app.listen(0,'127.0.0.1');
    t.after(() => new Promise(resolve=>listener.close(resolve)));
    await once(listener,'listening');
    const address = '127.0.0.1:'+listener.address().port;
    process.env.PUBLIC_ORIGIN = 'https://'+address;
    const {protectJournal} = await import('../security.mjs');
    const {accounts} = await import('../accounts.mjs');
    protectJournal(app,'127.0.0.1');
    app.use('/api/auth',express.json(),accounts(db));
    const login = headers=>fetch('http://'+address+'/api/auth/login',{method:'POST',
      headers:{...json,Origin:process.env.PUBLIC_ORIGIN,...headers},body:JSON.stringify(credentials)});
    assert.equal((await login({})).status,403);
    const response = await login({'X-Forwarded-Proto':'https'});
    assert.equal(response.status,200);
    assert.match(response.headers.get('set-cookie'),/; Secure(?:;|$)/i);
  });
});

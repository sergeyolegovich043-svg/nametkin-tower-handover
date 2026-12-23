'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const {randomUUID} = require('node:crypto');
const {start} = require('./server.cjs');
const {settings} = require('./config.cjs');

const env = {
  NODE_ENV:'production', MALINOVO_ORIGIN:'https://malinovo.example.org', PUBLIC_ORIGIN:'https://handover.example.org',
  MAIL_MODE:'smtp', SMTP_HOST:'smtp.example.org', SMTP_SECURITY:'starttls',
  SMTP_USER:'test', SMTP_PASS:randomUUID(), MAIL_FROM:'sender@example.org', MAIL_TO:'desk@example.org',
  PORT:0, MAX_TOTAL_MB:1
};
function sample() {
  const f = new FormData();
  const data = {project:'Наметкин Тауэр', fio:'Тест', phone:'+79991112233', email:'test@example.org',
    building:'1', floor:'2', flat:'3', consent:'on', remarks:'Окно'};
  for (const [k,v] of Object.entries(data)) f.set(k,v);
  return f;
}
async function request(app, route, form, headers = {}) {
  const req = new Request(app.localOrigin + route, {method:form ? 'POST' : 'GET',body:form});
  const body = form && Buffer.from(await req.arrayBuffer());
  return new Promise((resolve,reject) => {
    const request = http.request(req.url, {method:req.method, headers:{
      Host:new URL(app.origin).host, Origin:app.origin, 'X-Forwarded-Proto':'https',
      'X-Mail-Mode':'smtp', 'Idempotency-Key':randomUUID(),
      ...(form && {'Content-Type':req.headers.get('content-type'),'Content-Length':body.length}), ...headers
    }}, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({status:res.statusCode,headers:res.headers,text}));
    });
    request.once('error', reject);
    request.end(body);
  });
}

test('Рабочий режим требует HTTPS, SMTP, проверку сертификатов и один источник пароля', t => {
  for (const bad of [{MAIL_MODE:'mock'},{PUBLIC_ORIGIN:''},{PUBLIC_ORIGIN:'http://example.org'},
    {PUBLIC_ORIGIN:'https://example.org/path'},{PUBLIC_ORIGIN:'https://site.example.invalid'},
    {SMTP_PASS:''},{SMTP_PASS_FILE:'secret'},{NODE_TLS_REJECT_UNAUTHORIZED:'0'},
    {MAIL_TO:'demo@example.invalid'},{MAIL_TO:'a@example.org,b@example.org'},
    {MAIL_FROM:'a@example.org\r\nBcc: other@example.org'},{SMTP_SECURITY:'none'},
    {MAX_FILES:'0'},{MAX_REQUESTS_PER_MINUTE:'-3'}]) assert.throws(() => settings({...env,...bad}));
  assert.throws(() => settings({BIND_ADDRESS:'0.0.0.0'}));
  const file = require('node:path').join(require('node:os').tmpdir(), randomUUID());
  fs.writeFileSync(file, env.SMTP_PASS + '\r\n', {flag:'wx',mode:0o600});
  t.after(() => fs.unlinkSync(file));
  const cfg = settings({...env, SMTP_PASS:undefined, SMTP_PASS_FILE:file});
  assert.equal(cfg.transport.auth.pass, env.SMTP_PASS);
  assert.equal(cfg.transport.tls.rejectUnauthorized,true);
  assert.equal(cfg.transport.requireTLS,true);
  assert.equal(cfg.transport.port,587);
  assert.equal(settings({...env, SMTP_SECURITY:'tls'}).transport.port,465);
});

test('Запросы через HTTPS-прокси, закрытые файлы, лимиты и отсутствие секретов в ответе', async t => {
  let sent = 0;
  const app = await start({...env, DATA_DIR:temp(t), MAX_REQUESTS_PER_MINUTE:1}, {mail:{
    close(){}, async send(){sent++;return {id:randomUUID(),mode:'smtp'};}
  }});
  t.after(async()=>{await app.close(); t.cleanup()});
  assert.equal((await fetch(app.localOrigin + '/healthz')).status,200);
  assert.equal((await fetch(app.localOrigin + '/')).status,403);
  const config = await request(app, '/api/config');
  assert.deepEqual(JSON.parse(config.text),{mode:'smtp',project:'Наметкин Тауэр',maxFiles:20,maxBytes:1048576,maxFile:1048576});
  assert.match(config.headers['content-security-policy'],/frame-ancestors 'none'/);
  for (const path of ['/.env','/app.env','/server.cjs','/.git/config','/kit.html','/demo/index.html']) {
    assert.equal((await request(app,path)).status,404);
  }
  assert.equal((await request(app,'/api/preview',sample())).status,404);
  for (const headers of [{Host:'other.example.org'},{Origin:'https://other.example.org'},{'X-Forwarded-Proto':'http'}]) {
    assert.equal((await request(app,'/api/remarks',sample(),headers)).status,403);
  }
  const ok = await request(app,'/api/remarks',sample());
  assert.equal(ok.status,202);
  assert.deepEqual(Object.keys(JSON.parse(ok.text)).sort(),['id','mode','status']);
  assert.equal((await request(app,'/api/remarks',sample(),{'X-Forwarded-For':'192.0.2.1'})).status,429);
  assert.equal(sent,1);
});

test('Вложения, имена файлов и невозможность изменить адрес доставки через форму', async t => {
  let received;
  const app = await start({...env,DATA_DIR:temp(t)}, {mail:{
    close(){}, async send(data,row,dir){ received=data; received.bytes=fs.readFileSync(require('node:path').join(dir,'0'));return {id:randomUUID(),mode:'smtp'}; }
  }});
  t.after(async()=>{await app.close(); t.cleanup()});
  for (const [key,value] of [['to','a@example.org'],['email','a@example.org\r\nBcc: b@example.org'],
    ['building','1\r\nSubject: test'],['remarks','  '],['files','no file']]) {
    const f=sample(); f.set(key,value);
    assert.ok([400,413,422].includes((await request(app,'/api/remarks',f)).status));
  }
  for(const name of ['../test.pdf','file\u202ecod.exe','empty.txt']) {
    const f=sample();f.append('files',new Blob([name==='empty.txt'?'':'a']),name);
    assert.equal((await request(app,'/api/remarks',f)).status,422);
  }
  assert.equal(received,undefined);
  const f=sample();f.set('remarks','');f.append('files',new Blob(['abc']),'План.dwg');
  assert.equal((await request(app,'/api/remarks',f)).status,202);
  assert.equal(received.attachments[0].filename,'План.dwg');
  assert.equal(received.bytes.toString(),'abc');
});

function temp(t){
 const io=require('node:fs');
 const dir=io.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'handover-'));
 t.cleanup=()=>io.rmSync(dir,{recursive:true,force:true});
 return dir;
}

test('Один сервер обслуживает два домена. ЖК из чужой формы не принимается', async t => {
  const calls = [];
  const app = await start({...env, DATA_DIR:temp(t), MALINOVO_MAIL_TO:'second@example.org'}, {
    mail:{close(){},async send(data,row){calls.push([row.site,data.site.origin,data.site.to]);}}
  });
  t.after(async()=>{await app.close();t.cleanup()});
  const headers = {Host:'malinovo.example.org',Origin:env.MALINOVO_ORIGIN,'Idempotency-Key':randomUUID()};
  assert.match((await request(app,'/',null,headers)).text,/Малиново/);
  assert.match((await request(app,'/')).text,/Наметкин Тауэр/);
  assert.equal((await request(app,'/api/remarks',sample(),headers)).status,422);
  const f = sample(); f.set('project','Малиново');
  assert.equal((await request(app,'/api/remarks',f,headers)).status,202);
  assert.equal((await request(app,'/api/remarks',sample(),{'Idempotency-Key':headers['Idempotency-Key']})).status,202);
  await app.queue.wake();
  assert.deepEqual(calls,[
    ['malinovo',env.MALINOVO_ORIGIN,'second@example.org'],
    ['nametkin',env.PUBLIC_ORIGIN,env.MAIL_TO]
  ]);
  assert.throws(()=>settings({...env,MALINOVO_ORIGIN:env.PUBLIC_ORIGIN}));
});

test('Отказ SMTP, восстановление после перезапуска, дедупликация и удаление файлов', async t => {
  const {DatabaseSync} = require('node:sqlite');
  const path = require('node:path');
  const DATA_DIR=temp(t);
  const root=path.join(DATA_DIR,'smtp');
  const file=path.join(root,'queue.sqlite');
  const f=sample(); f.append('files',new Blob(['sample']),'Заявление.pdf');
  const key={'Idempotency-Key':randomUUID()};
  let calls=0, bytes;
  const mail={close(){},async send(data,row,dir){
    calls++;
    if(calls===1) throw Object.assign(Error('offline'),{responseCode:451});
    bytes=fs.readFileSync(path.join(dir,'0'),'utf8');
  }};
  let app = await start({...env,DATA_DIR},{mail});
  t.after(async()=>{await app?.close(); t.cleanup()});
  const accepted=await request(app,'/api/remarks',f,key);
  assert.equal(accepted.status,202);
  const {id}=JSON.parse(accepted.text);
  await app.queue.wake();
  await app.close();app=null;
  const db=new DatabaseSync(file);
  const row=db.prepare('SELECT * FROM jobs WHERE id=?').get(id);
  assert.equal(row.state,'pending');
  assert(row.due>row.created);
  assert(fs.existsSync(path.join(root,'upload-'+id,'0')));
  db.prepare('UPDATE jobs SET due=0 WHERE id=?').run(id);
  db.close();
  app=await start({...env,DATA_DIR},{mail});
  await app.queue.wake();
  assert.equal(bytes,'sample');
  assert(!fs.existsSync(path.join(root,'upload-'+id)));
  assert.equal(JSON.parse((await request(app,'/api/remarks',f,key)).text).id,id);
  assert.equal(calls,2);
});

test('Отказ 552 не удаляет файл и не приводит к отправке ссылок', async t => {
  const path=require('node:path');
  const {DatabaseSync}=require('node:sqlite');
  const DATA_DIR=temp(t);
  let calls=0;
  const app=await start({...env,DATA_DIR},{mail:{close(){},async send(){
    calls++;throw Object.assign(Error('size'),{responseCode:552});
  }}});
  t.after(async()=>{await app.close();t.cleanup()});
  const f=sample();f.append('files',new Blob(['abc']),'doc.bin');
  const {id}=JSON.parse((await request(app,'/api/remarks',f)).text);
  await app.queue.wake();
  assert.equal(calls,1);
  const db=new DatabaseSync(path.join(DATA_DIR,'smtp','queue.sqlite'),{readOnly:true});
  const row=db.prepare('SELECT state,last_error FROM jobs WHERE id=?').get(id);
  db.close();
  assert.equal(row.state,'failed');
  assert.equal(row.last_error,'552');
  assert.equal(fs.readFileSync(path.join(DATA_DIR,'smtp','upload-'+id,'0'),'utf8'),'abc');
});

test('Один обработчик на том, контроль одного файла и суммарного лимита', async t => {
  const opts={...env,DATA_DIR:temp(t), MAX_FILE_MB:1, MAX_TOTAL_MB:2};
  const mail={close(){}, async send(){throw Error('unexpected');}};
  const app=await start(opts,{mail});
  t.after(async()=>{await app.close();t.cleanup()});
  await assert.rejects(start(opts,{mail}), /том очереди/);
  const tooBig=sample();
  tooBig.append('files',new Blob([new Uint8Array(1048577)]),'1.pdf');
  assert.equal((await request(app,'/api/remarks',tooBig)).status,413);
  const tooManyBytes=sample();
  for(let i=0;i<3;i++) tooManyBytes.append('files',new Blob([new Uint8Array(720000)]),i+'.bin');
  assert.equal((await request(app,'/api/remarks',tooManyBytes)).status,413);
});

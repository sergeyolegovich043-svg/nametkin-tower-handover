'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {start}=require('./server.cjs');
const {settings}=require('./config.cjs');
function sample(){
 const f=new FormData();
 for(const [k,v] of Object.entries({fio:'Иван Тестов',email:'owner@example.invalid',phone:'+7 (999) 111-22-33',building:'2А',floor:'5',flat:'102',project:'Наметкин Тауэр',consent:'on',remarks:'Проверить окно'}))f.set(k,v);
 return f;
}
function post(app,body,key=randomUUID(),mode='mock',origin=app.origin){
 return fetch(app.origin+'/api/remarks',{method:'POST',headers:{Origin:origin,'X-Mail-Mode':mode,'Idempotency-Key':key},body})
}
test('SMTP требует явной настройки транспорта и адресов',()=>{
 assert.throws(()=>settings({MAIL_MODE:'smtp'}));
 assert.throws(()=>settings({MAIL_MODE:'other'}));
 const env={MAIL_MODE:'smtp',SMTP_HOST:'smtp.example.org',SMTP_SECURITY:'starttls',SMTP_USER:'tester',SMTP_PASS:'example',MAIL_FROM:'sender@example.org',MAIL_TO:'desk@example.org'};
 assert.equal(settings(env).transport.requireTLS,true);
 assert.equal(settings({...env,SMTP_SECURITY:'tls'}).transport.secure,true);
 assert.equal(settings({...env,MAIL_MODE:'mock'}).transport,undefined)
});
test('Локальный SMTP, повтор, вложения и проверка входных данных',async t=>{
 const app=await start({PORT:0,MAX_TOTAL_MB:1,MAX_FILES:2});t.after(()=>app.close());
 const key=randomUUID(),body=sample();
 const pair=await Promise.all([post(app,body,key),post(app,body,key)]);
 assert.equal(pair[0].status,200);assert.equal(pair[1].status,200);
 const ok=await pair[0].json();assert.deepEqual(ok,await pair[1].json());
 assert.equal(ok.mode,'mock');
 const preview=await fetch(app.origin+'/api/preview',{method:'POST',headers:{Origin:app.origin,'X-Preview-Key':ok.key}});
 assert.equal(preview.status,200);assert.match(await preview.text(),/To: desk@nametkin-tower.invalid/i);
 const bad=sample();bad.set('floor','abc');assert.equal((await post(app,bad)).status,422);
 body.set('remarks','');body.append('files',new Blob(['abc']),'План.dwg');
 assert.equal((await post(app,body,key)).status,409);
 assert.equal((await post(app,body)).status,200);
 body.append('files',new Blob([new Uint8Array(1024*1024)]),'2.bin');
 assert.equal((await post(app,body)).status,413);
 body.delete('files');assert.equal((await post(app,body)).status,422);
 for(let i=0;i<3;i++)body.append('files',new Blob(['abc']),i+'.jpg');
 assert.equal((await post(app,body)).status,413);
 for(const field of ['consent','fio','email','phone','project','building','floor','flat']){
  const data=sample();data.delete(field);assert.equal((await post(app,data)).status,422);
 }
 assert.equal((await post(app,sample(),randomUUID(),'smtp')).status,409);
 assert.equal((await post(app,sample(),randomUUID(),'mock','https://other.invalid')).status,403);
 assert.equal((await fetch(app.origin+'/.env')).status,404);
 assert.equal((await fetch(app.origin+'/api/preview',{method:'POST',headers:{Origin:app.origin}})).status,404)
});
test('Повторная попытка после отказа транспорта',async t=>{
 let attempts=0;
 const app=await start({PORT:0},{mail:{close(){},async send(){if(++attempts===1)throw Error('offline');return {id:'test',mode:'mock'}}}});
 t.after(()=>app.close());const key=randomUUID();
 assert.equal((await post(app,sample(),key)).status,502);
 assert.equal((await post(app,sample(),key)).status,200);
 assert.equal(attempts,2)
});

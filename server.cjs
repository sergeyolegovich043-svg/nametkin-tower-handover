'use strict';
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {randomUUID}=require('node:crypto');
const {openQueue}=require('./queue.cjs');
const {gateway}=require('./mail.cjs');
const {loadEnvironment,settings,MiB,address}=require('./config.cjs');
const {parseForm,Problem}=require('./upload.cjs');
const root=path.join(__dirname,'public');
const types={'index.html':'text/html; charset=utf-8','form.js':'text/javascript; charset=utf-8',
 'attachments.js':'text/javascript; charset=utf-8','style.css':'text/css; charset=utf-8',
 'logo.svg':'image/svg+xml','osnova.svg':'image/svg+xml','cover.webp':'image/webp','font.woff2':'font/woff2'};
function json(res,status,body){
 res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(body))
}
async function decode(req,cfg,site,directory){
 const type=req.headers['content-type']||'';
 if(!/^multipart\/form-data\s*;/i.test(type))throw new Problem(415,'Ожидается заполненная форма.');
 const len=Number(req.headers['content-length']);
 if(!Number.isSafeInteger(len)||len<1)throw new Problem(411,'Не указан размер запроса.');
 if(len>cfg.maxBytes+MiB)throw new Problem(413,'Превышен допустимый размер заявки.');
 const {field,attachments}=await parseForm(req,cfg,directory);
 const fio=field('fio',200),phone=field('phone',32),email=field('email',254),building=field('building',30),floor=field('floor',3),flat=field('flat',30),remarks=field('remarks',20000);
 if(field('project',50)!==site.title)throw new Problem(422,'Проверьте выбранный проект.');
 if(field('consent',5)!=='on')throw new Problem(422,'Подтвердите согласие на обработку данных.');
 if(!building||!/^\d{1,3}$/.test(floor)||!flat)throw new Problem(422,'Проверьте адрес и этаж.');
 if(!fio||!address.test(email)||!/^\+7\d{10}$/.test(phone.replace(/[ ()-]/g,'')))
  throw new Problem(422,'Проверьте ФИО, телефон и электронную почту.');
 if(!attachments.length&&!remarks)throw new Problem(422,'Опишите замечания или приложите файл.');
 return {site,fio,phone,email,building,floor,flat,remarks,attachments};
}
async function start(env,options={}){
 const cfg=settings(env),port=Number(env.PORT??18766);
 if(!Number.isInteger(port)||(cfg.production&&port===0&&!options.mail)||port<0||port>65535)throw Error('Проверьте PORT');
 const mail=options.mail||await gateway(cfg);
 let queue;
 try {queue=openQueue(cfg,mail)}catch(e){await mail.close();throw e}
 let active=0, reserved=0, windowStart=0, count=0;
 const server=http.createServer({requestTimeout:3600000,headersTimeout:12000},async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' blob:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  try{
   const route=req.url.split('?')[0];
   if(req.method==='GET' && route==='/healthz')return json(res,200,{status:'ok'});
   const site=cfg.sites.find(s=>new URL(s.origin).host===req.headers.host);
   if(!site || (cfg.production && req.headers['x-forwarded-proto']!=='https'))
     throw new Problem(403,'Неверный адрес сайта.');
   if(req.method==='GET'){
    if(route==='/favicon.ico'){res.writeHead(204);return res.end()}
    if(route==='/api/config')return json(res,200,{mode:cfg.mode,project:site.title,maxFile:cfg.maxFile,maxFiles:cfg.maxFiles,maxBytes:cfg.maxBytes});
    const asset=route==='/'?'index.html':route.slice(1);
    if(Object.hasOwn(types,asset)){
     const theme=site.code==='malinovo' && !['attachments.js','form.js','font.woff2'].includes(asset) ? 'malinovo' : '';
     const bytes=await fs.promises.readFile(path.join(root,theme,asset));
     res.writeHead(200,{'Content-Type':types[asset]});return res.end(bytes)
    }
   }
   if(req.method!=='POST'||!['/api/remarks','/api/preview'].includes(route))throw new Problem(404,'Страница не найдена.');
   if(route==='/api/preview'&&cfg.mode!=='mock')throw new Problem(404,'Страница не найдена.');
   if(req.headers.origin!==site.origin)throw new Problem(403,'Откройте форму на сайте проекта.');
   if(route==='/api/preview'){
    const eml=mail.read(req.headers['x-preview-key']);
    if(!eml)throw new Problem(404,'Копия письма больше недоступна.');
    res.writeHead(200,{'Content-Type':'message/rfc822','Content-Disposition':'attachment; filename="handover.eml"'});return res.end(eml)
   }
   if(cfg.production){
    const now=Date.now();
    if(now-windowStart>=60000){windowStart=now;count=0}
    if(++count>cfg.perMinute){
     res.setHeader('Retry-After',Math.ceil((60000-now+windowStart)/1000));
     throw new Problem(429,'Слишком много запросов. Повторите через минуту.');
    }
   }
   if(active>=3)throw new Problem(503,'Сервер занят. Повторите попытку через минуту.');
   if(req.headers['x-mail-mode']!==cfg.mode)throw new Problem(409,'Режим работы изменился. Обновите страницу.');
   const key=req.headers['idempotency-key'];
   if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(key||''))throw new Problem(400,'Не указан идентификатор отправки.');
   const length=Number(req.headers['content-length']);
   if(!Number.isSafeInteger(length)||length<1)throw new Problem(411,'Отсутствует размер запроса.');
   if(length>cfg.maxBytes+MiB)throw new Problem(413,'Превышен размер заявки.');
   const stat=fs.statfsSync(cfg.storage);
   if(stat.bavail*stat.bsize < reserved+length+256*MiB)throw new Problem(503,'Недостаточно места. Повторите отправку позже.');
   const id=randomUUID(), directory=queue.dir(id);
   active++;
   reserved+=length;
   let committed=false;
   try{
     await fs.promises.mkdir(directory,{mode:0o700});
     const data=await decode(req,cfg,site,directory);
     const saved=queue.accept(id,key,data);
     committed=saved.id===id;
     return json(res,202,{mode:cfg.mode,id:saved.id, status:'queued',
       ...(cfg.mode==='mock'?{key:saved.preview}:{})});
   }finally{
     active--;
     reserved-=length;
     if(!committed)await fs.promises.rm(directory,{force:true,recursive:true});
   }
  }catch(e){if(!res.headersSent)json(res,e.status||500,{error:e instanceof Problem?e.message:'Сбой сервера. Данные остались в форме.'})}
 });
 try{await new Promise((ok,fail)=>{server.once('error',fail);server.listen(port,cfg.bind,ok)})}
 catch(e){await queue.close();await mail.close();throw e}
 const localOrigin='http://127.0.0.1:'+server.address().port;
 if(!cfg.production){
   cfg.sites[0].origin=localOrigin;
   cfg.sites[1].origin='http://localhost:'+server.address().port;
 }
 return {origin:cfg.sites[0].origin,sites:cfg.sites,localOrigin,mode:cfg.mode,queue,
   async close(){
    await new Promise(resolve=>server.close(resolve));
    await queue.close();
    await mail.close();
   }};
}
if(require.main===module){
 Promise.resolve().then(()=>start(loadEnvironment())).then(app=>{
  console.log(app.mode==='mock'?'Local SMTP simulator':'SMTP gateway',app.sites.map(s=>s.origin).join(' '));
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>app.close());
 }).catch(err=>{console.error(err.code==='EADDRINUSE'?'Порт занят. Проверьте уже открытый сервер.':err.message);process.exitCode=1})
}
module.exports={start};

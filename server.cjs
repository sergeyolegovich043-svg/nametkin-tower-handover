'use strict';
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {randomUUID,createHash}=require('node:crypto');
const {gateway,settings,ttl,MiB,loopback,address}=require('./mail.cjs');
const root=path.join(__dirname,'public');
const types={'index.html':'text/html; charset=utf-8','form.js':'text/javascript; charset=utf-8',
 'attachments.js':'text/javascript; charset=utf-8','style.css':'text/css; charset=utf-8',
 'logo.svg':'image/svg+xml','osnova.svg':'image/svg+xml','cover.webp':'image/webp','font.woff2':'font/woff2'};
class Problem extends Error{constructor(status,text){super(text);this.status=status}}
function json(res,status,body){
 res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(body))
}
async function decode(req,cfg){
 const type=req.headers['content-type']||'';
 if(!/^multipart\/form-data\s*;/i.test(type))throw new Problem(415,'Ожидается заполненная форма.');
 const len=Number(req.headers['content-length']);
 if(!Number.isSafeInteger(len)||len<1)throw new Problem(411,'Не указан размер запроса.');
 if(len>cfg.maxBytes+MiB)throw new Problem(413,'Превышен допустимый размер заявки.');
 let data;
 try{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  data=await new Response(Buffer.concat(chunks),{headers:{'Content-Type':type}}).formData()
 }catch{throw new Problem(400,'Не удалось прочитать форму. Проверьте вложения.')}
 const allowed=['fio','email','phone','project','building','floor','flat','remarks','consent','files'];
 for(const key of data.keys())if(!allowed.includes(key))throw new Problem(400,'Неизвестное поле формы.');
 function field(name,max){
  const values=data.getAll(name),s=values[0]??'';
  if(values.length>1||typeof s!=='string'||s.length>max||s.includes('\0')||
    (name!=='remarks'&&/[\r\n]/.test(s)))throw new Problem(422,'Проверьте длину и формат полей.');
  return s.trim();
 }
 const fio=field('fio',200),phone=field('phone',32),email=field('email',254),building=field('building',30),floor=field('floor',3),flat=field('flat',30),remarks=field('remarks',20000);
 if(field('project',50)!=='Наметкин Тауэр')throw new Problem(422,'Проверьте выбранный проект.');
 if(field('consent',5)!=='on')throw new Problem(422,'Подтвердите согласие на обработку данных.');
 if(!building||!/^\d{1,3}$/.test(floor)||!flat)throw new Problem(422,'Укажите секцию, этаж и номер апартаментов.');
  if(!fio||!address.test(email)||!/^\+7\d{10}$/.test(phone.replace(/[ ()-]/g,'')))
  throw new Problem(422,'Проверьте ФИО, телефон и электронную почту.');
 const parts=data.getAll('files');
 if(!parts.length&&!remarks)throw new Problem(422,'Опишите замечания или приложите файл.');
 if(parts.length>cfg.maxFiles||parts.reduce((s,f)=>s+f.size,0)>cfg.maxBytes)
  throw new Problem(413,'Превышен лимит количества или общего размера файлов.');
 const attachments=[];
 for(const file of parts){
  if(typeof file==='string'||!file.name||/[\x00-\x1f\x7f/\\]/.test(file.name)||file.name.length>255)
   throw new Problem(422,'Проверьте имена вложений.');
  attachments.push({filename:file.name,content:Buffer.from(await file.arrayBuffer()),contentType:'application/octet-stream',contentDisposition:'attachment'});
 }
 return {fio,phone,email,building,floor,flat,remarks,attachments};
}
function signature(data){
 const {attachments,...fields}=data;
 const hash=createHash('sha256').update(JSON.stringify(fields));
 for(const f of attachments)hash.update(JSON.stringify([f.filename,f.content.length])).update(f.content);
 return hash.digest('hex')
}
async function start(env,options={}){
 const cfg=settings(env),port=Number(env.PORT??18766);
 if(!Number.isInteger(port)||port<0||port>65535)throw Error('Проверьте PORT');
 const mail=options.mail||await gateway(cfg);
 const receipts=new Map();
 let active=0,origin;
 const server=http.createServer({requestTimeout:120000,headersTimeout:12000},async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' blob:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  try{
   if(req.headers.host!==origin.slice(7))throw new Problem(403,'Неверный адрес сайта.');
   const route=req.url;
   if(req.method==='GET'){
    if(route==='/favicon.ico'){res.writeHead(204);return res.end()}
    if(route==='/api/config')return json(res,200,{mode:cfg.mode,maxFiles:cfg.maxFiles,maxBytes:cfg.maxBytes});
    const asset=route==='/'?'index.html':route.slice(1);
    if(Object.hasOwn(types,asset)){
     const bytes=await fs.promises.readFile(path.join(root,asset));
     res.writeHead(200,{'Content-Type':types[asset]});return res.end(bytes)
    }
   }
   if(req.method!=='POST'||!['/api/remarks','/api/preview'].includes(route))throw new Problem(404,'Страница не найдена.');
   if(req.headers.origin!==origin)throw new Problem(403,'Откройте форму с локального сервера.');
   if(route==='/api/preview'){
    const eml=mail.read(req.headers['x-preview-key']);
    if(!eml)throw new Problem(404,'Копия письма больше недоступна.');
    res.writeHead(200,{'Content-Type':'message/rfc822','Content-Disposition':'attachment; filename="nametkin-tower.eml"'});return res.end(eml)
   }
   if(active>=3)throw new Problem(503,'Сервер занят. Повторите попытку через минуту.');
   if(req.headers['x-mail-mode']!==cfg.mode)throw new Problem(409,'Режим работы изменился. Обновите страницу.');
   const key=req.headers['idempotency-key'];
   if(!/^[a-f0-9-]{36}$/.test(key||''))throw new Problem(400,'Не указан идентификатор отправки.');
   active++;
   try{
    const fields=await decode(req,cfg),digest=signature(fields);
    let receipt=receipts.get(key);
    if(receipt&&receipt.digest!==digest)throw new Problem(409,'Состав заявки изменился. Повторите отправку.');
    if(!receipt){
     const result=mail.send(fields,randomUUID());
     receipt={digest,result};receipts.set(key,receipt);
     result.then(()=>setTimeout(()=>receipts.delete(key),ttl).unref(),()=>receipts.delete(key));
    }
    try{return json(res,200,await receipt.result)}
    catch(e){
     if(e.responseCode===552)throw new Problem(413,'Почтовый шлюз отклонил размер письма. Уменьшите объём файлов.');
     throw new Problem(502,'Нет подтверждения от почтового шлюза. Данные остались в форме.')
    }
   }finally{active--}
  }catch(e){if(!res.headersSent)json(res,e.status||500,{error:e instanceof Problem?e.message:'Сбой сервера. Данные остались в форме.'})}
 });
 try{await new Promise((ok,fail)=>{server.once('error',fail);server.listen(port,loopback,ok)})}
 catch(e){await mail.close();throw e}
 origin='http://'+loopback+':'+server.address().port;
 return {origin,mode:cfg.mode,async close(){await new Promise(resolve=>server.close(resolve));await mail.close()}}
}
if(require.main===module){
 const envPath=path.join(__dirname,'.env');
 if(fs.existsSync(envPath))process.loadEnvFile(envPath);
 start(process.env).then(app=>{
  console.log(app.mode==='mock'?'Local SMTP simulator':'SMTP gateway',app.origin);
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>app.close());
 }).catch(err=>{console.error(err.code==='EADDRINUSE'?'Порт занят. Проверьте уже открытый сервер.':err.message);process.exitCode=1})
}
module.exports={start};

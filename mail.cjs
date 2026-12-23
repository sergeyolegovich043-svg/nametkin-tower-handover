'use strict';
const {randomBytes}=require('node:crypto');
const nodemailer=require('nodemailer');
const {SMTPServer}=require('smtp-server');
const loopback='127.0.0.1';
const MiB=1024**2;
const ttl=600000;
const address=/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
function number(value,def,max){
 const n=Number(value??def);
 if(!Number.isInteger(n)||n<1||n>max)throw Error('Проверьте числовые параметры в .env');
 return n;
}
function settings(env){
 const mode=env.MAIL_MODE??'mock';
 const limits={maxFiles:number(env.MAX_FILES,20,100),maxBytes:number(env.MAX_TOTAL_MB,20,100)*MiB};
 if(mode==='mock')return {...limits,mode,from:'landing@nametkin-tower.invalid',to:'desk@nametkin-tower.invalid'};
 if(mode!=='smtp')throw Error('Укажите MAIL_MODE=mock или smtp');
 const {SMTP_HOST:host,SMTP_SECURITY:security,SMTP_USER:user,SMTP_PASS:pass,MAIL_FROM:from,MAIL_TO:to}=env;
 if(!host||!/^[a-zA-Z0-9.-]+$/.test(host)||!['tls','starttls'].includes(security)||
    !user||!pass||![from,to].every(v=>v&&address.test(v))||
    [host,from,to].some(v=>/\.invalid$/i.test(v)))throw Error('Для SMTP заполните параметры шлюза и адреса в .env');
 const secure=security==='tls';
 return {...limits,mode,from,to,transport:{host,port:number(env.SMTP_PORT,secure?465:587,65535),
  secure,requireTLS:!secure,tls:{rejectUnauthorized:true,minVersion:'TLSv1.2'},auth:{user,pass}}};
}
// Local sink. Only the server process has the single-use SMTP credentials.
async function mockGateway(cfg){
 const pending=new Map(),inbox=new Map();
 let used=0;
 function forget(key){
  const item=inbox.get(key);
  if(item){used-=item.length;inbox.delete(key)}
 }
 const maxSize=cfg.maxBytes*1.5+MiB;
 const server=new SMTPServer({
  name:'localhost',logger:false,disabledCommands:['STARTTLS'],authMethods:['PLAIN'],
  allowInsecureAuth:true,hideSTARTTLS:true,size:maxSize,socketTimeout:30000,
  onAuth(auth,session,done){
   if(!pending.has(auth.username)||pending.get(auth.username)!==auth.password)return done(Error('Unauthorized'));
   pending.delete(auth.username);
   done(null,{user:auth.username});
  },
  onRcptTo(recipient,session,done){
   done(recipient.address===cfg.to?null:Error('Not a local recipient'));
  },
  onData(stream,session,done){
   let total=0;const chunks=[];
   stream.on('data',chunk=>{total+=chunk.length;if(total<=maxSize)chunks.push(chunk)});
   stream.once('error',done);
   stream.once('end',()=>{
    if(total>maxSize||stream.sizeExceeded)return done(Object.assign(Error('Too large'),{responseCode:552}));
    while(used+total>Math.max(96*MiB,maxSize)||inbox.size>=32)forget(inbox.keys().next().value);
    const key=session.user;
    inbox.set(key,Buffer.concat(chunks));used+=total;
    setTimeout(()=>forget(key),ttl).unref();
    done(null,'Stored locally');
   });
  }
 });
 await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,loopback,ok)});
 const port=server.server.address().port;
 return {
  issue(key){
   const pass=randomBytes(32).toString('hex');pending.set(key,pass);
   return {host:loopback,port,secure:false,ignoreTLS:true,auth:{user:key,pass,method:'PLAIN'}};
  },
  revoke:key=>pending.delete(key),
  read:key=>inbox.get(key),
  close:()=>new Promise(resolve=>server.close(resolve))
 };
}
async function gateway(cfg){
 const mock=cfg.mode==='mock'?await mockGateway(cfg):null;
 return {
  close:()=>mock?.close(),read:key=>mock?.read(key),
  async send(data,id){
   const key=randomBytes(32).toString('hex');
   const options=mock?mock.issue(key):cfg.transport;
   const client=nodemailer.createTransport({...options,name:'nametkin-tower-landing',connectionTimeout:10000,
    greetingTimeout:10000,socketTimeout:45000,disableFileAccess:true,disableUrlAccess:true});
   const timestamp=new Date().toISOString();
   const body=[
    'Приём замечаний · «Наметкин Тауэр»','Номер обращения на сайте: '+id,'Время отправки (UTC): '+timestamp,
    'Секция: '+data.building,'Этаж: '+data.floor,'Номер апартаментов: '+data.flat,'ФИО: '+data.fio,'Телефон: '+data.phone,'Электронная почта: '+data.email,
    'Согласие на обработку персональных данных: подтверждено','https://gk-osnova.ru/agreement',
    'Вложений: '+data.attachments.length,'','Замечания:',data.remarks||'См. вложения.'
   ].join('\r\n');
   try{
    const result=await client.sendMail({from:cfg.from,to:cfg.to,replyTo:data.email,
     envelope:{from:cfg.from,to:[cfg.to]},subject:'Наметкин Тауэр · Секция '+data.building+' · Апартаменты '+data.flat+' · Замечания при приёмке',
     messageId:'<'+id+'@'+cfg.from.split('@')[1]+'>',text:body,attachments:data.attachments});
    if(!result.accepted?.length||mock&&!mock.read(key))throw Error('No confirmed receipt');
    return {mode:cfg.mode,id,...(mock?{key}:{})};
   }finally{mock?.revoke(key);client.close()}
  }
 };
}
module.exports={gateway,settings,ttl,MiB,loopback,address};

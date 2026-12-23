'use strict';
const {randomBytes}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const {Readable}=require('node:stream');
const nodemailer=require('nodemailer');
const {loopback,MiB}=require('./config.cjs');
const ttl=600000;
// Local sink. Only the server process has the single-use SMTP credentials.
async function mockGateway(cfg){
 const {SMTPServer}=require('smtp-server');
 const pending=new Map(),inbox=new Map();
 let used=0;
 function forget(key){
  const item=inbox.get(key);
  if(item){used-=item.length;inbox.delete(key)}
 }
 const maxSize=cfg.maxBytes*1.5+MiB;
 const server=new SMTPServer({
  name:'localhost',logger:false,disabledCommands:['STARTTLS'],authMethods:['PLAIN'],
  allowInsecureAuth:true,hideSTARTTLS:true,size:maxSize,socketTimeout:180000,
  onAuth(auth,session,done){
   if(!pending.has(auth.username)||pending.get(auth.username)!==auth.password)return done(Error('Unauthorized'));
   pending.delete(auth.username);
   done(null,{user:auth.username});
  },
  onData(stream,session,done){
   let total=0;const chunks=[];
   stream.on('data',chunk=>{total+=chunk.length;if(total<=24*MiB)chunks.push(chunk)});
   stream.once('error',done);
   stream.once('end',()=>{
    if(total>maxSize||stream.sizeExceeded)return done(Object.assign(Error('Too large'),{responseCode:552}));
    if(total>24*MiB)return done(null,'Tested without preview');
    while(used+total>96*MiB||inbox.size>=32)forget(inbox.keys().next().value);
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
function message(cfg, data, job, directory) {
  const {site} = data;
  const to = site.to;
  const lines = [
    'ЖК: ' + site.title, 'Сайт: ' + site.origin, 'Код обращения на сайте: ' + job.id,
    'Время приёма (UTC): ' + new Date(job.created).toISOString(),
    site.building + ': ' + data.building, 'Этаж: ' + data.floor, site.flat + ': ' + data.flat,
    'ФИО: ' + data.fio, 'Телефон: ' + data.phone, 'Электронная почта: ' + data.email,
    'Согласие на обработку персональных данных: подтверждено', 'https://gk-osnova.ru/agreement',
    'Файлов: ' + data.attachments.length
  ];
  const attachments = [];
  data.attachments.forEach((f,i) => attachments.push({
      filename:f.filename, content:Readable.from((async function*(){
        yield* fs.createReadStream(path.join(directory,String(i)));
      })()),
      contentType:'application/octet-stream', contentDisposition:'attachment'
    }));
  lines.push('', 'Замечания:', data.remarks || 'См. файлы.');
  return {from:cfg.from,to,replyTo:data.email,envelope:{from:cfg.from,to:[to]},
    messageId:'<'+job.id+'@'+cfg.from.split('@')[1]+'>',
    subject:'[ЖК «' + site.title + '»] ' + new URL(site.origin).host + ' · ' +
      site.building + ' ' + data.building + ' · ' + site.flat + ' ' + data.flat + ' · Замечания при приёмке',
    headers:{'X-Handover-Project':site.code, 'X-Handover-Origin':site.origin,'X-Handover-ID':job.id},
    text:lines.join('\r\n'),attachments};
}

async function gateway(cfg) {
  const mock = cfg.mode === 'mock' ? await mockGateway(cfg) : null;
  return {
    close:() => mock?.close(), read:key => mock?.read(key),
    async send(data,job,directory) {
      const key = mock && job.preview ? job.preview : randomBytes(32).toString('hex');
      const options = mock ? mock.issue(key) : cfg.transport;
      const client = nodemailer.createTransport({...options,name:'handover-landing',connectionTimeout:10000,
        greetingTimeout:10000,socketTimeout:180000,disableFileAccess:true,disableUrlAccess:true});
      let payload;
      try {
        payload = message(cfg,data,job,directory);
        const result = await client.sendMail(payload);
        if (!result.accepted?.length || mock && job.preview && !mock.read(key)) throw Error('No confirmed receipt');
      } finally {
        for (const file of payload?.attachments || []) file.content.destroy();
        mock?.revoke(key);
        client.close();
      }
    }
  };
}
module.exports = {gateway};

'use strict';
const {settings, loadEnvironment} = require('./config.cjs');
const nodemailer = require('nodemailer');

async function verify() {
  const cfg = settings(loadEnvironment());
  if (cfg.mode !== 'smtp') throw Error('Для проверки нужен MAIL_MODE=smtp.');
  const client = nodemailer.createTransport({...cfg.transport, name:'nametkin-tower-landing'});
  try {
    await client.verify();
    console.log('SMTP, TLS и авторизация проверены. Письмо не отправлялось.');
  } catch (error) {
    const code = String(error.code || '');
    const safeCode = /^[A-Z_]{1,30}$/.test(code) ? code : 'SMTP';
    throw Error('Проверка SMTP не прошла (' + safeCode + '). Проверьте сеть, сертификат и учётную запись.');
  } finally {
    client.close();
  }
}

verify().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

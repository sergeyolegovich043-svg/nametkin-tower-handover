'use strict';
const fs = require('node:fs');
const path = require('node:path');
const loopback = '127.0.0.1';
const MiB = 1024 ** 2;
const address = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

function loadEnvironment() {
  const local = path.join(__dirname, '.env');
  if (process.env.NODE_ENV !== 'production' && fs.existsSync(local)) process.loadEnvFile(local);
  return process.env;
}

function number(value, fallback, max) {
  const n = Number(value ?? fallback);
  if (!Number.isInteger(n) || n < 1 || n > max) throw Error('Проверьте значения портов и лимитов.');
  return n;
}

function password(env) {
  if (!env.SMTP_PASS_FILE) return env.SMTP_PASS;
  if (env.SMTP_PASS || !path.isAbsolute(env.SMTP_PASS_FILE)) {
    throw Error('Задайте один источник пароля. SMTP_PASS_FILE должен содержать абсолютный путь.');
  }
  try {
    const file = fs.statSync(env.SMTP_PASS_FILE);
    if (!file.isFile() || file.size > 8192) throw Error();
    return fs.readFileSync(env.SMTP_PASS_FILE, 'utf8').replace(/\r?\n$/, '');
  } catch {
    throw Error('Проверьте наличие и права чтения SMTP_PASS_FILE.');
  }
}

function settings(env) {
  const production = env.NODE_ENV === 'production';
  const mode = env.MAIL_MODE ?? 'mock';
  const bind = env.BIND_ADDRESS ?? loopback;
  if (![loopback, '0.0.0.0'].includes(bind) || (!production && (bind !== loopback || env.PUBLIC_ORIGIN))) {
    throw Error('Публикация за прокси требует NODE_ENV=production.');
  }
  let origin;
  if (production) {
    if (mode !== 'smtp') throw Error('Для production требуется MAIL_MODE=smtp.');
    try {
      const url = new URL(env.PUBLIC_ORIGIN);
      if (url.protocol !== 'https:' || url.origin !== env.PUBLIC_ORIGIN ||
          url.hostname.endsWith('.invalid')) throw Error();
      origin = url.origin;
    } catch {
      throw Error('Задайте PUBLIC_ORIGIN в формате https://host без пути и завершающего слеша.');
    }
  }
  const limits = {
    production, origin, mode, bind,
    maxFiles: number(env.MAX_FILES, 20, 100),
    maxBytes: number(env.MAX_TOTAL_MB, 20, 100) * MiB,
    perMinute: number(env.MAX_REQUESTS_PER_MINUTE, 60, 600)
  };
  if (mode === 'mock') return {...limits, from:'landing@nametkin-tower.invalid', to:'desk@nametkin-tower.invalid'};
  if (mode !== 'smtp') throw Error('Укажите MAIL_MODE=mock или smtp.');
  const {SMTP_HOST:host, SMTP_SECURITY:security, SMTP_USER:user, MAIL_FROM:from, MAIL_TO:to} = env;
  const pass = password(env);
  if (!host || !/^[a-zA-Z0-9.-]+$/.test(host) || !['tls', 'starttls'].includes(security) ||
      !user || !pass || /[\0\r\n]/.test(user + pass) || ![from,to].every(v => v && address.test(v)) ||
      [host,from,to].some(v => /\.invalid$/i.test(v)) || env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw Error('Проверьте параметры SMTP, TLS, MAIL_FROM и MAIL_TO.');
  }
  const secure = security === 'tls';
  const port = number(env.SMTP_PORT, secure ? 465 : 587, 65535);
  return {...limits, from, to, transport:{
    host, port, secure, requireTLS:!secure,
    tls:{rejectUnauthorized:true, minVersion:'TLSv1.2'},
    auth:{user,pass}, connectionTimeout:10000, greetingTimeout:10000, socketTimeout:45000,
    disableFileAccess:true, disableUrlAccess:true, logger:false, debug:false
  }};
}

module.exports = {loadEnvironment, settings, loopback, MiB, address};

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
  if (production && mode !== 'smtp') throw Error('Для production требуется MAIL_MODE=smtp.');
  if (!['mock','smtp'].includes(mode)) throw Error('Укажите MAIL_MODE=mock или smtp.');
  function site(code, title, prefix, building, flat) {
    const origin = env[prefix + '_ORIGIN'] || (code === 'nametkin' ? env.PUBLIC_ORIGIN : undefined);
    const to = mode === 'mock' ? 'desk@' + code + '.invalid' : env[prefix + '_MAIL_TO'] || env.MAIL_TO;
    if (production) {
      try {
        const url = new URL(origin);
        if (url.protocol !== 'https:' || url.origin !== origin || url.hostname.endsWith('.invalid')) throw Error();
      } catch {
        throw Error('Проверьте ' + prefix + '_ORIGIN. Нужен HTTPS без пути и последнего слеша.');
      }
    } else if (origin) throw Error('Внешние домены требуют production.');
    if (!to || !address.test(to) || (mode === 'smtp' && /\.invalid$/i.test(to))) {
      throw Error('Укажите адрес SD в ' + prefix + '_MAIL_TO или MAIL_TO.');
    }
    return {code,title,origin,to,building,flat};
  }
  const sites = [
    site('nametkin','Наметкин Тауэр','NAMETKIN','Секция','Апартаменты'),
    site('malinovo','Малиново','MALINOVO','Корпус','Квартира')
  ];
  if (production && sites[0].origin === sites[1].origin) throw Error('Домены проектов должны различаться.');
  const maxBytes = number(env.MAX_TOTAL_MB, 500, 2048) * MiB;
  const limits = {
    production, sites, mode, bind,
    storage:path.resolve(env.DATA_DIR || path.join(__dirname, '.data'), mode),
    maxFiles:number(env.MAX_FILES, 20, 100), maxBytes,
    maxFile:Math.min(number(env.MAX_FILE_MB, 200, 2048) * MiB, maxBytes),
    days:number(env.RETENTION_DAYS, 7, 90),
    perMinute:number(env.MAX_REQUESTS_PER_MINUTE, 60, 600)
  };
  if (mode === 'mock') return {...limits, from:'landing@handover.invalid'};
  const {SMTP_HOST:host, SMTP_SECURITY:security, SMTP_USER:user, MAIL_FROM:from} = env;
  const pass = password(env);
  if (!host || !/^[a-zA-Z0-9.-]+$/.test(host) || !['tls', 'starttls'].includes(security) ||
      !user || !pass || /[\0\r\n]/.test(user + pass) || !from || !address.test(from) ||
      [host,from].some(v => /\.invalid$/i.test(v)) || env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw Error('Проверьте параметры SMTP, TLS, MAIL_FROM и MAIL_TO.');
  }
  const secure = security === 'tls';
  const port = number(env.SMTP_PORT, secure ? 465 : 587, 65535);
  return {...limits, from, transport:{
    host, port, secure, requireTLS:!secure,
    tls:{rejectUnauthorized:true, minVersion:'TLSv1.2'},
    auth:{user,pass}, connectionTimeout:10000, greetingTimeout:10000, socketTimeout:45000,
    disableFileAccess:true, disableUrlAccess:true, logger:false, debug:false
  }};
}

module.exports = {loadEnvironment, settings, loopback, MiB, address};

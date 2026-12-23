'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {randomBytes, createHash} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const {Problem} = require('./upload.cjs');

const minute = 60000;
const delays = [1, 5, 15, 60, 180, 360].map(n => n * minute);
const folderName = /^upload-[a-f0-9-]{36}$/;

// One application process per volume. Rows stay pending until SMTP confirms delivery.
function openQueue(cfg, mail) {
  fs.mkdirSync(cfg.storage, {recursive:true, mode:0o700});
  // A separate exclusive transaction prevents a second worker from cleaning live uploads.
  // SQLite releases it on exit, including a crash. Admin queries use the jobs database.
  const owner = new DatabaseSync(path.join(cfg.storage,'worker.sqlite'));
  try { owner.exec('BEGIN EXCLUSIVE'); }
  catch {
    owner.close();
    throw Error('Не удалось занять том очереди. Проверьте права и число экземпляров.');
  }
  let db;
  try {
    db = new DatabaseSync(path.join(cfg.storage,'queue.sqlite'));
    return runWorker(cfg, mail, db, owner);
  } catch (error) {
    db?.close();
    owner.close();
    throw error;
  }
}

function runWorker(cfg, mail, db, owner) {
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;');
  db.exec('CREATE TABLE IF NOT EXISTS jobs (' +
    'id TEXT PRIMARY KEY, site TEXT, request_key TEXT, digest TEXT, data TEXT, created INTEGER, expires INTEGER,' +
    'state TEXT, tries INTEGER, due INTEGER, last_error TEXT, preview TEXT, UNIQUE(site,request_key));' +
    'CREATE INDEX IF NOT EXISTS due_jobs ON jobs(state,due);');
  const sql = query => db.prepare(query);
  const dir = id => path.join(cfg.storage, 'upload-' + id);
  const remove = id => fs.rmSync(dir(id), {recursive:true, force:true});
  let stopped = false, running, inFlight;
  function clean() {
    const now = Date.now();
    for (const {id,state} of sql('SELECT id,state FROM jobs WHERE expires<=?').all(now)) {
      if (id === inFlight) continue;
      if (state !== 'sent') console.error('queue expired without delivery',id);
      remove(id);
      sql('DELETE FROM jobs WHERE id=?').run(id);
    }
  }
  clean();
  for (const name of fs.readdirSync(cfg.storage)) {
    if (folderName.test(name) && !sql("SELECT id FROM jobs WHERE id=? AND state!='sent'").get(name.slice(7))) {
      remove(name.slice(7));
    }
  }

  async function drain() {
    while (!stopped) {
      const now = Date.now();
      const row = sql("SELECT * FROM jobs WHERE state='pending' AND due<=? AND expires>? ORDER BY due,rowid LIMIT 1")
        .get(now, now);
      if (!row) return;
      inFlight = row.id;
      try {
        try {
          await mail.send(JSON.parse(row.data), row, dir(row.id));
        } catch (err) {
          const code = Number.isInteger(err.responseCode) ? err.responseCode : 'transport';
          const delay = delays[row.tries];
          const state = delay === undefined || code >= 500 ? 'failed' : 'pending';
          sql('UPDATE jobs SET state=?,tries=tries+1,due=?,last_error=? WHERE id=?')
            .run(state, Date.now() + (delay || 0), String(code), row.id);
          console.error('mail', row.id, row.site, state, code);
          continue;
        }
        // Keep only a temporary deduplication record after the gateway accepts the message.
        sql("UPDATE jobs SET state='sent',tries=tries+1,data=NULL,expires=?,last_error=NULL WHERE id=?")
          .run(Date.now()+10*minute,row.id);
        console.log('mail',row.id,row.site,'sent');
        remove(row.id);
      } finally {
        inFlight = undefined;
      }
    }
  }
  function wake() {
    if (!running && !stopped) {
      running = Promise.resolve().then(drain).catch(() => {
        console.error('Queue storage error');
      }).finally(() => { running = undefined; });
    }
    return running;
  }
  const timer = setInterval(wake, 2000);
  const sweep = setInterval(() => {
    try { clean(); } catch { console.error('Queue cleanup error'); }
  }, 15 * minute);
  function accept(id, key, data) {
    const site = data.site.code;
    const digest = createHash('sha256').update(JSON.stringify({...data,site})).digest('hex');
    const old = sql('SELECT id, digest, preview FROM jobs WHERE site=? AND request_key=?').get(site,key);
    if (old) {
      if (old.digest !== digest) throw new Problem(409, 'Состав заявки изменился. Повторите отправку.');
      return old;
    }
    const now = Date.now();
    const expires = now + cfg.days * 86400000;
    const preview = cfg.mode === 'mock' && data.attachments.reduce((n,f)=>n+f.size,0)<=15*1024*1024
      ? randomBytes(32).toString('hex') : null;
    sql("INSERT INTO jobs VALUES (?,?,?,?,?,?,?,'pending',0,?,NULL,?)")
      .run(id,site,key,digest,JSON.stringify(data),now,expires,now,preview);
    wake();
    return {id,preview};
  }
  return {
    accept, dir, wake,
    async close() {
      stopped = true;
      clearInterval(timer);
      clearInterval(sweep);
      await running;
      db.close();
      owner.close();
    }
  };
}
module.exports = {openQueue};

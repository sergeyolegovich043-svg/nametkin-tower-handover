'use strict';
const {DatabaseSync} = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');
const {loadEnvironment,settings} = require('./config.cjs');
const file = path.join(settings(loadEnvironment()).storage,'queue.sqlite');
const [command='status',id] = process.argv.slice(2);
if (!fs.existsSync(file)) throw Error('Сначала запустите приложение.');
const db = new DatabaseSync(file);
db.exec('PRAGMA busy_timeout=5000');
try {
  if (command === 'retry' && id) {
    const result = db.prepare("UPDATE jobs SET state='pending', tries=0, due=?, last_error=NULL " +
      "WHERE id=? AND state='failed' AND expires>?").run(Date.now(), id, Date.now());
    if (!result.changes) throw Error('Нет неотправленной заявки в статусе failed с таким кодом.');
    console.log('Повторная отправка поставлена в очередь',id);
  } else if (command === 'status') {
    console.table(db.prepare("SELECT id,site,state,tries,last_error,datetime(created/1000,'unixepoch') as received_utc," +
      " datetime(expires/1000,'unixepoch') as expires_utc FROM jobs WHERE state!='sent' ORDER BY created").all());
  } else throw Error('node queue-admin.cjs status | retry UUID');
} finally { db.close(); }

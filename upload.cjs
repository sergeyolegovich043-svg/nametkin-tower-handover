'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const busboy = require('busboy');
const {pipeline} = require('node:stream/promises');

class Problem extends Error {
  constructor(status, text) {
    super(text);
    this.status = status;
  }
}

const names = new Set(['fio','email','phone','project','building','floor','flat','remarks','consent']);
const badName = /[\x00-\x1f\x7f/\\:\u202a-\u202e\u2066-\u2069]/u;
async function parseForm(req, cfg, directory) {
  const values = new Map(), attachments = [], writes = [];
  let total = 0, failure;
  function tooLarge() {
    failure = new Problem(413, 'Превышен размер или количество полей и вложений.');
  }
  try {
    const parser = busboy({
      headers:req.headers, defParamCharset:'utf8', preservePath:true,
      limits:{
        fields:names.size, files:cfg.maxFiles, parts:names.size + cfg.maxFiles + 1,
        fieldSize:80001, fileSize:cfg.maxFile + 1
      }
    });
    for (const event of ['fieldsLimit','filesLimit','partsLimit']) parser.on(event, tooLarge);
    parser.on('field', (name, value, info) => {
      if (info.valueTruncated) return tooLarge();
      if (!names.has(name) || values.has(name)) {
        failure = new Problem(400, 'Неизвестное или повторное поле формы.');
      } else values.set(name, value.trim());
    });
    parser.on('file', (field, stream, {filename}) => {
      const index = attachments.length;
      stream.on('error', () => { failure = new Problem(400, 'Не удалось прочитать файл.'); });
      if (field !== 'files' || !filename?.trim() || badName.test(filename) ||
          filename.length > 255 || /^\.+$/.test(filename)) {
        failure = new Problem(422, 'Проверьте имена вложений.');
      }
      stream.on('limit', tooLarge);
      if (failure) { stream.resume(); return; }
      const file = {filename, size:0};
      attachments.push(file);
      const hash = createHash('sha256');
      // Uploads never use the name provided by the visitor as a path.
      const out = fs.createWriteStream(path.join(directory, String(index)), {
        flags:'wx', mode:0o600, flush:true
      });
      writes.push(pipeline(stream, async function* (input) {
        for await (const chunk of input) {
          file.size += chunk.length;
          total += chunk.length;
          if (total > cfg.maxBytes) tooLarge();
          if (!failure) { hash.update(chunk); yield chunk; }
        }
        if (!file.size) failure = new Problem(422, 'Пустой файл. Выберите другой файл.');
        file.sha256 = hash.digest('hex');
      }, out).catch(() => {
        failure = new Problem(503, 'Не удалось сохранить файл. Повторите отправку позже.');
      }));
    });
    await pipeline(req, parser);
  } catch {
    throw new Problem(400, 'Не удалось прочитать форму. Проверьте вложения.');
  } finally {
    await Promise.all(writes);
  }
  if (failure) throw failure;
  function field(name, max) {
    const s = values.get(name) ?? '';
    if (s.length > max || s.includes('\0') ||
        (name !== 'remarks' && /[\x00-\x1f\x7f\u2028\u2029]/.test(s))) {
      throw new Problem(422, 'Проверьте длину и формат полей.');
    }
    return s;
  }
  return {field, attachments};
}

module.exports = {parseForm, Problem};

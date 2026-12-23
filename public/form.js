const form=document.querySelector('form'),statusBox=document.querySelector('#status'),textField=document.querySelector('textarea'),phone=document.querySelector('[name=phone]');
function message(s='',error=false){statusBox.textContent=s;statusBox.classList.toggle('error',error)}
form.oninput=()=>message();
const remarkHint=document.querySelector('#remark-hint');
const remarkRule='Опишите замечания или прикрепите хотя бы один файл.';
drop.setAttribute('aria-describedby','remark-hint');
function validateRemarks(show=false){
 const ok=!!textField.value.trim()||files.length>0;
 textField.setCustomValidity(ok?'':remarkRule);
 const warn=!ok&&(show||!!remarkHint.textContent);
 remarkHint.textContent=warn?remarkRule:'';
 for(const item of [textField,drop]){
  if(warn)item.setAttribute('aria-invalid','true');
  else item.removeAttribute('aria-invalid');
 }
 return ok
}
textField.addEventListener('input',()=>validateRemarks());
form.addEventListener('attachmentschange',()=>validateRemarks());
validateRemarks();
form.addEventListener('invalid',e=>{
 if(e.target===textField){validateRemarks(true);return}
 if(e.target.name==='consent')message('Подтвердите согласие на обработку персональных данных.',true);
 else message('Заполните обязательные поля, отмеченные звёздочкой.',true)
},true);

phone.oninput=()=>{
 let n=phone.value.replace(/\D/g,'');if(/^[78]/.test(n))n=n.slice(1);n=n.slice(0,10);
 phone.value=n?'+7 ('+n.slice(0,3)+(n.length>3?') '+n.slice(3,6):'')+(n.length>6?'-'+n.slice(6,8):'')+(n.length>8?'-'+n.slice(8):''):'';
 phone.setCustomValidity(n.length===10?'':'Введите номер телефона полностью.');
};
const entry=form.closest('.content'),doneScreen=document.querySelector('#done-screen');
const details=doneScreen.querySelector('.details'),newRemark=doneScreen.querySelector('#new-remark');
function completeForm(explanation){
 const field=name=>form.elements.namedItem(name).value.trim();
 doneScreen.querySelector('.destination').textContent=(field('project')==='Малиново'?'ЖК «Малиново» · Корпус ':'«Наметкин Тауэр» · Секция ')+field('building')+' · Этаж '+field('floor')+(field('project')==='Малиново'?' · Квартира ':' · Апартаменты ')+field('flat');
 doneScreen.querySelector('.explanation').textContent=explanation;
 details.replaceChildren();
 textField.value='';form.elements.namedItem('consent').checked=false;
 for(const url of previews.values())URL.revokeObjectURL(url);
 previews.clear();files.length=0;picker.value='';list.replaceChildren();updateSummary();message();
 entry.hidden=true;doneScreen.hidden=false;
 window.scrollTo(0,0);
 doneScreen.querySelector('h1').focus({preventScroll:true});
}
newRemark.onclick=()=>{
 doneScreen.hidden=true;entry.hidden=false;details.replaceChildren();
 doneScreen.querySelector('.destination').textContent='';
 textField.focus({preventScroll:true});
 textField.scrollIntoView({block:'center'});
};


const submitButton=form.querySelector('.cta'),label=submitButton.innerHTML,note=document.querySelector('.note');
const localFile=location.protocol==='file:';
let config,attempt;
function clearAttempt(){attempt=null}
form.addEventListener('input',clearAttempt);
form.addEventListener('attachmentschange',clearAttempt);
function busy(state){
 form.setAttribute('aria-busy',String(state));
 for(const section of form.querySelectorAll('.grid,.uploads,.privacy'))section.inert=state;
 submitButton.disabled=state;
 if(state)submitButton.textContent='Отправляем…';else submitButton.innerHTML=label;
}
function showLimit(){
 if(!config)return;
 const over=files.some(f=>!f.size||f.size>config.maxFile)||files.length>config.maxFiles||files.reduce((s,f)=>s+f.size,0)>config.maxBytes;
 const hint=document.querySelector('#limits');
 hint.classList.toggle('err',over);
 hint.textContent='До '+config.maxFiles+' файлов, до '+sizeOf(config.maxFile)+' каждый. Всего до '+sizeOf(config.maxBytes)+'.';
 if(over)message('Проверьте размер и количество вложений. Удалите пустые файлы.',true);
 return over
}
form.addEventListener('attachmentschange',showLimit);
async function configure(){
 if(localFile){
  note.innerHTML='Для отправки откройте <a href="http://127.0.0.1:18766/">форму на локальном сервере</a>.';

  return
 }
 submitButton.disabled=true;
 try{
  const res=await fetch('/api/config',{cache:'no-store',signal:AbortSignal.timeout(6000)});
  if(!res.ok)throw Error();
  const cfg=await res.json();
  if(!['mock','smtp'].includes(cfg.mode)||!cfg.maxBytes||!cfg.maxFiles)throw Error();
  config=cfg;
  note.textContent=cfg.mode==='mock'?'Тестовый режим. Используйте вымышленные данные. Заявка сохраняется локально. Письма наружу не отправляются.':'После приёма заявки появится код обращения.';
  showLimit();
 }catch{
  note.textContent='Сервер недоступен. Проверьте подключение и повторите попытку.';
 }finally{submitButton.disabled=false}
}
function receipt(r){
 const mock=r.mode==='mock';
 completeForm(mock?'Тестовая заявка сохранена локально.':'После регистрации обращения Service Desk отправит подтверждение на указанную почту.');
 const ref=document.createElement('div');ref.className='ref';ref.textContent='Код обращения · '+r.id;details.append(ref);
 if(!mock||!r.key)return;
 const save=document.createElement('button');save.className='save';save.type='button';save.textContent='Скачать письмо в SD (.eml)';
 save.onclick=async()=>{
  save.disabled=true;
  try{
   const res=await fetch('/api/preview',{method:'POST',headers:{'X-Preview-Key':r.key}});
   if(!res.ok){save.textContent='Письмо ещё не готово. Нажмите повторно';return}
   const a=document.createElement('a');a.href=URL.createObjectURL(await res.blob());a.download='sd-'+r.id+'.eml';a.click();
   setTimeout(()=>URL.revokeObjectURL(a.href),60000)
  }catch{save.textContent='Повторить скачивание письма'}finally{save.disabled=false}
 };
 details.append(save);
}
form.onsubmit=async e=>{
 e.preventDefault();
 if(entry.hidden||submitButton.disabled)return;
 if(!validateRemarks(true)){textField.focus();return}
 if(localFile){completeForm('Макет для проверки. Данные не отправляются.');return}
 if(!config){await configure();if(config)message('Связь восстановлена. Проверьте режим и нажмите кнопку ещё раз.');return}
 if(showLimit())return;
 const data=new FormData(form);
 for(const file of files)data.append('files',file,file.name);
 attempt??=crypto.randomUUID();
 busy(true);message('Сохраняем заявку…');
 try{
  const res=await new Promise((resolve,reject)=>{
   const xhr=new XMLHttpRequest();
   xhr.open('POST','/api/remarks');
   xhr.setRequestHeader('Idempotency-Key',attempt);
   xhr.setRequestHeader('X-Mail-Mode',config.mode);
   xhr.timeout=3600000;
   xhr.upload.onprogress=e=>{
    if(e.lengthComputable)submitButton.textContent=e.loaded===e.total?'Сохраняем…':'Загрузка · '+Math.floor(100*e.loaded/e.total)+'%';
   };
   xhr.onerror=xhr.ontimeout=xhr.onabort=reject;
   xhr.onload=()=>resolve({status:xhr.status,ok:xhr.status===202,json:()=>JSON.parse(xhr.responseText)});
   xhr.send(data);
  });
  if(res.status===429)return message('Слишком много запросов. Повторите через минуту.',true);
  if(res.status===413)return message('Размер или количество вложений превышает лимит. Уменьшите объём заявки.',true);
  const result=await res.json();
  if(!res.ok){if(res.status===409)clearAttempt();message(result.error||'Ошибка отправки. Данные остались в форме.',true);return}
  if(!result.id||result.mode!==config.mode)throw Error();
  clearAttempt();
  receipt(result)
 }catch{message('Не удалось получить подтверждение. Данные остались в форме. Повторите попытку.',true)}
 finally{busy(false);if(!entry.hidden)statusBox.scrollIntoView({block:'nearest'})}
};
configure();

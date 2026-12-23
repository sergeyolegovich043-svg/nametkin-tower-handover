const picker=document.querySelector('#files'),drop=document.querySelector('.drop'),list=document.querySelector('#list'),counter=document.querySelector('#counter'),feedback=document.querySelector('#feedback'),viewer=document.querySelector('#viewer');
const files=[],previews=new Map();
const fmt=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:1});
function sizeOf(bytes){
 const i=bytes?Math.min(4,Math.floor(Math.log(bytes)/Math.log(1024))):0;
 return fmt.format(bytes/(1024**i))+' '+['Б','КБ','МБ','ГБ','ТБ'][i]
}
function updateSummary(){
 const n=files.length;
 counter.textContent='Прикреплено файлов: '+n;
 document.querySelector('#total').textContent=n?sizeOf(files.reduce((sum,f)=>sum+f.size,0)):'';
 drop.querySelector('.pick-label').textContent=n?'Добавить ещё файлы':'Прикрепить файлы';
 feedback.textContent='';
 const status=document.querySelector('#status');if(status)status.textContent='';
 drop.closest('form')?.dispatchEvent(new Event('attachmentschange'));
}
function createNode(tag,cls,txt){
 const el=document.createElement(tag);el.className=cls;if(txt)el.textContent=txt;return el;
}
function addCard(f){
 const ext=(/\.([^.]+)$/.exec(f.name)?.[1]||'Файл').toUpperCase();
 const tile=createNode('li','tile'),box=createNode('div','thumb'),name=createNode('div','filename',f.name),info=createNode('div','filesize',sizeOf(f.size));
 name.dir='auto';name.title=f.name;
 const remove=createNode('button','remove','×');remove.type='button';remove.setAttribute('aria-label','Удалить '+f.name);remove.title='Удалить файл';
 tile.append(box,name,info,remove);list.append(tile);
 function fallback(){
  const color=/^PDF$/.test(ext)?'red':/^(DOCX?|RTF|ODT|TXT)$/.test(ext)?'blue':/^(XLSX?|CSV|ODS)$/.test(ext)?'green':/^(ZIP|RAR|7Z|GZ|TAR|PPTX?)$/.test(ext)?'gold':'gray';
  const page=createNode('span','paper '+color);
  page.append(createNode('span','extension',ext.length>9?ext.slice(0,8)+'…':ext));
  box.replaceChildren(page);
 }
 fallback();
 const video=/^video\//.test(f.type)||/^(MOV|WEBM|MP4|M4V|AVI|MKV)$/.test(ext);
 const image=/^image\//.test(f.type)||/^(JPE?G|PNG|HEIC|HEIF|WEBP|AVIF|GIF|BMP|SVG|TIF{1,2}|ICO)$/.test(ext);
 if(video||image){
  const media=createNode(video?'video':'img','mini'),url=URL.createObjectURL(f);
  previews.set(f,url);
  if(video){media.muted=true;media.playsInline=true;media.preload='metadata'}else{media.alt='';media.decoding='async'}
  const open=createNode('button','open-preview');open.type='button';open.setAttribute('aria-label','Увеличить '+f.name);
  open.append(media);if(video)open.append(createNode('span','play','▶'));
  media.onerror=()=>{fallback();URL.revokeObjectURL(url);previews.delete(f)};
  media[video?'onloadeddata':'onload']=()=>{if(tile.isConnected)box.replaceChildren(open)};
  open.onclick=()=>{
   const full=createNode(video?'video':'img','large');
   if(video){full.controls=true;full.playsInline=true}else full.alt=f.name;
   full.src=url;viewer.querySelector('.stage').replaceChildren(full);
   viewer.querySelector('figcaption').textContent=f.name+' · '+sizeOf(f.size);viewer.showModal()
  };
  if(video)media.preload='metadata';
  media.src=url;
 }
 remove.onclick=()=>{
  const next=tile.nextElementSibling||tile.previousElementSibling;
  if(previews.has(f)){URL.revokeObjectURL(previews.get(f));previews.delete(f)}
  files.splice(files.indexOf(f),1);tile.remove();updateSummary();
  (next?.querySelector('.remove')||drop).focus({preventScroll:true});
 };
}
function addFiles(items){
 let duplicates=0;
 for(const f of items){
  if(files.some(x=>x.name===f.name&&x.lastModified===f.lastModified&&x.size===f.size)){duplicates++;continue}
  files.push(f);addCard(f)
 }
 picker.value='';updateSummary();
 if(duplicates)feedback.textContent='Повторные файлы пропущены: '+duplicates+'.';
 if(files.length)document.querySelector('.summary').scrollIntoView({block:'nearest'});
}
viewer.querySelector('button').onclick=()=>viewer.close();
viewer.onclick=e=>{if(e.target===viewer)viewer.close()};
viewer.onclose=()=>viewer.querySelector('.stage').replaceChildren();
drop.onclick=()=>picker.click();picker.onchange=()=>addFiles(picker.files);
drop.ondragover=e=>{e.preventDefault();drop.classList.add('over')};
drop.ondragleave=()=>drop.classList.remove('over');
drop.ondrop=e=>{e.preventDefault();drop.classList.remove('over');addFiles(e.dataTransfer.files)};

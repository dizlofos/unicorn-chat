const $=id=>document.getElementById(id);
const draft=document.querySelector('textarea');
let me='', peer='', contacts=[], ownAvatar=false, factor="off", mailAvailable=false, version=0;
let generation=0, rendered='', listKey='', idle=false;
function status(text=''){ $('error').textContent=text; $('error').hidden=!text; }
async function api(path, data){
 const opts=data===undefined?{}:data instanceof File?{method:'POST',body:data}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)};
 const response=await fetch('/api/'+path,opts);
 const result=await response.json();
 if(!response.ok)throw Object.assign(new Error(result.error),{status:response.status,secondFactor:result.secondFactor});
 return result;
}
const route=(path,target=peer)=>path+'?peer='+encodeURIComponent(target);
function avatar(name,hasPhoto){
 const item=document.createElement(hasPhoto?'img':'span');
 item.className='avatar';
 if(hasPhoto){item.alt='';item.src='/api/avatar?name='+encodeURIComponent(name)+'&v='+version;}
 else item.textContent=Array.from(name)[0]?.toUpperCase()||'✦';
 return item;
}
function contactTitle(){
 const title=$('title'), selected=contacts.find(p=>p.name===peer);
 if(selected)title.replaceChildren(avatar(peer,selected.avatar),document.createTextNode(peer));
 else title.textContent='Переписка';
}
function renderContacts(){
 const query=$('contactSearch').value.trim().toLowerCase();
 const key=JSON.stringify([contacts,me,peer,ownAvatar,version,query]);
 if(key===listKey)return;
 listKey=key;
 $('noContacts').hidden=contacts.length>0;
 $('selfAvatar').replaceChildren(avatar(me,ownAvatar));
 $('profileAvatar').replaceChildren(avatar(me,ownAvatar));
 $('removeAvatar').disabled=!ownAvatar;
 $('contacts').replaceChildren(...contacts.filter(person=>person.name.toLowerCase().includes(query)).map(person=>{
  const button=document.createElement('button');
  button.className='contact';
  button.setAttribute('aria-pressed',String(peer===person.name));
  button.append(avatar(person.name,person.avatar),document.createTextNode(person.name));
  button.onclick=()=>choose(person.name);return button;
 }));
 contactTitle();
}
function render(data){
 const key=JSON.stringify(data);
 if(key===rendered)return;
 rendered=key;
 const log=$('messages'), nearEnd=log.scrollHeight-log.scrollTop-log.clientHeight<60;
 log.replaceChildren(...data.messages.map(message=>{
  const bubble=document.createElement('article');
  bubble.className='bubble'+(message.sender===me?' mine':'');
  if(message.filename){
   const link=document.createElement('a');link.href='/api/file/'+message.id;link.textContent='📎 '+message.filename;bubble.append(link);
  }else bubble.append(document.createTextNode(message.body));
  const meta=document.createElement('small');
  meta.textContent=message.sender+' · '+new Date(message.created).toLocaleTimeString('ru',{hour:'2-digit',minute:'2-digit'});
  bubble.append(meta);return bubble;
 }));
 if(nearEnd)log.scrollTop=log.scrollHeight;
 const g=data.game;
 $('game').hidden=!g;
 $('start').disabled=!!g&&!g.result;
 if(!g)return;
 const active=!g.result&&g.turn===me;
 $('gameStatus').textContent=g.result==='='?'Ничья':g.result?g.result===me?'Вы победили!':'Победил '+g.result:active?'Ваш ход':'Ходит '+g.turn;
 $('board').replaceChildren(...Array.from(g.board,(mark,index)=>{
  const button=document.createElement('button');
  button.textContent=mark==='.'?'·':mark==='X'?'✦':'○';
  button.setAttribute('aria-label','Клетка '+(index+1)+(mark==='.'?', свободна':', занята'));
  button.disabled=!active||mark!=='.';
  button.onclick=()=>act(()=>api(route('game'),{cell:index}));return button;
 }));
}
async function refresh(){
 if(idle)return;
 idle=true;
 const stamp=generation;
 try{
  const data=await api('people');
  if(stamp!==generation)return;
  me=data.me;contacts=data.people;ownAvatar=data.avatar;factor=data.factor;mailAvailable=data.mailAvailable;
  $('auth').hidden=true;$('workspace').hidden=false;$('logout').hidden=false;$('me').textContent=me;
  renderContacts();
  if(peer){
   const data=await api(route('chat'));
   if(stamp===generation)render(data);
  }
 }catch(err){
  if(stamp!==generation)return;
  if(err.status===401){
   $('auth').hidden=false;$('workspace').hidden=true;$('logout').hidden=true;
  }else status(err.message);
 }finally{idle=false;}
}
async function act(fn){try{status();await fn();await refresh();}catch(err){status(err.message);}}
function choose(name){
 if(peer===name)return;
 generation++;peer=name;rendered='';
 $('workspace').classList.toggle('selected',!!name);
 $('messages').replaceChildren();$('game').hidden=true;
 $('compose').hidden=!name;$('start').disabled=!name;
 draft.value='';renderContacts();refresh();
}
$('back').onclick=()=>choose('');
$('contactSearch').oninput=renderContacts;
$('auth').onsubmit=event=>{
 event.preventDefault();
 const form=event.currentTarget;
 act(async()=>{
  try{
   await api(event.submitter?.value||'login',Object.fromEntries(new FormData(form)));
   form.reset();$('loginCode').hidden=true;$('resendLogin').hidden=true;
  }catch(err){
   if(err.secondFactor){$('loginCode').hidden=false;$('resendLogin').hidden=err.secondFactor!=='email';form.elements.code.focus();}
   throw err;
  }
 });
};
$('resendLogin').onclick=()=>{
 const form=$('auth');
 const data=Object.fromEntries(new FormData(form));data.code='';
 act(async()=>{
  try{await api('login',data);}catch(err){if(!err.secondFactor)throw err;status(err.message);}
 });
};
$('logout').onclick=()=>act(async()=>{await api('logout',{});choose('');});
$('start').onclick=()=>act(()=>api(route('game'),{cell:null}));
$('compose').onsubmit=event=>{
 event.preventDefault();
 const text=draft.value;
 if(!text.trim())return;
 act(async()=>{await api(route('send'),{text});if(draft.value===text)draft.value='';});
};
$('file').onchange=event=>{
 const file=event.target.files[0];event.target.value='';
 if(!file)return;
 if(file.size>8*1024*1024)return status('Максимальный размер файла — 8 МБ');
 act(()=>api(route('upload')+'&name='+encodeURIComponent(file.name),file));
};
const dialog=$('settingsDialog'), security=$('security');
function settingsStatus(text=''){
 $('settingsStatus').textContent=text;$('settingsStatus').hidden=!text;
}
function showSecurity(){
 const enabled=factor==='email';
 $('factorState').textContent=enabled?'Вход подтверждается по почте':factor==='legacy'?'Подключите почту для перехода со старого способа защиты':'Защита выключена';
 $('emailAddress').hidden=enabled;
 security.elements.address.required=!enabled;
 $('legacyCode').hidden=factor!=='legacy';
 security.elements.legacyCode.required=factor==='legacy';
 $('securityAction').textContent=enabled?'Отключить защиту':'Включить защиту';
 $('sendSecurityCode').disabled=!mailAvailable;
 $('securityAction').disabled=!mailAvailable;
}
async function settingsAction(fn){
 settingsStatus();
 try{await fn();}catch(err){settingsStatus(err.message);}
}
$('settings').onclick=()=>{
 security.reset();settingsStatus(mailAvailable?'':'Отправка кодов по почте ещё не настроена на сервере');
 showSecurity();dialog.showModal();
};
$('closeSettings').onclick=()=>dialog.close();
dialog.onclose=()=>security.reset();
$('avatarFile').onchange=event=>{
 const file=event.target.files[0];event.target.value='';
 if(!file)return;
 if(file.size>1024*1024)return settingsStatus('Размер аватара ограничен 1 МБ');
 settingsAction(async()=>{await api('avatar',file);ownAvatar=true;version++;renderContacts();});
};
$('removeAvatar').onclick=()=>settingsAction(async()=>{
 await api('avatar',new File([],'empty'));ownAvatar=false;version++;renderContacts();
});
$('sendSecurityCode').onclick=()=>{
 if(!security.elements.password.reportValidity()||!security.elements.address.reportValidity())return;
 settingsAction(async()=>{
  await api('security',{...Object.fromEntries(new FormData(security)),action:factor==='email'?'send-disable':'send-enable'});
  settingsStatus('Код отправлен. Проверьте почту и папку «Спам».');
  security.elements.code.focus();
 });
};
security.onsubmit=event=>{
 event.preventDefault();
 settingsAction(async()=>{
  const action=factor==='email'?'disable':'enable';
  await api('security',{...Object.fromEntries(new FormData(security)),action});
  factor=action==='enable'?'email':'off';security.reset();showSecurity();
  settingsStatus(action==='enable'?'Защита по почте включена.':'Защита по почте отключена.');
 });
};
refresh();
setInterval(refresh,1500);

const installButton=$('install');
let installPrompt;
window.addEventListener('beforeinstallprompt',event=>{
 event.preventDefault();
 installPrompt=event;
 installButton.hidden=false;
});
installButton.onclick=async()=>{
 const prompt=installPrompt;
 installPrompt=null;
 installButton.hidden=true;
 if(prompt)await prompt.prompt();
};
window.addEventListener('appinstalled',()=>{
 installPrompt=null;
 installButton.hidden=true;
});
if('serviceWorker' in navigator){
 navigator.serviceWorker.register('/sw.js').catch(error=>console.warn('Unicorn Chat:',error.message));
}

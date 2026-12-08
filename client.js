const $=id=>document.getElementById(id);
const draft=document.querySelector('#compose textarea');
let me='', peer='', contacts=[], ownAvatar=false, factor="off", mailAvailable=false, version=0;
let generation=0, rendered='', listKey='', idle=false, addingAccount=false;
let inboxCursor=null, noticeTimer, translation=localStorage.getItem('unicorn-translation')||'';
let previews=localStorage.getItem('unicorn-previews')==='1';
const translations=new Map();
let deviceKey=null, deviceAccount='';
const accountName=entry=>entry.title||entry.nickname||entry.name;
let selfProfile=null, searchGeneration=0, sharing=false, lastShare=0;
const myNick=()=>selfProfile?.nickname||me;
const selectedContact=()=>contacts.find(item=>item.name===peer);
const lastSeenFormat=new Intl.RelativeTimeFormat(appLocale,{numeric:'always'});
let serverClockOffset=0, profilePresence=null, profileActivityUntil=0;
function presenceText(person){
 if(!Number.isFinite(person?.lastSeen)||person.lastSeen<=0)return t('Не в сети');
 const elapsed=Math.max(0,Date.now()+serverClockOffset-person.lastSeen);
 if(elapsed<35000)return person.dnd?t('Не беспокоить'):t('В сети');
 const minutes=Math.floor(elapsed/60000);
 if(!minutes)return t('Был(а) только что');
 if(minutes<60)return t('Был(а) ')+lastSeenFormat.format(-minutes,'minute');
 const hours=Math.floor(minutes/60);
 if(hours<24)return t('Был(а) ')+lastSeenFormat.format(-hours,'hour');
 const days=Math.floor(hours/24);
 if(days<30)return t('Был(а) ')+lastSeenFormat.format(-days,'day');
 if(days<365)return t('Был(а) ')+lastSeenFormat.format(-Math.floor(days/30),'month');
 return t('Был(а) год назад или раньше');
}
const activityLabels={
 "spotify": "Spotify",
 "youtube-music": "YouTube Music",
 "roblox": "Roblox",
 "cs2": "Counter-Strike 2",
 "dota2": "Dota 2",
 "valorant": "VALORANT",
 "fortnite": "Fortnite",
 "minecraft": "Minecraft",
 "gta-v": "GTA V",
 "overwatch": "Overwatch",
 "rocket-league": "Rocket League",
 "apex-legends": "Apex Legends",
 "terraria": "Terraria",
 "stardew-valley": "Stardew Valley",
 "hades": "Hades"
};
function activityText(person){
 const id=person?.activity;
 if(!Object.hasOwn(activityLabels,id))return '';
 return t(id==='spotify'||id==='youtube-music'?'Слушает {activity}':'Играет в {activity}').replace('{activity}',activityLabels[id]);
}
function renderProfilePresence(person){
 $('publicPresence').textContent=presenceText(person);
 const activity=activityText(person);
 $('publicActivity').textContent=activity;
 $('publicActivity').hidden=!activity;
}
const shareActivity=$('shareDesktopActivity');
const onWindows=/^Win/i.test(navigator.userAgentData?.platform||navigator.platform||'');
const nativeActivityAvailable=()=>typeof window.unicornReadActivity==='function';
const activityPreference=account=>'unicorn-activity:'+account;
let activityPending=false, activityEpoch=0, activityAnnounced='', activityUpload=Promise.resolve(), lastDetectedActivity=null;
function showActivitySetting(){
 const native=nativeActivityAvailable();
 $('desktopActivitySetting').hidden=!native&&!onWindows;
 $('desktopActivityDownload').hidden=native;
 shareActivity.disabled=!native;
 shareActivity.checked=!!me&&localStorage.getItem(activityPreference(me))==='1';
 $('desktopActivityStatus').textContent=!native?t('Откройте чат в актуальном приложении Unicorn Chat для Windows.'):
  !shareActivity.checked?'':lastDetectedActivity===null?t('Определяем активность…'):
  activityText({activity:lastDetectedActivity})||t('Поддерживаемая музыка или игра сейчас не обнаружена.');
}
window.addEventListener('unicorn-desktop-ready',()=>{
 showActivitySetting();desktopActivityTick();
});
function uploadActivity(account,name){
 const task=activityUpload.then(()=>{
  if(me===account)return api('desktop-activity',{name});
 });
 activityUpload=task.catch(()=>{});
 return task;
}
async function desktopActivityTick(){
 const account=me, epoch=activityEpoch;
 if(!nativeActivityAvailable()||!account||activityPending||localStorage.getItem(activityPreference(account))!=='1')return;
 activityPending=true;
 try{
  let result=await window.unicornReadActivity();
  for(let tries=0;result===null&&tries<4&&me===account&&epoch===activityEpoch;tries++){
   await new Promise(resolve=>setTimeout(resolve,750));
   if(me!==account||epoch!==activityEpoch)return;
   result=await window.unicornReadActivity();
  }
  if(result===null){
   if(me===account&&epoch===activityEpoch)$('desktopActivityStatus').textContent=t('Ожидаем ответ приложения Windows…');
   return;
  }
  if(me!==account||epoch!==activityEpoch)return;
  const name=Object.hasOwn(activityLabels,result)?result:'';
  lastDetectedActivity=name;showActivitySetting();
  if(name||activityAnnounced===account){
   await uploadActivity(account,name);
   if(me===account&&epoch===activityEpoch)activityAnnounced=name?account:'';
  }
 }catch{
  if(me===account&&epoch===activityEpoch)$('desktopActivityStatus').textContent=t('Не удалось обновить активность. Повторим автоматически.');
 }finally{activityPending=false;}
}
shareActivity.onchange=async()=>{
 if(!me)return;
 const account=me;
 localStorage.setItem(activityPreference(account),shareActivity.checked?'1':'0');
 activityEpoch++;lastDetectedActivity=null;showActivitySetting();
 if(shareActivity.checked){desktopActivityTick();return;}
 try{
  await uploadActivity(account,'');
  if(me===account)activityAnnounced='';
 }catch(error){settingsStatus(error.message);}
};
setInterval(desktopActivityTick,12000);
const mobileActivity=/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)||
 (navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
const mobileChoice=$('mobileActivityChoice');
for(const [id,label] of Object.entries(activityLabels))mobileChoice.add(new Option(activityText({activity:id})||label,id));
$('mobileActivitySetting').hidden=!mobileActivity;
function showMobileActivity(value){
 mobileChoice.value=value.name||'';
 const hint=$('mobileActivityStatus');
 hint.textContent=value.name?activityText(value):t('Статус скрыт');
 hint.hidden=false;
}
async function loadMobileActivity(){
 if(!mobileActivity||!me)return;
 const account=me;
 try{
  const result=await api('mobile-activity');
  if(me===account)showMobileActivity({activity:result.name,name:result.name});
 }catch(error){if(me===account)settingsStatus(error.message);}
}
$('mobileActivityForm').onsubmit=async event=>{
 event.preventDefault();
 const button=event.currentTarget.querySelector('button'),account=me;
 if(!account||button.disabled)return;
 button.disabled=true;
 try{
  const result=await api('mobile-activity',{name:mobileChoice.value});
  if(me===account)showMobileActivity({activity:result.name,name:result.name});
 }catch(error){if(me===account)settingsStatus(error.message);}
 finally{button.disabled=false;}
};
let sharedPack=new URLSearchParams(location.search).get('pack');
let community=null;
const translators=new Map();
let games=null,voice=null,emojiPicker=null,voiceNotes=null,media=null;
const hasTranslator=()=>typeof window.LanguageDetector!=='undefined'&&typeof window.Translator!=='undefined';
let detector;
async function localTranslate(text,target){
 detector??=LanguageDetector.create();
 const [detected]=await (await detector).detect(text);
 const source=detected?.detectedLanguage;
 if(!source||source==='und'||source===target)return text;
 const pair=source+':'+target;
 if(!translators.has(pair))translators.set(pair,Translator.create({sourceLanguage:source,targetLanguage:target}));
 return (await translators.get(pair)).translate(text);
}
function getDevice(){
 if(deviceKey&&deviceAccount===me)return deviceKey;
 const account=me;
 deviceAccount=account;
 const task=secureChat.device(account,(path,data)=>{
  if(me!==account)throw new Error(t('Аккаунт изменился'));
  return api(path,data);
 });
 deviceKey=task;
 task.catch(()=>{if(deviceKey===task)deviceKey=null;});
 return task;
}
const systemTheme=matchMedia('(prefers-color-scheme: dark)');
function applyTheme(){
 const saved=localStorage.getItem('unicorn-theme')||'system';
 $('theme').value=saved;
 document.documentElement.dataset.theme=saved==='system'?(systemTheme.matches?'dark':'light'):saved;
}
$('theme').onchange=event=>{localStorage.setItem('unicorn-theme',event.target.value);applyTheme();};
systemTheme.addEventListener('change',applyTheme);
applyTheme();
let replyDraft=null;
function setReply(reply){
 replyDraft=reply;
 $('replyDraft').hidden=!reply;
 $('replyPreview').textContent=reply?reply.sender+' · '+reply.preview:'';
}
$('cancelReply').onclick=()=>setReply(null);
function readText(value){
 try{
  const data=JSON.parse(value);
  if(data?.format==='unicorn-reply-v1'&&typeof data.text==='string')
   return {text:data.text,reply:typeof data.reply?.sender==='string'&&typeof data.reply?.preview==='string'?data.reply:null,forwarded:typeof data.forwarded==='string'?data.forwarded.slice(0,60):null};
 }catch{}
 return {text:value,reply:null};
}
function quote(parent,reply){
 if(!reply)return;
 const block=document.createElement('div');block.className='reply-quote';
 block.textContent=reply.sender.slice(0,60)+' · '+reply.preview.slice(0,140);
 parent.append(block);
}
const pins=()=>new Set(JSON.parse(localStorage.getItem('unicorn-pins:'+me)||'[]'));
$('pinDialog').onclick=()=>toggleChatPin(peer);
async function encryptFor(payload,account,target){
 const key=await getDevice(), participants=await api(route('keys',target));
 if(me!==account)throw new Error(t('Аккаунт изменился'));
 return secureChat.encrypt(payload,account,target,key,participants);
}
async function sendAttachment(file,kind,target,account,metadata={}){
 const packed=await secureChat.packFile(file,metadata);
 const envelope=await encryptFor(packed,account,target);
 if(me!==account)throw new Error(t('Аккаунт изменился'));
 await api(route('upload',target)+'&kind='+kind,new File([envelope],'attachment.enc'));
}
async function openAttachment(message,account,target,signal){
 const response=await fetch('/api/encrypted-file/'+message.id,{signal});
 if(!response.ok)throw new Error(t('Вложение недоступно'));
 const body=await response.text();
 if(account!==me)throw new Error(t('Аккаунт изменился'));
 return secureChat.unpackFile(body,account,target,message.sender,await getDevice(),message.share);
}
function downloadFile(file){
 if(window.unicornNativeDownload)return window.unicornNativeDownload(file);
 const url=URL.createObjectURL(file), link=document.createElement('a');
 link.href=url;link.download=file.name;link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
}
function translatedLine(bubble,text,id){
 if(!hasTranslator()||!translation||!text)return;
 const target=translation, key=id+':'+target;
 const line=document.createElement('div');line.className='translation';line.textContent=t('Перевод…');bubble.append(line);
 if(!translations.has(key)){
  if(translations.size>=300)translations.delete(translations.keys().next().value);
  const request=localTranslate(text,target);
  translations.set(key,request);
  request.catch(()=>translations.delete(key));
 }
 translations.get(key).then(result=>{
  if(result===text)line.remove();else line.textContent=result;
 }).catch(()=>{line.textContent=t('Локальный перевод недоступен');});
}
$('reloadApp').onclick=()=>location.reload();
function status(text=''){
 $('error').textContent=text;$('error').hidden=!text;
 $('callBrowser').hidden=true;
}
$('callBrowser').onclick=()=>window.unicornOpenBrowser?.();
async function api(path, data){
 const opts=data===undefined?{}:data instanceof File?{method:'POST',body:data}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)};
 opts.headers={...(opts.headers||{})};
 let deviceToken;
 try{deviceToken=localStorage.getItem('unicorn-device-token');}catch{}
 if(deviceToken&&/^[a-f0-9]{64}$/.test(deviceToken))opts.headers['X-Unicorn-Device']=deviceToken;
 const response=await fetch('/api/'+path,{...opts,credentials:'same-origin',cache:'no-store'});
 const result=await response.json().catch(()=>null);
 if(!response.ok){
  const fallback=response.status===413?'Сервер отклонил файл из-за размера.':`Ошибка сервера (HTTP ${response.status})`;
  throw Object.assign(new Error(t(result?.error||fallback)),{status:response.status,secondFactor:result?.secondFactor,sessionRequired:result?.sessionRequired===true});
 }
 if(!result)throw new Error(t('Сервер вернул неожиданный ответ'));
 try{
  if(typeof result.deviceToken==='string'&&/^[a-f0-9]{64}$/.test(result.deviceToken)&&result.deviceToken!==deviceToken)
   localStorage.setItem('unicorn-device-token',result.deviceToken);
  if(result.clearDevice)localStorage.removeItem('unicorn-device-token');
 }catch{}
 return result;
}
const route=(path,target=peer)=>path+'?peer='+encodeURIComponent(target);
function avatar(name,hasPhoto,account=name){
 const item=document.createElement(hasPhoto?'img':'span');
 item.className='avatar';
 if(hasPhoto){item.alt='';item.src='/api/avatar?name='+encodeURIComponent(account)+'&v='+version;}
 else item.textContent=Array.from(name)[0]?.toUpperCase()||'✦';
 return item;
}
function profileLink(person,photo=false){
 const button=document.createElement('button');button.type='button';button.className='profile-link';
 if(photo)button.append(avatar(accountName(person),person.avatar,person.name));
 button.append(document.createTextNode(accountName(person)));
 if(person.isOwner){
  const badge=document.createElement('span');badge.className='creator-badge';badge.textContent=t('Создатель');button.append(badge);
 }
 button.onclick=()=>openProfile(person.name);
 return button;
}
async function openProfile(name){
 try{
  const account=me;
  const {person}=await api('profile?name='+encodeURIComponent(name));
  if(account!==me)return;
  profilePresence=person;profileActivityUntil=Date.now()+45000;
  $('publicAvatar').replaceChildren(avatar(person.nickname,person.avatar,person.name));
  $('profileName').textContent=person.nickname;
  $('publicUsername').textContent='@'+person.username;
  $('creatorProfileBadge').hidden=!person.isOwner;
  renderProfilePresence(person);
  $('publicRoles').textContent=(person.roles||[]).join(' · ');
  $('publicRoles').hidden=!person.roles?.length;
  $('publicBio').textContent=person.bio;
  $('publicBio').hidden=!person.bio;
  $('profileDialog').showModal();
 }catch(err){status(err.message);}
}
$('closeProfile').onclick=()=>$('profileDialog').close();
function contactTitle(){
 const title=$('title'), selected=contacts.find(p=>p.name===peer);
 if(!selected){title.textContent=t('Переписка');return;}
 if(selected.isGroup)title.textContent=accountName(selected);
 else{
  const presence=document.createElement('span');presence.className='contact-presence';
  presence.textContent=selected.isBot?t('Бот'):presenceText(selected);
  presence.dataset.online=String(presence.textContent===t('В сети'));
  title.replaceChildren(profileLink(selected,true),presence);
  const activity=activityText(selected);
  if(activity){
   const label=document.createElement('span');label.className='contact-activity';label.textContent=activity;
   title.append(label);
  }
 }
}
let filter='all', latestShown=0, readPending=false;
const readThrough=new Map(), drafts=new Map();
const logView=()=>$('messages');
const isAtEnd=()=>{
 const log=logView();
 return log.scrollHeight-log.scrollTop-log.clientHeight<54;
};
function markRead(){
 const account=me,target=peer,id=latestShown;
 if(!account||!target||!id||document.hidden||readPending||!isAtEnd()||id<=(readThrough.get(target)||0))return;
 readPending=true;
 api(route('read',target),{id}).then(()=>{
  if(account!==me)return;
  readThrough.set(target,id);
  const contact=contacts.find(item=>item.name===target);
  if(contact&&(!contact.latest||contact.latest<=id)){contact.unread=0;renderContacts();}
 }).catch(()=>{}).finally(()=>{readPending=false;});
}
function updateScroll(){
 $('jumpLatest').hidden=!peer||isAtEnd();
 markRead();
}
logView().onscroll=updateScroll;
$('jumpLatest').onclick=()=>{
 logView().scrollTop=logView().scrollHeight;updateScroll();
};
document.addEventListener('visibilitychange',updateScroll);
$('chatFilters').onclick=event=>{
 const choice=event.target.closest('button[data-filter]');
 if(!choice)return;
 filter=choice.dataset.filter;
 for(const button of $('chatFilters').querySelectorAll('button'))
  button.setAttribute('aria-pressed',String(button===choice));
 renderContacts();
};
const dayFormat=new Intl.DateTimeFormat(appLocale,{day:'numeric',month:'long',year:'numeric'});
const dialogMenu=$('dialogMenu'), clearHistoryDialog=$('clearHistoryDialog');
let clearHistoryTarget=null;
function openClearHistory(person){
 clearHistoryTarget=person;
 $('clearHistoryEveryone').hidden=!!person.isGroup&&person.owner!==me;
 $('clearHistoryText').textContent=accountName(person);
 clearHistoryDialog.showModal();
}
for(const [id,action] of [['clearHistorySelf','clear'],['clearHistoryEveryone','clear-all']]){
 $(id).onclick=()=>{
  const person=clearHistoryTarget;
  clearHistoryDialog.close();
  if(person)act(()=>dialogAction(person,action));
 };
}
$('cancelClearHistory').onclick=()=>clearHistoryDialog.close();
clearHistoryDialog.addEventListener('close',()=>{clearHistoryTarget=null;});
let dialogMenuAnchor=null;
function closeDialogMenu(restore=false){
 if(dialogMenu.hidden)return;
 dialogMenu.hidden=true;
 if(restore)dialogMenuAnchor?.focus();
 dialogMenuAnchor=null;
}
function toggleChatPin(name){
 const pinned=pins();
 if(pinned.has(name))pinned.delete(name);else pinned.add(name);
 localStorage.setItem('unicorn-pins:'+me,JSON.stringify([...pinned]));
 renderContacts();
}
function renderFolderFilters(){
 const folders=$('chatFolders');
 const names=[...new Set(contacts.map(person=>person.folder).filter(Boolean))].sort((a,b)=>a.localeCompare(b,appLocale));
 if(filter.startsWith('folder:')&&!names.includes(filter.slice(7)))filter='all';
 folders.replaceChildren(...names.map(name=>{
  const button=document.createElement('button');
  button.type='button';button.dataset.filter='folder:'+name;button.textContent=name;
  return button;
 }));
 folders.hidden=!names.length;
 for(const button of $('chatFilters').querySelectorAll('button[data-filter]'))
  button.setAttribute('aria-pressed',String(button.dataset.filter===filter));
}
async function dialogAction(person,action,value){
 const account=me;
 const {settings,removed}=await api('dialog-action',{action,peer:person.name,value});
 if(account!==me)return;
 const name=person.name;
 if(removed||action==='delete'){
  const affected=new Set(removed||[name]), pinned=pins();
  contacts=contacts.filter(item=>!affected.has(item.name));
  for(const id of affected){pinned.delete(id);drafts.delete(id);readThrough.delete(id);}
  localStorage.setItem('unicorn-pins:'+me,JSON.stringify([...pinned]));
  if(affected.has(peer)){
   if(voice?.inUse())await voice.end(true);
   choose('');
   drafts.delete(name);
  }
 }else{
  const current=contacts.find(item=>item.name===name);
  if(current&&settings){
   const {archived,unread,muted,folder,blocked,cleared}=settings;
   Object.assign(current,{archived,manualUnread:unread,muted,folder,blocked,cleared});
  }
  if(current&&['clear','clear-all'].includes(action))Object.assign(current,{unread:0,manualUnread:0,latest:0});
  if(['clear','clear-all'].includes(action)&&peer===name){
   generation++;rendered='';latestShown=0;
   resetMessageActions();$('messages').replaceChildren();$('pinnedMessage').hidden=true;
  }
 }
 if($('notice').dataset.peer===name)$('notice').hidden=true;
 renderContacts();await refresh();
}
function showDialogMenu(person,anchor,x,y){
 dialogMenuAnchor=anchor;
 const add=(icon,label,action,danger=false,submenu=false)=>{
  const button=document.createElement('button');
  button.type='button';button.setAttribute('role','menuitem');
  if(danger)button.classList.add('danger');
  const decorative=document.createElement('span');decorative.textContent=icon;decorative.setAttribute('aria-hidden','true');
  const text=document.createElement('span');text.textContent=t(label);
  button.append(decorative,text);
  if(submenu){const arrow=document.createElement('span');arrow.textContent='›';arrow.setAttribute('aria-hidden','true');button.append(arrow);}
  button.onclick=()=>{if(!submenu)closeDialogMenu(true);action();};
  dialogMenu.append(button);
 };
 const run=(action,value)=>act(()=>dialogAction(person,action,value));
 const confirmAction=(action,label)=>()=>{if(confirm(t(label)))run(action);};
 const submenu=items=>{
  dialogMenu.replaceChildren();
  add('‹','Назад',()=>showDialogMenu(person,anchor,x,y),false,true);
  items();
  placeDialogMenu(x,y);
 };
 dialogMenu.replaceChildren();
 add('↗','Открыть в новом окне',()=>{
  const url=new URL('/',location.origin);url.searchParams.set('chat',person.name);
  window.open(url.href,'_blank','noopener,popup');
 });
 add('▣',person.archived?'Вернуть из архива':'Архивировать',()=>run('archive',!person.archived));
 add('☆',pins().has(person.name)?'Открепить чат':'Закрепить чат',()=>toggleChatPin(person.name));
 if(!person.isGroup){
  add('♬','Уведомления',()=>submenu(()=>{
   if(person.muted>Date.now()+serverClockOffset)add('♬','Включить уведомления',()=>run('mute',0));
   for(const [label,seconds] of [['На 1 час',3600],['На 8 часов',28800],['На 2 дня',172800],['Навсегда',-1]])
    add('−',label,()=>run('mute',seconds));
  }),false,true);
  add('○',person.manualUnread?'Снять отметку «Непрочитанное»':'Пометить непрочитанным',()=>run('unread',!person.manualUnread));
 }
 add('▱','Добавить в папку',()=>submenu(()=>{
  for(const name of [...new Set(contacts.map(item=>item.folder).filter(Boolean))].sort())
   add('▱',name,()=>run('folder',name));
  add('+','Новая папка',()=>{
   const value=prompt(t('Название папки'));
   if(value?.trim())run('folder',value);
  });
  if(person.folder)add('−','Убрать из папки',()=>run('folder',''));
 }),false,true);
 if(!person.isGroup)add('⊘',person.blocked?'Разблокировать пользователя':'Заблокировать пользователя',()=>{
  if(person.blocked||confirm(t('Заблокировать сообщения и личные звонки от этого пользователя?')))run('block',!person.blocked);
 });
 add('◇','Очистить историю',()=>openClearHistory(person));
 if(person.isGroup){
  add('✦','Боты группы',()=>openGroupBots(person.name));
  add('↪',person.parent?'Покинуть подчат':'Покинуть группу',confirmAction('leave','Покинуть этот чат?'),true);
  if(person.owner===me)add('×',person.parent?'Удалить подчат':'Удалить группу',
   confirmAction('delete-group','Удалить этот чат и его подчаты у всех участников?'),true);
 }else add('×','Удалить чат',confirmAction('delete','Удалить этот чат из своего списка и очистить историю у себя?'),true);
 dialogMenu.hidden=false;placeDialogMenu(x,y);
}
function placeDialogMenu(x,y){
 dialogMenu.style.left=Math.max(6,Math.min(x,innerWidth-dialogMenu.offsetWidth-6))+'px';
 dialogMenu.style.top=Math.max(6,Math.min(y,innerHeight-dialogMenu.offsetHeight-6))+'px';
 dialogMenu.querySelector('button')?.focus({preventScroll:true});
}
document.addEventListener('pointerdown',event=>{if(!dialogMenu.contains(event.target))closeDialogMenu();});
window.addEventListener('resize',()=>closeDialogMenu());
document.addEventListener('keydown',event=>{
 if(dialogMenu.hidden)return;
 if(event.key==='Escape'){event.preventDefault();closeDialogMenu(true);}
 if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
 event.preventDefault();
 const buttons=[...dialogMenu.querySelectorAll('button')], index=buttons.indexOf(document.activeElement);
 const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:
  (index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;
 buttons[next]?.focus();
});
let pendingChat=new URLSearchParams(location.search).get('chat');
function renderContacts(){
 const pinned=pins();
 const list=contacts.map(({lastSeen,dnd,...contact})=>contact);
 const key=JSON.stringify([list,me,peer,ownAvatar,version,selfProfile?.nickname,[...pinned],filter,presenceText(selectedContact())]);
 if(key===listKey)return;
 listKey=key;
 renderFolderFilters();
 const shown=contacts.filter(person=>{
  if(filter==='archive')return !!person.archived;
  if(person.archived)return false;
  if(filter==='unread')return person.unread>0||person.manualUnread;
  if(filter==='groups')return person.isGroup;
  if(filter.startsWith('folder:'))return person.folder===filter.slice(7);
  return true;
 });
 $('noContacts').hidden=shown.length>0;
 $('noContacts').textContent=filter==='unread'?t('Новых сообщений нет.'):filter==='groups'?t('Групп пока нет.'):t('Найдите собеседника по его имени пользователя.');
 $('selfAvatar').replaceChildren(avatar(myNick(),ownAvatar,me));
 $('profileAvatar').replaceChildren(avatar(myNick(),ownAvatar,me));
 $('removeAvatar').disabled=!ownAvatar;
 $('contacts').replaceChildren(...shown.sort((a,b)=>Number(pinned.has(b.name))-Number(pinned.has(a.name))).map(person=>{
  const button=document.createElement('button');
  button.className='contact'+(person.parent?' subchat':'');
  button.setAttribute('aria-pressed',String(peer===person.name));
  const name=document.createElement('span');name.className='contact-name';name.textContent=(person.parent?'↳ ':'')+accountName(person);
  const details=document.createElement('span');details.className='contact-details';
  if(person.isBot){const badge=document.createElement('span');badge.className='bot-badge';badge.textContent=t('Бот');details.append(badge);}
  if(person.isOwner){const badge=document.createElement('span');badge.className='creator-badge';badge.textContent=t('Создатель');details.append(badge);}
  if(pinned.has(person.name)){const mark=document.createElement('span');mark.className='pinned';mark.textContent='★';mark.setAttribute('aria-label',t('Закреплён'));details.append(mark);}
  if(person.unread||person.manualUnread){
   const count=document.createElement('span');count.className='unread-count';count.textContent=person.unread>99?'99+':person.unread||'•';
   count.setAttribute('aria-label',t('Непрочитанных: ')+person.unread);details.append(count);
  }
  button.append(avatar(accountName(person),person.avatar,person.name),name,details);
  button.setAttribute('aria-haspopup','menu');
  button.oncontextmenu=event=>{
   event.preventDefault();showDialogMenu(person,button,event.clientX,event.clientY);
  };
  button.onkeydown=event=>{
   if(event.key!=='ContextMenu'&&!(event.shiftKey&&event.key==='F10'))return;
   event.preventDefault();const bounds=button.getBoundingClientRect();
   showDialogMenu(person,button,bounds.left,bounds.bottom);
  };
  button.onclick=()=>choose(person.name);return button;
 }));
 contactTitle();
 const selectedBot=!!selectedContact()?.isBot;
 $('botChatNotice').hidden=!selectedBot;
 if(!selectedBot)$('startBot').hidden=true;
 $('attachButton').hidden=selectedBot;
 $('stickerButton').hidden=selectedBot;
 $('start').hidden=!peer||!!selectedContact()?.isGroup||selectedBot;
 $('pinDialog').hidden=!peer;
 $('pinDialog').textContent=pinned.has(peer)?'★':'☆';
 $('pinDialog').setAttribute('aria-pressed',String(pinned.has(peer)));
 $('openMedia').hidden=!peer||selectedBot;
 const group=selectedContact();
 $('openGroupBots').hidden=!group?.isGroup;
 $('manageGroupTopics').hidden=!group?.isGroup||!(selfProfile?.isOwner||group.owner===me);
 voice?.updateButton();
 if(selectedBot)$('voiceNoteButton').hidden=true;
 else voiceNotes?.update();
}

const messageMenu=$('messageMenu'), selection=new Map();
const forwardDialog=$('forwardMessages'), forwardForm=$('forwardForm');
const quickReactions=['❤️','👍','👎','🔥','🥰','👏','😁'];
const extraReactions=['🎉','😮','😢','🤔','💯'];
let forwardEntries=[], focusedMessage=0, pendingReveal=0, menuAnchor=null;
let incomingLink=Number(new URL(location.href).searchParams.get('message'))||0;
function actionButton(label,action){
 const button=document.createElement('button');button.type='button';
 button.textContent=label;button.onclick=action;return button;
}
function closeMessageMenu(restore=false){
 messageMenu.hidden=true;
 if(restore&&menuAnchor?.isConnected)menuAnchor.focus({preventScroll:true});
 menuAnchor=null;
}
function resetMessageActions(){
 closeMessageMenu();selection.clear();syncSelection();
 focusedMessage=0;pendingReveal=0;$('pinnedMessage').hidden=true;
 if(forwardDialog.open)forwardDialog.close();
}
function syncSelection(){
 $('selectionBar').hidden=!selection.size;
 $('selectionCount').textContent=t('Выбрано: ')+selection.size;
 $('forwardSelection').disabled=[...selection.values()].some(entry=>!canForward(entry));
 $('deleteSelection').hidden=[...selection.values()].some(entry=>entry.message.sender!==me&&!selfProfile?.isOwner);
}
function clearSelection(){
 selection.clear();syncSelection();
 for(const bubble of logView().querySelectorAll('.message-chosen'))bubble.classList.remove('message-chosen');
}
function toggleSelection(entry,bubble){
 const id=entry.message.id;
 if(selection.has(id))selection.delete(id);
 else selection.set(id,entry);
 bubble.classList.toggle('message-chosen',selection.has(id));syncSelection();
}
$('cancelSelection').onclick=clearSelection;
$('forwardSelection').onclick=()=>openForward([...selection.values()]);
$('deleteSelection').onclick=()=>deleteMessages([...selection.values()]);
function deleteMessages(entries){
 if(!entries.length||!confirm(entries.length===1?t('Удалить сообщение у всех участников?'):t('Удалить выбранные сообщения у всех участников?')))return;
 const {account,target}=entries[0];
 if(account!==me&&!selfProfile?.isOwner||target!==peer)return;
 act(async()=>{
  await api(route('delete-message',target),{ids:entries.map(entry=>entry.message.id)});
  if(target===peer)clearSelection();
 });
}
function renderMessageToolbar(data){
 const button=$('pinnedMessage');button.hidden=!data.pinned;
 const item=data.messages.find(message=>message.id===data.pinned);
 button.textContent=item?t('Закреплено · ')+(item.senderNick||item.sender):t('Закреплённое сообщение');
 button.onclick=()=>focusMessage(data.pinned);
}
function focusMessage(id){
 focusedMessage=id;pendingReveal=id;
 if(logView().querySelector('[data-message="'+id+'"]'))revealMessage();
 else refresh();
}
function revealMessage(data){
 if(!pendingReveal)return;
 const item=logView().querySelector('[data-message="'+pendingReveal+'"]');
 if(!item&&!data)return;
 pendingReveal=0;
 if(!item){status(t('Сообщение недоступно'));return;}
 item.scrollIntoView({block:'center'});
 item.focus({preventScroll:true});
 item.classList.add('message-highlight');
 setTimeout(()=>item.classList.remove('message-highlight'),1800);
}
async function openMessageLink(account,stamp){
 if(!Number.isSafeInteger(incomingLink)||incomingLink<1)return;
 const id=incomingLink;
 try{
  const result=await api('message-link?id='+id);
  if(stamp!==generation||account!==me)return;
  incomingLink=0;
  choose(result.peer);
  focusMessage(id);
 }catch(error){
  if(stamp!==generation)return;
  incomingLink=0;status(error.message);
 }
}
async function copyMessageValue(value){
 if(navigator.clipboard?.writeText){
  try{await navigator.clipboard.writeText(value);status(t('Скопировано'));return;}catch{}
 }
 const input=document.createElement('textarea');
 input.value=value;input.className='clipboard-helper';input.readOnly=true;
 document.body.append(input);input.select();
 let copied=false;
 try{copied=document.execCommand('copy');}finally{input.remove();}
 if(!copied)throw new Error(t('Не удалось скопировать'));
 status(t('Скопировано'));
}
function reactTo(entry,emoji){
 if(entry.account!==me||entry.target!==peer)return;
 const {message,target}=entry;
 const selected=message.reactions?.some(item=>item.mine&&item.emoji===emoji);
 act(()=>api(route('react-message',target),{id:message.id,emoji:selected?null:emoji}));
}
function showMessageMenu(entry,bubble,point){
 const {message,account,target,display}=entry;
 if(account!==me&&!(selfProfile?.isOwner&&target.startsWith('#'))||target!==peer)return;
 menuAnchor=bubble;
 const choices=document.createElement('div');choices.className='reaction-choices';
 const extra=document.createElement('div');extra.className='reaction-choices';extra.hidden=true;
 function emojiButton(emoji){
  const button=actionButton(emoji,()=>{closeMessageMenu(true);reactTo(entry,emoji);});
  button.setAttribute('aria-label',t('Реакция ')+emoji);
  button.setAttribute('aria-pressed',String(!!message.reactions?.some(item=>item.mine&&item.emoji===emoji)));
  return button;
 }
 const expand=actionButton('＋',()=>{
  extra.hidden=!extra.hidden;expand.setAttribute('aria-expanded',String(!extra.hidden));
  positionMenu(point);
 });
 expand.setAttribute('aria-label',t('Другие реакции'));expand.setAttribute('aria-expanded','false');
 choices.append(...quickReactions.map(emojiButton),expand);
 extra.append(...extraReactions.map(emojiButton));
 const list=document.createElement('div');list.className='message-actions';
 function add(label,action){
  list.append(actionButton(label,async()=>{
   closeMessageMenu(true);
   try{await action();}catch(error){status(error.message);}
  }));
 }
 if(!message.botMessage)add(t('Ответить'),()=>{setReply({sender:display,preview:entry.preview().slice(0,140)});draft.focus();});
 if(!message.botMessage&&message.sender===account&&entry.value())add(t('Изменить'),()=>openEditor(message.id,account,target,entry.value()));
 add(entry.pinned?t('Открепить'):t('Закрепить'),()=>act(()=>api(route('pin-message',target),{id:message.id,pinned:!entry.pinned})));
 if(entry.value())add(t('Копировать текст'),()=>copyMessageValue(entry.value().text));
 add(t('Копировать ссылку'),()=>{
  const link=new URL('/',location.origin);link.searchParams.set('message',message.id);
  return copyMessageValue(link.href);
 });
 if(canForward(entry))add(t('Переслать'),()=>openForward([entry]));
 if(message.sender===account||selfProfile?.isOwner&&target.startsWith('#'))add(t('Удалить'),()=>deleteMessages([entry]));
 add(selection.has(message.id)?t('Снять выбор'):t('Выбрать'),()=>toggleSelection(entry,bubble));
 messageMenu.replaceChildren(choices,extra,list);
 if(message.sender===account&&!target.startsWith('#')){
  const receipt=document.createElement('div');receipt.className='message-receipt';
  receipt.textContent=entry.read?t('✓✓ Прочитано · ')+(selectedContact()?.nickname||target):t('✓ Отправлено');
  messageMenu.append(receipt);
 }
 messageMenu.hidden=false;positionMenu(point);
 list.firstElementChild.focus({preventScroll:true});
}
function positionMenu(point){
 const {offsetWidth:width,offsetHeight:height}=messageMenu;
 messageMenu.style.left=Math.max(8,Math.min(point.left,innerWidth-width-8))+'px';
 messageMenu.style.top=Math.max(8,Math.min(point.bottom,innerHeight-height-8))+'px';
}
document.addEventListener('pointerdown',event=>{
 if(!messageMenu.hidden&&!messageMenu.contains(event.target))closeMessageMenu();
});
document.addEventListener('focusin',event=>{
 if(!messageMenu.hidden&&!messageMenu.contains(event.target))closeMessageMenu();
});
document.addEventListener('keydown',event=>{
 if(event.key==='Escape'&&!messageMenu.hidden){event.preventDefault();closeMessageMenu(true);}
 else if(event.key==='Escape'&&selection.size&&!document.querySelector('dialog[open]'))clearSelection();
});
window.addEventListener('resize',()=>closeMessageMenu());
logView().addEventListener('scroll',()=>closeMessageMenu());
function canForward(entry){
 const message=entry.message;
 return !!(entry.value()||message.encryptedAttachment||message.filename||message.sticker);
}
function renderForwardPreview(){
 $('forwardPreview').replaceChildren(...forwardEntries.map(entry=>{
  const card=document.createElement('div'), label=document.createElement('small');
  label.textContent=entry.value()?.forwarded||entry.display;
  card.append(label,document.createTextNode(entry.preview().slice(0,160)));
  return card;
 }));
}
function openForward(entries){
 const targets=contacts.filter(person=>!person.isBot);
 const select=forwardForm.elements.target;
 select.replaceChildren(new Option(t('Выберите диалог'),''),...targets.map(person=>new Option(accountName(person),person.name)));
 forwardEntries=entries.slice().sort((a,b)=>a.message.id-b.message.id);
 $('includeForwardAuthor').checked=true;renderForwardPreview();
 $('forwardError').textContent=targets.length?'':t('Добавьте ещё один диалог, чтобы переслать сообщение.');
 forwardDialog.showModal();
}
async function forwardMessage(entry,destination,withAuthor){
 const {message,account,target,display}=entry;
 if(account!==me)throw new Error(t('Аккаунт изменился'));
 const value=entry.value();
 if(value){
  const payload=withAuthor?JSON.stringify({format:'unicorn-reply-v1',text:value.text,forwarded:value.forwarded||display}):value.text;
  const text=await encryptFor(payload,account,destination);
  if(account!==me)throw new Error(t('Аккаунт изменился'));
  await api(route('send',destination),{text});
  return;
 }
 const kind=message.encryptedAttachment||(message.sticker?'sticker':'file');
 let file;
 if(message.encryptedAttachment)file=await openAttachment(message,account,target);
 else{
  const path=message.sticker?'/api/sticker-image?message=1&id=':'/api/file/';
  const response=await fetch(path+message.id);
  if(!response.ok)throw new Error(t('Вложение недоступно'));
  const blob=await response.blob();
  file=new File([blob],message.filename||'sticker',{type:blob.type});
 }
 if(account!==me)throw new Error(t('Аккаунт изменился'));
 await sendAttachment(file,kind,destination,account,{forwarded:withAuthor?(file.forwarded||display):null,duration:file.duration,pack:file.pack});
}
$('cancelForward').onclick=()=>forwardDialog.close();
forwardDialog.addEventListener('cancel',event=>{
 if($('sendForward').disabled)event.preventDefault();
});
forwardForm.onsubmit=async event=>{
 event.preventDefault();
 const destination=forwardForm.elements.target.value;
 if(!destination||$('sendForward').disabled)return;
 $('forwardError').textContent='';
 $('sendForward').disabled=$('cancelForward').disabled=true;
 forwardForm.elements.target.disabled=true;
 const queue=forwardEntries,withAuthor=$('includeForwardAuthor').checked;
 $('includeForwardAuthor').disabled=true;
 try{
  while(queue.length&&forwardDialog.open&&queue===forwardEntries){
   const entry=queue[0];
   await forwardMessage(entry,destination,withAuthor);
   queue.shift();renderForwardPreview();
  }
  if(queue!==forwardEntries||!forwardDialog.open)return;
  forwardDialog.close();clearSelection();choose(destination);refresh();
 }catch(error){
  if(queue===forwardEntries)$('forwardError').textContent=error.message;
 }finally{
  $('sendForward').disabled=$('cancelForward').disabled=false;
  forwardForm.elements.target.disabled=false;$('includeForwardAuthor').disabled=false;
 }
};

const voicePlayers=new Map();
function clearVoicePlayers(keep=new Set()){
 for(const [id,item] of voicePlayers){
  if(keep.has(id))continue;
  item.controller?.abort();
  item.audio.pause();
  if(item.url)URL.revokeObjectURL(item.url);
  voicePlayers.delete(id);
 }
}
function attachmentAuthor(container,file){
 if(!file.forwarded)return;
 const existing=container.querySelector('.forward-label');
 if(existing)return;
 const label=document.createElement('div');label.className='forward-label';
 label.textContent=t('Переслано от ')+file.forwarded;container.prepend(label);
}
function voiceTime(seconds){
 const value=Math.floor(Math.max(0,Number(seconds)||0));
 return Math.floor(value/60)+':'+String(value%60).padStart(2,'0');
}
async function voiceWave(file,bars,alive){
 const Audio=window.AudioContext||window.webkitAudioContext;
 if(!Audio)return;
 const context=new Audio();
 try{
  const decoded=await context.decodeAudioData(await file.arrayBuffer());
  if(!alive())return;
  const samples=decoded.getChannelData(0), levels=[];
  for(let i=0;i<bars.length;i++){
   const start=Math.floor(samples.length*i/bars.length), end=Math.floor(samples.length*(i+1)/bars.length);
   const step=Math.max(1,Math.floor((end-start)/180));let peak=0;
   for(let j=start;j<end;j+=step)peak=Math.max(peak,Math.abs(samples[j]));
   levels.push(peak);
  }
  const max=Math.max(.001,...levels);
  bars.forEach((bar,i)=>bar.style.setProperty('--level',String(Math.max(.12,Math.sqrt(levels[i]/max)))));
 }finally{await context.close().catch(()=>{});}
}
function voiceNotePlayer(message,account,target){
 if(voicePlayers.has(message.id))return voicePlayers.get(message.id).node;
 const node=document.createElement('div');node.className='voice-note-player';
 const audio=document.createElement('audio');audio.preload='metadata';audio.hidden=true;
 const row=document.createElement('div');row.className='voice-note-row';
 const play=actionButton('▶',toggle);play.className='voice-note-play';
 const content=document.createElement('div');content.className='voice-note-content';
 const waveform=document.createElement('div');waveform.className='voice-note-waveform';
 const bars=Array.from({length:36},()=>{
  const bar=document.createElement('span');bar.className='voice-note-bar';bar.setAttribute('aria-hidden','true');
  return bar;
 });
 const seek=document.createElement('input');seek.type='range';seek.min='0';seek.step='.1';seek.value='0';seek.disabled=true;
 seek.setAttribute('aria-label',t('Перемотка голосового сообщения'));
 const time=document.createElement('small');time.className='voice-note-time';
 waveform.append(...bars,seek);content.append(waveform,time);row.append(play,content);node.append(row,audio);
 const item={node,audio,url:null,controller:new AbortController(),duration:0};
 voicePlayers.set(message.id,item);
 function alive(){return voicePlayers.get(message.id)===item;}
 function duration(){return Number.isFinite(audio.duration)&&audio.duration>0?audio.duration:item.duration;}
 function update(){
  const total=duration(), pos=Math.min(audio.currentTime,total);
  seek.disabled=!total;
  if(total){seek.max=String(total);seek.value=String(pos);}
  time.textContent=pos>0?voiceTime(pos)+' / '+voiceTime(total):total?voiceTime(total):t('Голосовое сообщение');
  bars.forEach((bar,i)=>bar.classList.toggle('played',total>0&&i/bars.length<pos/total));
  play.textContent=audio.paused?'▶':'❚❚';
  play.setAttribute('aria-label',t(audio.paused?'Прослушать голосовое':'Поставить голосовое на паузу'));
 }
 async function toggle(){
  if(!audio.paused){audio.pause();return;}
  if(play.disabled)return;
  play.disabled=true;
  try{
   if(!item.url){
    const file=await openAttachment(message,account,target,item.controller.signal);
    if(!alive())return;
    if(!file.type.startsWith('audio/'))throw new Error(t('Формат записи не поддерживается'));
    item.duration=file.duration||0;attachmentAuthor(node,file);
    item.url=URL.createObjectURL(file);audio.src=item.url;
    voiceWave(file,bars,alive).catch(()=>{});
   }
   for(const other of voicePlayers.values())if(other!==item)other.audio.pause();
   if(audio.ended)audio.currentTime=0;
   await audio.play();
  }catch(error){if(alive())status(error.message);}
  finally{play.disabled=false;update();}
 }
 seek.oninput=()=>{audio.currentTime=Number(seek.value);update();};
 for(const event of ['timeupdate','durationchange','play','pause','ended'])audio.addEventListener(event,update);
 update();
 return node;
}
function voicePlayer(message,account,target){
 if(voicePlayers.has(message.id))return voicePlayers.get(message.id).node;
 const node=document.createElement('div');node.className='voice-message';
 const audio=document.createElement('audio');audio.controls=true;audio.preload='metadata';audio.hidden=true;
 const play=actionButton(message.encryptedAttachment==='music'?t('Прослушать аудио'):t('Прослушать голосовое'),async()=>{
  play.disabled=true;
  try{
   const file=await openAttachment(message,account,target);
   if(voicePlayers.get(message.id)!==item)return;
   if(!file.type.startsWith('audio/'))throw new Error(t('Формат записи не поддерживается'));
   attachmentAuthor(node,file);
   item.url=URL.createObjectURL(file);audio.src=item.url;audio.hidden=false;play.hidden=true;
   audio.play().catch(()=>{});
  }catch(error){status(error.message);}
  finally{play.disabled=false;}
 });
 play.className='alt';node.append(play,audio);
 const item={node,audio,url:null};voicePlayers.set(message.id,item);
 return node;
}
const stickerUrls=new Set();
function clearStickerUrls(){
 for(const url of stickerUrls)URL.revokeObjectURL(url);
 stickerUrls.clear();
}
function stickerMedia(mime,src){
 const video=typeof mime==='string'&&mime.startsWith('video/');
 const node=document.createElement(video?'video':'img');
 if(video){node.dataset.stickerVideo='';node.muted=true;node.autoplay=!reducedMotion();node.loop=true;node.playsInline=true;node.preload='metadata';node.setAttribute('aria-label',t('Стикер'));}
 else{node.alt=t('Стикер');node.loading='lazy';}
 if(src)node.src=src;
 return node;
}
function emojiOnly(text){
 const remainder=text.trim().replace(/[#*0-9]\ufe0f?\u20e3/gu,'')
  .replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200d\ufe0e\ufe0f\u{e0020}-\u{e007f}\s]/gu,'');
 return !remainder&&/\p{Extended_Pictographic}|\p{Regional_Indicator}|[#*0-9]\ufe0f?\u20e3/u.test(text);
}
function stickerPackLink(pack){
 const url=new URL('/',location.origin);
 url.searchParams.set('pack',pack);return url.href;
}
function render(data){
 const key=JSON.stringify(data);
 if(key===rendered)return;
 rendered=key;
 const log=logView(), nearEnd=isAtEnd(), oldTop=log.scrollTop;
 latestShown=data.latest??data.messages.at(-1)?.id??0;
 $('startBot').hidden=!selectedContact()?.isBot||data.messages.length>0;
 closeMessageMenu();
 renderMessageToolbar(data);
 const present=new Set(data.messages.map(message=>message.id));
 clearVoicePlayers(present);
 clearStickerUrls();
 media.retainPreviews(data.messages);
 for(const id of selection)if(!present.has(id))selection.delete(id);
 syncSelection();
 let lastDay='';
 log.replaceChildren(...data.messages.flatMap((message,index)=>{
  const date=dayFormat.format(new Date(message.created));
  let separator;
  if(date!==lastDay){
   separator=document.createElement('div');separator.className='message-day';separator.textContent=date;lastDay=date;
  }
  const bubble=document.createElement('article');
  const groupChat=peer.startsWith('#');
  const next=data.messages[index+1];
  const lastInRun=groupChat&&(!next||next.sender!==message.sender||dayFormat.format(new Date(next.created))!==date);
  bubble.className='bubble'+(message.sender===me?' mine':'')+(groupChat?' group-message':' direct-message');
  if(message.encryptedAttachment==='sticker'||message.sticker)bubble.classList.add('bare-message');
  bubble.dataset.message=message.id;
  bubble.tabIndex=0;
  bubble.classList.toggle('message-chosen',selection.has(message.id));
  const account=me,target=peer, display=message.senderNick||message.sender;
  let editable=message.body&&(message.botMessage||!message.body.startsWith('uc2:'))?{text:message.body,reply:null}:null;
  let preview=message.body||message.filename||(message.encryptedAttachment==='voice'?t('Голосовое сообщение'):message.sticker||message.encryptedAttachment==='sticker'?t('Стикер'):t('Вложение'));
  if(message.encryptedAttachment){
   if(message.encryptedAttachment==='voice'){
    bubble.append(voiceNotePlayer(message,account,target));
   }else if(message.encryptedAttachment==='music'){
    bubble.append(voicePlayer(message,account,target));
   }else if(['image','video'].includes(message.encryptedAttachment)){
    bubble.append(media.inline(message,account,target));
   }else if(message.encryptedAttachment==='circle'){
    bubble.append(media.inlineCircle(message,account,target));
   }else if(message.encryptedAttachment==='pdf'){
    const button=actionButton(t('Открыть PDF'),()=>media.show(message));
    button.className='alt media-inline';
    bubble.append(button);
   }else if(message.encryptedAttachment==='sticker'){
    const holder=document.createElement('div');holder.className='sticker-message-holder';
    holder.textContent=t('Загрузка…');bubble.append(holder);
    openAttachment(message,account,target).then(file=>{
     if(!holder.isConnected)return;
     if(!file.type.startsWith('image/')&&file.type!=='video/webm')throw new Error(t('Недопустимый стикер'));
     const url=URL.createObjectURL(file), image=stickerMedia(file.type);
     image.className='sticker-message';
     if(image.tagName==='IMG')image.loading='eager';
     stickerUrls.add(url);
     image.addEventListener('error',()=>{URL.revokeObjectURL(url);stickerUrls.delete(url);},{once:true});
     image.src=url;
     if(file.pack){
      const button=actionButton('',()=>openPackPreview(file.pack));button.className='sticker-pack-trigger';
      button.setAttribute('aria-label',t('Открыть пак'));button.append(image);holder.replaceChildren(button);
     }else holder.replaceChildren(image);
     attachmentAuthor(holder,file);
    }).catch(()=>{holder.textContent=t('Стикер недоступен на этом устройстве');});
   }else{
    const button=document.createElement('button');button.className='alt';button.textContent=t('🔒 Скачать вложение');
    button.onclick=()=>act(async()=>{const file=await openAttachment(message,account,target);attachmentAuthor(bubble,file);await downloadFile(file);});
    bubble.append(button);
   }
  }else if(message.sticker){
   const image=document.createElement('img');image.className='sticker-message';image.alt=t('Стикер');
   image.src='/api/sticker-image?message=1&id='+message.id;bubble.append(image);
  }else if(!message.botMessage&&message.body.startsWith('uc2:')){
   const label=document.createElement('span');label.className='cipher-label';label.textContent=t('🔒 Зашифровано');
   const content=document.createElement('div');content.className='cipher-content';content.textContent=t('Расшифровка…');
   bubble.append(label,content);
   preview=t('Зашифрованное сообщение');
   getDevice().then(key=>secureChat.decrypt(message.body,account,target,message.sender,key,message.share))
    .then(value=>{
     const {text,reply,forwarded}=readText(value);editable={text,reply,forwarded};preview=text;
     content.replaceChildren();
     if(forwarded){
      const label=document.createElement('div');label.className='forward-label';
      label.textContent=t('Переслано от ')+forwarded;content.append(label);
     }
     quote(content,reply);
     if(renderPackMessage(content,text))preview=t('Стикерпак');
     else{
      content.append(document.createTextNode(text));
      if(!reply&&!forwarded&&emojiOnly(text))bubble.classList.add('bare-message','emoji-message');
      else if(message.sender!==account)translatedLine(content,text,message.id+':'+(message.edited||0));
     }
     if(selection.has(message.id))syncSelection();
    })
    .catch(()=>content.textContent=target.startsWith('#')?t('Ожидаем ключ от участника группы'):t('Недоступно на этом устройстве'));
  }else if(message.filename){
   if(['image','video'].includes(unicornMediaKind({name:message.filename})))bubble.append(media.inline(message,account,target));
   else{
    const link=document.createElement('a');link.href='/api/file/'+message.id;link.textContent='📎 '+message.filename;bubble.append(link);
   }
  }else{
   bubble.append(document.createTextNode(message.body));
   if(emojiOnly(message.body))bubble.classList.add('bare-message','emoji-message');
   else if(message.sender!==me)translatedLine(bubble,message.body,message.id);
  }
  const meta=document.createElement('small');
  meta.textContent=new Date(message.created).toLocaleTimeString(appLocale,{hour:'2-digit',minute:'2-digit'})+(message.edited?t(' · изменено'):'');
  const tools=document.createElement('div');tools.className='message-tools';
  const entry={message,account,target,display,value:()=>editable,preview:()=>preview,
   pinned:data.pinned===message.id,read:data.readByPeer>=message.id};
  const more=actionButton('⋯',event=>showMessageMenu(entry,bubble,event.currentTarget.getBoundingClientRect()));
  more.className='message-more';
  more.setAttribute('aria-label',t('Действия с сообщением'));
  more.setAttribute('aria-haspopup','true');
  if(lastInRun){
   const author=profileLink({name:message.sender,nickname:display,isOwner:message.senderOwner,avatar:message.senderAvatar},true);
   author.classList.add('group-message-author');tools.append(author);
  }
  tools.append(meta,more);
  if(selection.has(message.id))selection.set(message.id,entry);
  if(message.reactions?.length){
   const list=document.createElement('div');list.className='message-reactions';
   for(const reaction of message.reactions){
    const button=actionButton(reaction.emoji+' '+reaction.count,()=>reactTo(entry,reaction.emoji));
    button.setAttribute('aria-pressed',String(!!reaction.mine));list.append(button);
   }
   bubble.append(list);
  }
  bubble.append(tools);
  let hold=null, startX=0,startY=0,held=false;
  const cancelHold=()=>{clearTimeout(hold);hold=null;};
  bubble.addEventListener('pointerdown',event=>{
   held=false;
   if(event.pointerType!=='touch'||event.target.closest('button,a,input'))return;
   startX=event.clientX;startY=event.clientY;
   hold=setTimeout(()=>{
    held=true;
    if(bubble.isConnected)showMessageMenu(entry,bubble,{left:startX,bottom:startY});
   },480);
  });
  bubble.addEventListener('pointermove',event=>{
   if(Math.hypot(event.clientX-startX,event.clientY-startY)>10)cancelHold();
  });
  for(const name of ['pointerup','pointercancel','pointerleave'])bubble.addEventListener(name,cancelHold);
  bubble.addEventListener('contextmenu',event=>{
   cancelHold();
   if(event.target.closest('a'))return;
   event.preventDefault();
   showMessageMenu(entry,bubble,{left:event.clientX,bottom:event.clientY});
  });
  bubble.addEventListener('click',event=>{
   if(held){held=false;return;}
   if(event.target.closest('button,a')||getSelection()?.toString())return;
   if(selection.size)toggleSelection(entry,bubble);
   else showMessageMenu(entry,bubble,{left:event.clientX,bottom:event.clientY});
  });
  bubble.addEventListener('keydown',event=>{
   if(event.target!==bubble||!['Enter',' ','ContextMenu'].includes(event.key))return;
   event.preventDefault();
   if(selection.size&&event.key!=='ContextMenu')toggleSelection(entry,bubble);
   else showMessageMenu(entry,bubble,bubble.getBoundingClientRect());
  });
  return separator?[separator,bubble]:[bubble];
 }));
 syncSelection();
 log.scrollTop=nearEnd?log.scrollHeight:oldTop;
 updateScroll();
 games?.render(data.game);
}
let connectionError='';
async function refresh(){
 if(idle||addingAccount)return;
 idle=true;
 const stamp=generation;
 let sessionChecked=false;
 try{
  const data=await api('people?active='+Number(!document.hidden));
  sessionChecked=true;
  if(stamp!==generation)return;
  if(connectionError&&$('error').textContent===connectionError)status();
  connectionError='';
  if(me&&me!==data.me){resetAccount();return;}
  serverClockOffset=(data.now||Date.now())-Date.now();
  const freshAccount=!me;
  me=data.me;selfProfile=data.self;contacts=data.people;ownAvatar=data.avatar;factor=data.factor;mailAvailable=data.mailAvailable;
  $('auth').hidden=true;$('workspace').hidden=false;$('logout').hidden=false;$('me').textContent=myNick();
  if(freshAccount){
   desktopActivityTick();
   if(/^[a-f0-9]{32}$/.test(sharedPack||'')){const id=sharedPack;sharedPack=null;openPackPreview(id);}
  }
  if(!$('doNotDisturb').disabled)$('doNotDisturb').checked=!!selfProfile.dnd;
  $('ownerBadge').hidden=!selfProfile.isOwner;
  $('openModeration').hidden=!selfProfile.canModerate;
  if(pendingChat){
   const target=pendingChat;pendingChat=null;
   if(contacts.some(item=>item.name===target))choose(target);
   else status(t('Диалог недоступен'));
  }else if(peer&&!contacts.some(item=>item.name===peer))choose('');
  renderContacts();
  if($('profileDialog').open&&profilePresence){
   const profileAccount=profilePresence.name;
   const live=profileAccount===me?selfProfile:contacts.find(item=>item.name===profileAccount);
   renderProfilePresence(live?{...profilePresence,...live}:{...profilePresence,activity:Date.now()<profileActivityUntil?profilePresence.activity:null});
  }
  if(!deviceKey||deviceAccount!==me)getDevice().catch(()=>{});
  await inbox(data.me,stamp);
  if(stamp===generation)await openMessageLink(data.me,stamp);
  if(stamp===generation&&peer){
   const target=peer, group=target.startsWith('#');
   const own=group?await getDevice().catch(()=>null):null;
   const data=await api(route('chat',target)+(own?'&device='+own.id:'')+(focusedMessage?'&message='+focusedMessage:''));
   if(stamp===generation){
    render(data);revealMessage(data);markRead();
    if(own)shareGroupHistory(data.messages,own,me,target,stamp);
   }
  }
 }catch(err){
  if(stamp!==generation)return;
  if(!sessionChecked&&err.status===401&&err.sessionRequired){
   if(connectionError&&$('error').textContent===connectionError)status();
   connectionError='';
   if(me)resetAccount();
   $('auth').hidden=false;$('workspace').hidden=true;$('logout').hidden=true;
  }else if(!sessionChecked){
   connectionError=err.message;
   status(connectionError);
  }else if(err.status!==401)status(err.message);
 }finally{idle=false;}
}
async function act(fn){try{status();await fn();await refresh();}catch(err){status(err.message);}}
function choose(name){
 closeDialogMenu();
 const selected=contacts.find(item=>item.name===name);
 if(selected?.manualUnread){
  selected.manualUnread=0;
  api('dialog-action',{action:'unread',peer:name,value:false}).then(()=>refresh()).catch(error=>status(error.message));
 }
 if($('notice').dataset.peer===name)$('notice').hidden=true;
 if(peer===name)return;
 if(peer&&(draft.value||replyDraft))drafts.set(peer,{text:draft.value,reply:replyDraft});
 else if(peer)drafts.delete(peer);
 generation++;peer=name;rendered='';latestShown=0;
 resetMessageActions();
 $('workspace').classList.toggle('selected',!!name);
 clearVoicePlayers();clearStickerUrls();media?.close();voiceNotes?.close();emojiPicker?.close();$('messages').replaceChildren();games?.render(null);
 $('compose').hidden=!name;$('start').disabled=!name;
 const saved=drafts.get(name);
 draft.value=saved?.text||'';setReply(saved?.reply||null);
 $('chatEmpty').hidden=!!name;$('jumpLatest').hidden=true;renderContacts();refresh();
}
$('back').onclick=()=>choose('');
let userSearchTimer=null;
async function searchUsers(term,stamp){
 const output=$('searchResult');
 const query=term.trim().replace(/^@/,'');
 if(query.length<2){output.hidden=true;output.replaceChildren();return;}
 output.hidden=false;output.textContent=t('Ищем…');
 try{
  const {people=[],person}=await api('search?username='+encodeURIComponent(query));
  if(stamp!==searchGeneration)return;
  const results=people.length?people:person?[person]:[];
  if(!results.length){output.textContent=t('Пользователь не найден. Проверьте точное имя.');return;}
  output.replaceChildren(...results.map(match=>{
   const row=document.createElement('div');row.className='search-result-person';
   const label=document.createElement('span');label.textContent=match.nickname+' · @'+match.username;
   const open=document.createElement('button');open.type='button';open.className='alt';open.textContent=t('Открыть диалог');
   open.onclick=()=>act(async()=>{
    const {person:added}=await api('contact',{username:match.username});
    if(!contacts.some(item=>item.name===added.name))contacts=[...contacts,added];
    $('peopleSearchDialog').close();
    $('contactSearch').value='';output.hidden=true;choose(added.name);
   });
   row.append(label,open);return row;
  }));
 }catch(err){if(stamp===searchGeneration)output.textContent=err.message;}
}
$('contactSearch').oninput=event=>{
 clearTimeout(userSearchTimer);
 const stamp=++searchGeneration,term=event.currentTarget.value;
 $('searchResult').hidden=term.trim().replace(/^@/,'').length<2;
 if(!$('searchResult').hidden)$('searchResult').textContent=t('Ищем…');
 userSearchTimer=setTimeout(()=>searchUsers(term,stamp),220);
};
$('userSearch').onsubmit=event=>{
 event.preventDefault();clearTimeout(userSearchTimer);
 const stamp=++searchGeneration;
 searchUsers($('contactSearch').value,stamp);
};
$('auth').onsubmit=event=>{
 event.preventDefault();
 const form=event.currentTarget;
 act(async()=>{
  try{
   await api(event.submitter?.value||'login',Object.fromEntries(new FormData(form)));
   form.reset();$('loginCode').hidden=true;$('resendLogin').hidden=true;
   resetAccount();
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
$('logout').onclick=()=>act(async()=>{await voice?.end(true);await api('logout',{});resetAccount();});
draft.addEventListener('keydown',event=>{
 if(event.key!=='Enter'||event.shiftKey||event.isComposing||!matchMedia('(pointer:fine)').matches)return;
 event.preventDefault();
 $('compose').requestSubmit();
});
$('compose').onsubmit=event=>{
 event.preventDefault();
 const text=draft.value, target=peer, account=me, reply=replyDraft, bot=!!selectedContact()?.isBot;
 if(!text.trim()||!target)return;
 act(async()=>{
  if(bot)await api(route('bot-send',target),{text});
  else{
   const body=await encryptFor(reply?JSON.stringify({format:'unicorn-reply-v1',text,reply}):text,account,target);
   if(me!==account)throw new Error(t('Аккаунт изменился'));
   await api(route('send',target),{text:body});
  }
  if(peer===target&&draft.value===text){draft.value='';if(reply===replyDraft)setReply(null);}
  else if(drafts.get(target)?.text===text)drafts.delete(target);
 });
};
const attachmentMenu=$('attachmentMenu'),galleryPreview=$('galleryPreview');
let galleryFiles=[],gallerySelected=new Set(),galleryURLs=new Map(),galleryTarget='',galleryAccount='';
let attachmentDestination=null, gallerySending=false;
function closeAttachmentMenu(){attachmentMenu.hidden=true;$('attachButton').setAttribute('aria-expanded','false');}
function positionAttachmentMenu(){
 const rect=$('attachButton').getBoundingClientRect();
 const width=attachmentMenu.offsetWidth,height=attachmentMenu.offsetHeight;
 attachmentMenu.style.left=Math.max(8,Math.min(rect.left,innerWidth-width-8))+'px';
 attachmentMenu.style.top=Math.max(8,rect.top-height-8)+'px';
}
$('attachButton').onclick=()=>{
 if(attachmentMenu.hidden){
  attachmentMenu.hidden=false;$('attachButton').setAttribute('aria-expanded','true');positionAttachmentMenu();
 }else closeAttachmentMenu();
};
attachmentMenu.onclick=event=>{
 const option=event.target.closest('button[data-attachment]');
 if(!option)return;
 closeAttachmentMenu();
 if(['photo','video'].includes(option.dataset.attachment)){
  attachmentDestination={account:me,target:peer};
  const input=$(option.dataset.attachment==='photo'?'galleryPhotoFile':'galleryVideoFile');
  input.value='';
  input.click();
 }
 if(option.dataset.attachment==='document')$('documentFile').click();
 if(option.dataset.attachment==='music')$('musicFile').click();
 if(option.dataset.attachment==='media')$('openMedia').click();
};
document.addEventListener('pointerdown',event=>{
 if(!attachmentMenu.hidden&&!attachmentMenu.contains(event.target)&&event.target!==$('attachButton'))closeAttachmentMenu();
});
document.addEventListener('keydown',event=>{if(event.key==='Escape')closeAttachmentMenu();});
window.addEventListener('resize',closeAttachmentMenu);
function clearGallery(){
 for(const url of galleryURLs.values())URL.revokeObjectURL(url);
 galleryURLs.clear();galleryFiles=[];gallerySelected.clear();$('galleryGrid').replaceChildren();
 $('sendGallery').disabled=false;$('galleryStatus').hidden=true;
}
function renderGallery(){
 $('galleryGrid').replaceChildren(...galleryFiles.map((file,index)=>{
  const tile=document.createElement('div');tile.className='gallery-tile';
  tile.classList.toggle('selected',gallerySelected.has(index));
  const kind=unicornMediaKind(file);
  const preview=document.createElement(kind==='video'?'video':kind==='image'?'img':'span');
  if(preview.tagName==='IMG')preview.alt=file.name;
  if(preview.tagName==='VIDEO'){preview.muted=true;preview.playsInline=true;preview.preload='metadata';}
  if(preview.tagName==='SPAN')preview.textContent='▤';
  let url=galleryURLs.get(file);
  if(!url){url=URL.createObjectURL(file);galleryURLs.set(file,url);}
  if(preview.tagName!=='SPAN')preview.src=url;
  const marker=document.createElement('button');marker.type='button';marker.className='gallery-select';
  marker.setAttribute('aria-label',gallerySelected.has(index)?'Снять выбор':'Выбрать');
  marker.textContent=gallerySelected.has(index)?'✓':'';
  marker.onclick=()=>{if(gallerySending)return;gallerySelected.has(index)?gallerySelected.delete(index):gallerySelected.add(index);renderGallery();};
  const label=document.createElement('span');label.className='gallery-filename';label.textContent=file.name;
  const remove=document.createElement('button');remove.type='button';remove.className='gallery-remove alt';remove.textContent='×';remove.setAttribute('aria-label','Убрать файл');
  remove.onclick=()=>{if(gallerySending)return;const old=galleryURLs.get(file);if(old)URL.revokeObjectURL(old);galleryURLs.delete(file);galleryFiles.splice(index,1);gallerySelected=new Set([...gallerySelected].filter(selected=>selected!==index).map(selected=>selected>index?selected-1:selected));renderGallery();};
  tile.onclick=event=>{if(gallerySending||event.target.closest('button'))return;gallerySelected.has(index)?gallerySelected.delete(index):gallerySelected.add(index);renderGallery();};
  tile.append(preview,marker,remove,label);return tile;
 }));
 $('sendGallery').disabled=!gallerySelected.size;
}
function galleryMessage(message=''){
 $('galleryStatus').textContent=message;
 $('galleryStatus').hidden=!message;
}
for(const input of [$('galleryPhotoFile'),$('galleryVideoFile')])input.onchange=()=>{
 const file=input.files?.[0];
 const destination=attachmentDestination;
 attachmentDestination=null;
 if(!file||!destination||destination.account!==me||destination.target!==peer)return;
 if(!galleryPreview.open){
  clearGallery();
  galleryTarget=destination.target;galleryAccount=destination.account;
  galleryPreview.showModal();
 }
 if(file.size>24*1024*1024){
  galleryMessage(t('Фото и видео можно отправлять размером до 24 МБ.'));
 }else if(!file.size){
  galleryMessage(t('Не удалось прочитать файл. Сохраните его на телефоне и выберите снова.'));
 }else{
  galleryFiles.push(file);gallerySelected.add(galleryFiles.length-1);galleryMessage();
 }
 renderGallery();
};
function openSingleFile(input){
 input.onchange=event=>{
  const file=event.currentTarget.files[0],target=peer,account=me;event.currentTarget.value='';
  if(!file)return;
  if(file.size>8*1024*1024)return status(t('Максимальный размер файла — 8 МБ'));
  media.previewSend(file,async()=>{await sendAttachment(file,unicornMediaKind(file),target,account);refresh();});
 };
}
openSingleFile($('documentFile'));openSingleFile($('musicFile'));
$('sendGallery').onclick=async()=>{
 if(!gallerySelected.size||$('sendGallery').disabled)return;
 const queue=[...gallerySelected].filter(index=>galleryFiles[index]);
 const target=galleryTarget,account=galleryAccount;
 gallerySending=true;
 $('sendGallery').disabled=$('closeGallery').disabled=true;
 $('galleryStatus').hidden=true;
 try{
  for(const index of queue){
   if(account!==me||target!==peer)throw new Error(t('Аккаунт изменился'));
   const file=galleryFiles[index];
   galleryMessage(t('Отправляем файл…'));
   await sendAttachment(file,unicornMediaKind(file),target,account);
   gallerySelected.delete(index);
  }
  galleryPreview.close();refresh();
 }catch(error){galleryMessage(error.message);renderGallery();}
 finally{gallerySending=false;$('closeGallery').disabled=false;}
};
$('closeGallery').onclick=()=>galleryPreview.close();
galleryPreview.oncancel=event=>{if($('closeGallery').disabled)event.preventDefault();};
galleryPreview.onclose=clearGallery;

const dialog=$('settingsDialog'), security=$('security');
function settingsStatus(text=''){
 $('settingsStatus').textContent=text;$('settingsStatus').hidden=!text;
}
let securityMode='', securityBusy=false, securityVersion=0;
function showSecurity(){
 const enabled=factor==='totp', email=factor==='email', setup=securityMode==='setup', emailDisable=securityMode==='email-disable';
 const emailSetup=securityMode==='email-setup', emailEnable=securityMode==='email-enable';
 const needsAuthenticator=setup||(enabled&&!emailSetup);
 $('factorState').textContent=t(enabled?'Вход подтверждается в приложении-аутентификаторе':email?'Вход подтверждается по почте':'Защита выключена');
 $('authenticatorSetup').hidden=!setup;
 $('authenticatorCodeLabel').hidden=!needsAuthenticator;
 security.elements.code.required=needsAuthenticator;
 security.elements.code.pattern=setup?'[0-9]{6}':'';
 if(!setup)security.elements.code.removeAttribute('pattern');
 $('authenticatorCodeLabel').firstChild.nodeValue=t(setup?'Шестизначный код из приложения':'Код из приложения или резервный код');
 $('factorAddressLabel').hidden=!(emailSetup||emailEnable);
 security.elements.address.required=emailSetup||emailEnable;
 security.elements.address.readOnly=emailEnable;
 const needsEmail=emailEnable||(email&&(setup||emailDisable));
 $('factorEmailControls').hidden=!needsEmail;
 security.elements.emailCode.required=needsEmail;
 $('sendSecurityCode').disabled=securityBusy||!mailAvailable;
 $('securityAction').value=setup?'totp-enable':emailSetup?'send-enable':emailEnable?'enable':emailDisable?'email-disable':enabled?'totp-recovery':'totp-start';
 $('securityAction').textContent=t(setup||emailEnable?'Включить защиту':emailSetup?'Отправить код на почту':emailDisable?'Отключить защиту':enabled?'Обновить резервные коды':'Подключить приложение');
 $('securityAction').disabled=securityBusy||(!mailAvailable&&(email||emailSetup||emailEnable));
 $('enableEmailFactor').hidden=email||!!securityMode;
 $('enableEmailFactor').disabled=securityBusy;
 $('disableAuthenticator').hidden=!enabled||!!securityMode;
 $('disableAuthenticator').disabled=securityBusy;
 $('disableEmailFactor').hidden=!email||setup||emailDisable;
 $('disableEmailFactor').disabled=securityBusy||!mailAvailable;
 $('cancelAuthenticatorSetup').hidden=!securityMode;
 $('factorSessionNotice').hidden=!(setup||enabled||emailEnable||emailDisable);
}
function clearSecurityFlow(){
 securityVersion++;securityMode='';securityBusy=false;security.reset();
 $('authenticatorKey').value='';
 $('openAuthenticator').removeAttribute('href');
 $('factorRecoveryCodes').value='';$('factorRecovery').hidden=true;
}
function securityMailStatus(){
 return !mailAvailable&&(factor==='email'||securityMode.startsWith('email-'))?t('Отправка кодов по почте ещё не настроена на сервере'):'';
}
async function settingsAction(fn){
 settingsStatus();
 try{await fn();}catch(err){settingsStatus(err.message);}
}
const settingsNarrow=matchMedia('(max-width:680px)');
const settingsNav=$('settingsNav'), settingsContent=$('settingsContent');
let settingsPage='', settingsCameraStream=null, settingsCameraRequest=0;
function selectSettingsPage(page,{focus=true}={}){
 stopSettingsCamera();
 settingsPage=page;
 const entry=settingsNav.querySelector('[data-settings-target="'+page+'"]');
 settingsNav.hidden=settingsNarrow.matches&&!!entry;
 settingsContent.hidden=!entry;
 $('settingsBack').hidden=!settingsNarrow.matches||!entry;
 $('settingsPageTitle').textContent=entry?.querySelector('span').textContent||'';
 for(const item of settingsNav.querySelectorAll('[data-settings-target]')){
  const current=item===entry;
  if(current)item.setAttribute('aria-current','page');
  else item.removeAttribute('aria-current');
  $(item.getAttribute('aria-controls')).hidden=!current;
 }
 if(entry)settingsContent.scrollTop=0;
 settingsStatus(page==='privacy'?securityMailStatus():'');
 if(page==='folders')renderSettingsFolders();
 if(page==='media')$('settingsCallNoise').checked=localStorage.getItem('unicorn-call-noise')!=='0';
 if(focus)(entry?$('settingsPageTitle'):settingsNav.querySelector('button')).focus();
}
settingsNav.onclick=event=>{
 const entry=event.target.closest('[data-settings-target]');
 if(entry)selectSettingsPage(entry.dataset.settingsTarget);
};
function settingsGoBack(){
 const previous=settingsNav.querySelector('[aria-current]');
 selectSettingsPage('',{focus:false});
 previous?.focus();
}
$('settingsBack').onclick=settingsGoBack;
dialog.addEventListener('cancel',event=>{
 if(settingsNarrow.matches&&settingsPage){event.preventDefault();settingsGoBack();}
});
settingsNarrow.addEventListener('change',()=>{
 if(dialog.open)selectSettingsPage(settingsPage||(settingsNarrow.matches?'':'account'));
});
function renderSettingsFolders(){
 const counts=new Map();
 for(const {folder} of contacts)if(folder)counts.set(folder,(counts.get(folder)||0)+1);
 $('settingsFolders').replaceChildren(...[...counts.keys()].sort((a,b)=>a.localeCompare(b,appLocale)).map(name=>{
  const button=actionButton(name,()=>{
   filter='folder:'+name;
   renderContacts();
   dialog.close();
   [...$('chatFolders').querySelectorAll('button')].find(item=>item.dataset.filter===filter)?.focus();
  });
  const count=document.createElement('small');count.textContent=new Intl.NumberFormat(appLocale).format(counts.get(name));
  button.className='alt';button.append(count);
  return button;
 }));
 $('settingsFoldersEmpty').hidden=counts.size>0;
}
const scaleRange=$('interfaceScale'), defaultScale=$('defaultScale');
const scaleFormat=new Intl.NumberFormat(appLocale,{style:'percent'});
const systemMotion=matchMedia('(prefers-reduced-motion: reduce)');
let customScale=Number(localStorage.getItem('unicorn-interface-scale'))||100;
function applyInterfaceScale(){
 const size=defaultScale.checked?100:customScale;
 document.documentElement.style.fontSize=size+'%';
 scaleRange.disabled=defaultScale.checked;
 scaleRange.value=size;
 $('interfaceScaleValue').value=scaleFormat.format(size/100);
}
defaultScale.checked=localStorage.getItem('unicorn-default-scale')!=='0';
defaultScale.onchange=()=>{
 localStorage.setItem('unicorn-default-scale',defaultScale.checked?'1':'0');
 applyInterfaceScale();
};
scaleRange.oninput=()=>{
 customScale=Number(scaleRange.value);
 localStorage.setItem('unicorn-interface-scale',customScale);
 applyInterfaceScale();
};
customScale=Math.max(Number(scaleRange.min),Math.min(Number(scaleRange.max),customScale));
applyInterfaceScale();
function reducedMotion(){
 const preference=localStorage.getItem('unicorn-reduce-motion');
 return preference===null?systemMotion.matches:preference==='1';
}
function applyMotion(){
 const reduced=reducedMotion();
 document.documentElement.toggleAttribute('data-reduced-motion',reduced);
 $('reduceMotion').checked=reduced;
 for(const video of document.querySelectorAll('video[data-sticker-video]')){
  video.autoplay=!reduced;
  if(reduced)video.pause();else video.play().catch(()=>{});
 }
}
$('reduceMotion').onchange=event=>{
 localStorage.setItem('unicorn-reduce-motion',event.target.checked?'1':'0');
 applyMotion();
};
systemMotion.addEventListener('change',applyMotion);
applyMotion();
function stopSettingsCamera(){
 settingsCameraRequest++;
 for(const track of settingsCameraStream?.getTracks()||[])track.stop();
 settingsCameraStream=null;
 const preview=$('settingsCameraPreview'),button=$('settingsCamera');
 preview.srcObject=null;preview.hidden=true;
 button.disabled=!navigator.mediaDevices?.getUserMedia;
 button.textContent=t('Проверить камеру');
}
$('settingsCallNoise').disabled=!navigator.mediaDevices?.getSupportedConstraints?.().noiseSuppression;
$('settingsCallNoise').onchange=event=>localStorage.setItem('unicorn-call-noise',event.target.checked?'1':'0');
$('settingsCamera').onclick=async()=>{
 if(settingsCameraStream){stopSettingsCamera();return;}
 if(voice?.inUse()){settingsStatus(t('Сначала завершите звонок.'));return;}
 const request=++settingsCameraRequest, button=$('settingsCamera');
 settingsStatus();button.disabled=true;
 try{
  const stream=await navigator.mediaDevices.getUserMedia({video:true,audio:false});
  if(request!==settingsCameraRequest||!dialog.open){
   for(const track of stream.getTracks())track.stop();
   return;
  }
  settingsCameraStream=stream;
  const preview=$('settingsCameraPreview');
  preview.srcObject=stream;preview.hidden=false;
  button.textContent=t('Выключить камеру');
  stream.getVideoTracks()[0]?.addEventListener('ended',stopSettingsCamera,{once:true});
 }catch{
  if(request===settingsCameraRequest)settingsStatus(t('Не удалось включить камеру. Проверьте разрешения.'));
 }finally{if(request===settingsCameraRequest)button.disabled=false;}
};
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopSettingsCamera();});
window.addEventListener('pagehide',stopSettingsCamera);
function renderSettingsProfile(){
 $('settingsAvatar').replaceChildren(avatar(myNick(),ownAvatar,me));
 $('settingsDisplayName').textContent=myNick();
 $('settingsUsername').textContent=selfProfile?.username?'@'+selfProfile.username:'';
}
$('settings').onclick=()=>{
 clearSecurityFlow();showSecurity();updatePreferences();renderSettingsProfile();
 $('settingsLanguageName').textContent=$('settingsLanguage').selectedOptions[0]?.textContent||'';
 selectSettingsPage(settingsNarrow.matches?'':'account',{focus:false});
 dialog.showModal();
 (settingsNarrow.matches?settingsNav.querySelector('button'):$('settingsPageTitle')).focus();
 loadAccounts();
};
const botsDialog=$('botsDialog'), botForm=$('newBotForm');
let botOperation=false;
function botStatus(message=''){
 $('botsStatus').textContent=message;
 $('botsStatus').hidden=!message;
}
function showBotToken(token=''){
 $('newBotToken').value=token;
 $('newBotCredentials').hidden=!token;
}
async function loadMyBots(){
 const account=me;
 const {bots}=await api('bots');
 if(account!==me||!botsDialog.open)return;
 $('myBots').replaceChildren(...bots.map(bot=>{
  const row=document.createElement('div');row.className='bot-list-row';
  const label=document.createElement('strong');label.textContent=bot.nickname+' · @'+bot.username;
  const actions=document.createElement('div');actions.className='bar';
  const chat=actionButton(t('Открыть чат'),()=>act(async()=>{
   if(me!==account)return;
   const {person}=await api('contact',{username:bot.username});
   if(me!==account)return;
   if(!contacts.some(item=>item.name===person.name))contacts.push(person);
   botsDialog.close();choose(person.name);
  }));
  const token=actionButton(t(bot.enabled?'Выпустить новый токен':'Включить и выпустить токен'),()=>manageBot(async()=>{
   if(bot.enabled&&!confirm(t('Выпустить токен? Старый токен перестанет работать.')))return;
   const result=await api('bots',{action:'rotate',name:bot.name});
   if(me!==account||!botsDialog.open)return;
   showBotToken(result.token);await loadMyBots();
  }));
  const disable=actionButton(t('Отключить бота'),()=>manageBot(async()=>{
   if(!confirm(t('Отключить этого бота?')))return;
   await api('bots',{action:'disable',name:bot.name});
   if(me!==account||!botsDialog.open)return;
   showBotToken();await loadMyBots();
  }));
  for(const button of [chat,token,disable])button.className='alt';
  actions.append(chat,token);if(bot.enabled)actions.append(disable);
  row.append(label,actions);return row;
 }));
}
async function manageBot(work){
 if(botOperation)return;
 const submit=botForm.querySelector('button[type=submit]');
 botOperation=true;submit.disabled=true;botStatus();
 try{await work();}catch(error){if(botsDialog.open)botStatus(error.message);}
 finally{botOperation=false;submit.disabled=false;}
}
$('openBots').onclick=()=>{
 $('addDialog').close();dialog.close();showBotToken();botStatus();botsDialog.showModal();manageBot(loadMyBots);
};
$('closeBots').onclick=()=>botsDialog.close();
botsDialog.onclose=()=>{showBotToken();botStatus();botForm.reset();$('myBots').replaceChildren();};
botForm.onsubmit=event=>{
 event.preventDefault();
 const account=me, data=Object.fromEntries(new FormData(botForm));
 manageBot(async()=>{
  const {token}=await api('bots',{action:'create',...data});
  if(me!==account||!botsDialog.open)return;
  botForm.reset();showBotToken(token);await loadMyBots();
 });
};
$('copyBotToken').onclick=()=>manageBot(async()=>{
 await copyMessageValue($('newBotToken').value);botStatus(t('Токен скопирован'));
});
$('startBot').onclick=()=>act(async()=>{
 const bot=selectedContact();if(!bot?.isBot)return;
 await api(route('bot-send',bot.name),{text:'/start'});
});
const editDialog=$('editProfileDialog'), editProfile=$('editProfile');
function profileStatus(message=''){
 $('editProfileStatus').textContent=message;
 $('editProfileStatus').hidden=!message;
}
function updateRenameHint(changeAt){
 const locked=changeAt>Date.now();
 editProfile.elements.username.readOnly=locked;
 const date=new Intl.DateTimeFormat(appLocale).format(changeAt);
 $('renameHint').textContent=locked?t('Имя пользователя можно изменить с {date}.').replace('{date}',date):t('Имя пользователя можно менять раз в 30 дней.');
}
function updateBioCount(){
 $('bioCount').textContent=editProfile.elements.bio.value.length+' / 160';
}
async function editOwnProfile(){
 try{
  const account=me;
  const {person,usernameChangeAt}=await api('profile');
  if(account!==me||editDialog.open)return;
  for(const field of ['nickname','username','bio'])editProfile.elements[field].value=person[field];
  updateRenameHint(usernameChangeAt);updateBioCount();profileStatus();
  editDialog.showModal();
 }catch(error){if(dialog.open)settingsStatus(error.message);else status(error.message);}
}
$('ownProfile').onclick=editOwnProfile;
$('editFromSettings').onclick=()=>{$('editFromSettings').focus();editOwnProfile();};
$('closeEditProfile').onclick=()=>editDialog.close();
editProfile.elements.bio.oninput=updateBioCount;
editProfile.onsubmit=async event=>{
 event.preventDefault();
 const button=event.submitter||editProfile.querySelector('button');
 button.disabled=true;
 try{
  const {person,usernameChangeAt}=await api('profile',Object.fromEntries(new FormData(editProfile)));
  selfProfile=person;$('me').textContent=myNick();renderContacts();
  if(dialog.open)renderSettingsProfile();
  editProfile.elements.nickname.value=person.nickname;
  editProfile.elements.bio.value=person.bio;
  updateRenameHint(usernameChangeAt);updateBioCount();
  profileStatus(t('Профиль сохранён.'));
 }catch(error){profileStatus(error.message);}
 finally{button.disabled=false;}
};
$('closeSettings').onclick=()=>dialog.close();
dialog.onclose=()=>{clearSecurityFlow();stopSettingsCamera();};
async function changeAvatar(file){
 const input=$('avatarFile'), remove=$('removeAvatar');
 input.disabled=true;remove.disabled=true;
 try{
  await api('avatar',file);ownAvatar=!!file.size;version++;renderContacts();
  if(dialog.open)renderSettingsProfile();
  profileStatus(t(ownAvatar?'Фото обновлено.':'Фото удалено.'));
 }catch(error){profileStatus(error.message);}
 finally{input.disabled=false;remove.disabled=false;}
}
$('avatarFile').onchange=event=>{
 const file=event.target.files[0];event.target.value='';
 if(!file)return;
 if(file.size>1024*1024)return profileStatus(t('Размер аватара ограничен 1 МБ'));
 changeAvatar(file);
};
$('removeAvatar').onclick=()=>changeAvatar(new File([],'empty'));
function runSecurity(action,payload,onSuccess){
 if(securityBusy)return;
 const stamp=securityVersion;
 securityBusy=true;showSecurity();settingsStatus();
 return api('security',{...payload,action}).then(result=>{
  if(stamp===securityVersion&&dialog.open)onSuccess(result);
 }).catch(error=>{
  if(stamp===securityVersion&&dialog.open)settingsStatus(error.message);
 }).finally(()=>{
  if(stamp===securityVersion){securityBusy=false;showSecurity();}
 });
}
const securityFormData=()=>Object.fromEntries(new FormData(security));
$('enableEmailFactor').onclick=()=>{securityMode='email-setup';showSecurity();settingsStatus(securityMailStatus());security.elements.address.focus();};
$('sendSecurityCode').onclick=()=>{
 if(!security.elements.password.reportValidity())return;
 const action=securityMode==='setup'?'totp-send-email':securityMode==='email-enable'?'send-enable':'send-disable';
 runSecurity(action,securityFormData(),()=>{
  settingsStatus(t('Код отправлен. Проверьте почту и папку «Спам».'));
  security.elements.emailCode.focus();
 });
};
$('cancelAuthenticatorSetup').onclick=()=>{clearSecurityFlow();showSecurity();settingsStatus(securityMailStatus());};
security.onsubmit=event=>{
 event.preventDefault();
 const action=event.submitter?.value||$('securityAction').value;
 const form=securityFormData();
 if(action==='totp-start'){
  return runSecurity(action,form,({key,uri})=>{
   securityMode='setup';$('authenticatorKey').value=key;$('openAuthenticator').href=uri;
   showSecurity();$('authenticatorKey').focus();
  });
 }
 if(action==='send-enable'||action==='email-disable-start'){
  const enrolling=action==='send-enable';
  return runSecurity(enrolling?action:'send-disable',form,()=>{
   securityMode=enrolling?'email-enable':'email-disable';showSecurity();
   settingsStatus(t('Код отправлен. Проверьте почту и папку «Спам».'));
   security.elements.emailCode.focus();
  });
 }
 if(action==='email-disable')form.code=form.emailCode;
 if(action==='totp-disable'&&!confirm(t('Отключить двухфакторную защиту?')))return;
 if(action==='totp-recovery'&&!confirm(t('Заменить все старые резервные коды?')))return;
 return runSecurity(action==='email-disable'?'disable':action,form,result=>{
  factor=result.factor||'off';
  clearSecurityFlow();showSecurity();
  if(result.codes){
   $('factorRecoveryCodes').value=result.codes.join('\n');$('factorRecovery').hidden=false;
   $('factorRecoveryCodes').focus();
  }
  settingsStatus(t(factor==='off'?'Защита выключена':(action==='totp-enable'||action==='enable')?'Двухфакторная защита включена.':'Резервные коды обновлены.'));
 });
};
async function copySecurityValue(input){
 try{await navigator.clipboard.writeText(input.value);settingsStatus(t('Скопировано'));}
 catch{input.focus();input.select();}
}
$('copyAuthenticatorKey').onclick=()=>copySecurityValue($('authenticatorKey'));
$('copyFactorRecovery').onclick=()=>copySecurityValue($('factorRecoveryCodes'));
function resetAccount(){
 dialog.close();sessionsDialog.close();editDialog.close();community?.close();$('addDialog').close();$('peopleSearchDialog').close();
 activityEpoch++;activityAnnounced='';lastDetectedActivity=null;
 closeDialogMenu();clearHistoryDialog.close();filter='all';
 resetMessageActions();
 voice?.reset();for(const id of ['editMessage','stickerDialog','stickDialog','packPreview','botsDialog','gameMenu','profileDialog'])$(id).close();addingAccount=false;me='';selfProfile=null;contacts=[];searchGeneration++;$('searchResult').hidden=true;$('contactSearch').value='';ownAvatar=false;deviceKey=null;deviceAccount='';inboxCursor=null;generation++;
 translations.clear();listKey='';$('notice').hidden=true;$('cancelAdd').hidden=true;
 choose('');drafts.clear();readThrough.clear();
}
async function loadAccounts(){
 try{
  const account=me;
  const {accounts}=await api('accounts');
  if(account!==me||!dialog.open)return;
  $('accounts').replaceChildren(...accounts.map(person=>{
   const name=person.name;
   const button=document.createElement('button');button.className='alt';button.textContent=accountName(person);button.title='@'+person.username;button.disabled=name===me;
   button.onclick=()=>settingsAction(async()=>{await voice?.end(true);await api('switch',{name});dialog.close();resetAccount();refresh();});
   return button;
  }));
 }catch(error){if(dialog.open)settingsStatus(error.message);}
}
const sessionsDialog=$('sessionsDialog');
function sessionsStatus(message=''){$('sessionsStatus').textContent=message;$('sessionsStatus').hidden=!message;}
async function loadSessions(){
 const account=me;sessionsStatus();$('sessionList').replaceChildren();
 try{
  const {sessions}=await api('sessions');if(account!==me||!sessionsDialog.open)return;
  const current=sessions.find(item=>item.current);
  $('currentSession').replaceChildren();
  if(current){const title=document.createElement('strong');title.textContent=current.label+' · '+t('Это устройство');const last=document.createElement('small');last.textContent=t('Последняя активность:')+' '+new Date(current.lastSeen||Date.now()).toLocaleString(appLocale);$('currentSession').append(title,last);}
  const others=sessions.filter(item=>!item.current);
  $('revokeOtherSessions').disabled=!others.length;
  if(!others.length){const empty=document.createElement('div');empty.className='session-empty';empty.textContent=t('Других активных устройств нет');$('sessionList').append(empty);return;}
  for(const item of others){
   const row=document.createElement('div');row.className='session-item';
   const icon=document.createElement('span');icon.className='session-device-icon';icon.setAttribute('aria-hidden','true');icon.textContent=/Android|iPhone/i.test(item.label)?'▣':'▤';
   const info=document.createElement('span');info.className='session-info';const title=document.createElement('strong');title.textContent=item.label;
   const last=document.createElement('small');last.textContent=t('Последняя активность:')+' '+new Date(item.lastSeen||item.created||Date.now()).toLocaleString(appLocale);info.append(title,last);
   const remove=document.createElement('button');remove.type='button';remove.className='alt';remove.textContent='×';remove.title=t('Завершить сеанс на этом устройстве');
   remove.onclick=async()=>{remove.disabled=true;try{await api('sessions/revoke',{id:item.id});await loadSessions();}catch(error){remove.disabled=false;sessionsStatus(error.message);}};
   row.append(icon,info,remove);$('sessionList').append(row);
  }
 }catch(error){sessionsStatus(error.message);}
}
$('openSessions').onclick=()=>{
 $('openSessions').focus();
 sessionsDialog.showModal();loadSessions();
};
$('closeSessions').onclick=()=>sessionsDialog.close();
$('revokeOtherSessions').onclick=async()=>{if(!confirm(t('Завершить сеансы Unicorn Chat на всех остальных устройствах?')))return;const button=$('revokeOtherSessions');button.disabled=true;try{await api('sessions/revoke',{allOther:true});await loadSessions();}catch(error){sessionsStatus(error.message);button.disabled=false;}};
$('addAccount').onclick=async()=>{
 await voice.end(true);dialog.close();addingAccount=true;generation++;$('workspace').hidden=true;$('logout').hidden=true;
 $('auth').reset();$('loginCode').hidden=true;$('resendLogin').hidden=true;
 $('auth').hidden=false;$('cancelAdd').hidden=false;$('auth').elements.name.focus();
};
$('cancelAdd').onclick=()=>{
 addingAccount=false;$('cancelAdd').hidden=true;$('auth').reset();status();refresh();
};
$('doNotDisturb').onchange=async event=>{
 const input=event.currentTarget, enabled=input.checked;
 input.disabled=true;
 try{
  const account=me;
  await api('presence',{dnd:enabled});
  if(account===me&&selfProfile)selfProfile.dnd=Number(enabled);
 }catch(error){input.checked=!enabled;settingsStatus(error.message);}
 finally{input.disabled=false;}
};
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
function updatePreferences(){
 showActivitySetting();loadMobileActivity();
 $('previews').checked=previews;
 $('translationLanguage').value=translation;
 $('translationLanguage').disabled=!hasTranslator();
 $('translationHelp').hidden=hasTranslator();
 const native=typeof window.unicornNativeNotify==='function';
 $('systemNotifications').disabled=!native&&!('Notification' in window);
 $('notificationSoundSetting').hidden=native||!('Notification' in window);
 $('notificationSound').checked=localStorage.getItem('unicorn-notification-sound')!=='0';
}
$('notificationSound').onchange=event=>localStorage.setItem('unicorn-notification-sound',event.target.checked?'1':'0');
$('previews').onchange=event=>{
 previews=event.target.checked;
 localStorage.setItem('unicorn-previews',previews?'1':'0');
};
$('translationLanguage').onchange=event=>{
 translation=event.target.value;
 localStorage.setItem('unicorn-translation',translation);
 rendered='';refresh();
};
$('systemNotifications').onclick=async()=>{
 if(typeof window.unicornNativeNotify==='function'){
  await window.unicornNativeNotify('', '');
  localStorage.setItem('unicorn-native-notify','1');
 }else{
  const permission=await Notification.requestPermission();
  if(permission!=='granted')settingsStatus(t('Разрешите уведомления в настройках браузера.'));
 }
};
async function inbox(account,stamp){
 const route=inboxCursor===null?'inbox':'inbox?after='+inboxCursor;
 const update=await api(route);
 if(stamp!==generation||account!==me)return;
 if(inboxCursor===null){inboxCursor=update.cursor;return;}
 if(!update.messages.length)return;
 inboxCursor=update.messages.at(-1).id;
 const latest=update.messages.findLast(message=>{
  const target=message.recipient.startsWith('#')?message.recipient:message.sender;
  const chat=contacts.find(item=>item.name===target);
  return !chat?.blocked&&!(chat?.muted>Date.now()+serverClockOffset);
 });
 if(!latest)return;
 const sender=latest.sender;
 if(selfProfile?.dnd)return;
 const target=latest.recipient.startsWith('#')?latest.recipient:sender;
 const title=contacts.find(item=>item.name===target)?.title||latest.senderNick||sender;
 let content=t('Новое сообщение');
 if(previews){
  if(!contacts.find(item=>item.name===target)?.isBot&&latest.body.startsWith('uc2:')){
   try{content=readText(await secureChat.decrypt(latest.body,account,target,sender,await getDevice())).text.slice(0,120);if(/^stick:[a-f0-9]{32}$/.test(content))content=t('Стикерпак');}
   catch{content=t('Зашифрованное сообщение');}
  }else content=latest.body||latest.filename||(latest.encryptedAttachment==='voice'?t('Голосовое сообщение'):latest.sticker||latest.encryptedAttachment==='sticker'?t('Стикер'):t('Вложение'));
 }
 if(stamp!==generation||account!==me)return;
 if(peer!==target||document.hidden){
  $('notice').dataset.peer=target;
  $('notice').textContent=title+' · '+content;
  $('notice').hidden=false;
  $('notice').onclick=()=>{choose(target);$('notice').hidden=true;};
  clearTimeout(noticeTimer);
  noticeTimer=setTimeout(()=>$('notice').hidden=true,6500);
  if(typeof window.unicornNativeNotify==='function'&&localStorage.getItem('unicorn-native-notify')==='1'){
   await window.unicornNativeNotify(title,content);
  }else if('Notification' in window&&Notification.permission==='granted'){
   const worker=await navigator.serviceWorker?.getRegistration();
   const options={body:content,icon:'/app-icons/icon-192.png'};
   if(localStorage.getItem('unicorn-notification-sound')==='0')options.silent=true;
   if(worker)await worker.showNotification(title,options);
   else new Notification(title,options);
  }
 }
}
const editor=$('editMessage'), editForm=$('editMessageForm');
let editing=null;
function openEditor(id,account,target,value){
 editing={id,account,target,reply:value.reply,forwarded:value.forwarded};
 editForm.elements.text.value=value.text;$('editError').hidden=true;editor.showModal();
}
$('cancelEdit').onclick=()=>editor.close();
editor.onclose=()=>{editing=null;editForm.reset();};
editForm.onsubmit=async event=>{
 event.preventDefault();
 const current=editing,text=editForm.elements.text.value.trim();
 if(!current||!text||current.account!==me)return;
 const button=editForm.querySelector('button');button.disabled=true;
 try{
  const {id,account,target,reply,forwarded}=current;
  const envelope=await encryptFor(reply?JSON.stringify({format:'unicorn-reply-v1',text,reply}):text,account,target);
  if(account!==me)throw new Error(t('Аккаунт изменился'));
  await api(route('edit-message',target),{id,text:envelope});
  translations.clear();
  editor.close();refresh();
 }catch(err){$('editError').textContent=err.message;$('editError').hidden=false;}
 finally{button.disabled=false;}
};
const stickerDialog=$('stickerDialog'), stickDialog=$('stickDialog');
let packs=[];
const packPreview=$('packPreview');
let packPreviewVersion=0;
function closePackPreview(){packPreview.close();}
$('closePackPreview').onclick=closePackPreview;
packPreview.addEventListener('close',()=>{packPreviewVersion++;$('packPreviewGrid').replaceChildren();});
async function openPackPreview(id){
 if(!id)return;
 const account=me, stamp=++packPreviewVersion;
 const action=$('packPreviewAction'), grid=$('packPreviewGrid');
 action.hidden=true;$('copyPackLink').hidden=true;grid.replaceChildren();
 $('packPreviewTitle').textContent=t('Стикерпак');
 if(!packPreview.open)packPreview.showModal();
 stickerStatus('packPreviewStatus',t('Загрузка…'));
 const current=()=>stamp===packPreviewVersion&&account===me&&packPreview.open;
 try{
  const pack=await api('pack-preview?id='+encodeURIComponent(id));
  if(!current())return;
  $('packPreviewTitle').textContent=pack.title;
  grid.replaceChildren(...pack.stickers.map(sticker=>{
   return stickerMedia(sticker.mime,'/api/pack-preview-image?pack='+encodeURIComponent(pack.id)+'&id='+sticker.id);
  }));
  stickerStatus('packPreviewStatus',pack.stickers.length?'':t('В этом паке пока нет стикеров.'));
  action.disabled=false;action.hidden=false;
  action.classList.toggle('alt',pack.saved);
  action.textContent=t(pack.own?'Удалить свой пак':pack.saved?'Удалить стикерпак':'Добавить стикерпак')+' · '+pack.stickers.length;
  $('copyPackLink').hidden=false;
  $('copyPackLink').onclick=()=>copyMessageValue(stickerPackLink(id)).then(()=>stickerStatus('packPreviewStatus',t('Ссылка скопирована'))).catch(error=>stickerStatus('packPreviewStatus',error.message));
  action.onclick=async()=>{
   if(pack.own&&!confirm(t('Удалить этот стикерпак?')))return;
   action.disabled=true;
   try{
    if(pack.saved)await api('pack-remove',{id});
    else await api('pack-save',{code:'stick:'+id});
    if(!current())return;
    if(stickDialog.open||stickerDialog.open){
     await loadPacks();
     if(!current())return;
     if(stickDialog.open){selectPacks($('managePack'),pack.saved?'':id);await loadStickers(true);}
     if(stickerDialog.open){selectPacks($('sendPack'),pack.saved?'':id,true);await loadStickers();}
    }
    if(!current())return;
    if(pack.own)packPreview.close();else await openPackPreview(id);
   }catch(error){if(current())stickerStatus('packPreviewStatus',error.message);}
   finally{if(current())action.disabled=false;}
  };
 }catch(error){if(current())stickerStatus('packPreviewStatus',error.message);}
}
function syncPackList(){
 const list=$('managePackCards');
 list.replaceChildren(...packs.map(pack=>{
  const card=actionButton(pack.title,()=>openPackPreview(pack.id));
  card.className='alt';
  return card;
 }));
 list.hidden=!packs.length;
}
async function encodeStickerFile(file){
 const bytes=new Uint8Array(await file.arrayBuffer());let binary='';
 for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return btoa(binary);
}
async function importStickerPack(form,request){
 const submit=form.querySelector('button[type=submit]');
 if(submit.disabled)return;
 submit.disabled=true;
 stickerStatus('stickStatus',t('Импортируем стикерпак…'));
 try{
  const data=await api('pack-import',await request());
  form.reset();await loadPacks();selectPacks($('managePack'),data.id);await loadStickers(true);
  let result=t('Стикеры импортированы')+' · '+data.count;
  if(data.converted)result+=' · '+t('Анимации сохранены как изображения')+' '+data.converted;
  if(data.skipped)result+=' · '+t('Пропущено')+' '+data.skipped;
  stickerStatus('stickStatus',result);await openPackPreview(data.id);
 }catch(error){stickerStatus('stickStatus',error.message);}
 finally{submit.disabled=false;}
}
$('importStickerFiles').onsubmit=event=>{
 event.preventDefault();
 const form=event.currentTarget, title=form.elements.title.value, files=[...form.elements.files.files];
 importStickerPack(form,async()=>{
  if(!files.length||files.length>120)throw new Error(t('Выберите от 1 до 120 стикеров'));
  if(files.some(file=>!file.size||file.size>512*1024)||files.reduce((sum,file)=>sum+file.size,0)>20*1024*1024)
   throw new Error(t('Пак превышает 20 МБ или содержит файл больше 512 КБ'));
  return {title,files:await Promise.all(files.map(encodeStickerFile))};
 });
};
$('importStickerLink').onsubmit=event=>{
 event.preventDefault();
 const form=event.currentTarget,link=form.elements.link.value;
 importStickerPack(form,()=>({link}));
};
$('previewSendPack').onclick=()=>openPackPreview($('sendPack').value);

function selectPacks(select,selected=select.value,legacy=false){
 const options=packs.map(pack=>new Option(pack.title+(pack.own?'':t(' · сохранён')),pack.id));
 if(legacy)options.unshift(new Option(t('Ранее созданные'),''));
 select.replaceChildren(...options);
 if(options.some(option=>option.value===selected))select.value=selected;
}
async function loadPacks(){
 const result=await api('packs');packs=result.packs;
 syncPackList();
 $('telegramImportHelp').hidden=result.telegramImportAvailable;
 $('importStickerLink').elements.link.disabled=!result.telegramImportAvailable;
 $('importStickerLink').querySelector('button').disabled=!result.telegramImportAvailable;
}
function stickerStatus(id,text=''){
 $(id).textContent=text;$(id).hidden=!text;
}
async function stickerAction(id,fn){
 stickerStatus(id);
 try{await fn();}catch(err){stickerStatus(id,err.message);}
}
function packFromLink(value){
  try{
   const url=new URL(value.trim());
   const id=url.searchParams.get('pack');
   return url.origin===location.origin&&/^[a-f0-9]{32}$/.test(id||'')?id:null;
  }catch{return null;}
}
function renderPackMessage(parent,text){
 const pack=/^stick:[a-f0-9]{32}$/.test(text)?text.slice(6):packFromLink(text);
 if(!pack)return false;
 const card=document.createElement('div');card.className='pack-card';
 const label=document.createElement('strong');label.textContent=t('Стикерпак');
 const save=actionButton(t('Открыть пак'),()=>openPackPreview(pack));save.className='alt';
 card.append(label,save);parent.append(card);
 return true;
}
async function loadStickers(manage=false){
 const select=$(manage?'managePack':'sendPack'), id=select.value;
 const container=$(manage?'manageItems':'stickers'), target=peer;
 const current=packs.find(item=>item.id===id);
 if(!manage)$('previewSendPack').hidden=!id;
 $('uploadSticker').hidden=!manage||!current?.own;
 if(manage){
  $('copyManagedPackLink').hidden=!current;
  $('copyManagedPackLink').onclick=current?()=>stickerAction('stickStatus',async()=>{await copyMessageValue(stickerPackLink(current.id));stickerStatus('stickStatus',t('Ссылка скопирована'));}):null;
 }
 if(manage&&!id){container.replaceChildren();return;}
 const {stickers}=await api('stickers'+(id?'?pack='+encodeURIComponent(id):''));
 if(select.value!==id)return;
 container.replaceChildren(...stickers.map(({id:stickerId,mime})=>{
  const tile=document.createElement('div');tile.className='sticker-tile';
  const image=stickerMedia(mime,'/api/sticker-image?id='+stickerId);
  if(manage){
   tile.append(image);
   if(current?.own){
    const remove=document.createElement('button');remove.type='button';remove.className='alt';remove.textContent=t('Удалить');
    remove.onclick=()=>stickerAction('stickStatus',async()=>{await api('sticker-remove',{id:stickerId});await loadStickers(true);});
    tile.append(remove);
   }
  }else{
   const send=document.createElement('button');send.type='button';send.className='alt';send.setAttribute('aria-label',t('Отправить стикер'));
   send.append(image);
   send.onclick=()=>stickerAction('stickerStatus',async()=>{
    const account=me,response=await fetch('/api/sticker-image?id='+stickerId);
    if(!response.ok)throw new Error(t('Стикер недоступен'));
    const blob=await response.blob();
    await sendAttachment(new File([blob],'sticker',{type:blob.type}),'sticker',target,account,{pack:id||null});
    stickerDialog.close();refresh();
   });
   tile.append(send);
  }
  return tile;
 }));
 if(!stickers.length)stickerStatus(manage?'stickStatus':'stickerStatus',t('В этом паке пока нет стикеров.'));
}
function showExpressiveTab(stickers){
 $('emojiGrid').hidden=stickers;$('stickerPane').hidden=!stickers;
 $('selectEmoji').setAttribute('aria-pressed',String(!stickers));
 $('selectStickers').setAttribute('aria-pressed',String(stickers));
 if(stickers)stickerAction('stickerStatus',async()=>{
  await loadPacks();selectPacks($('sendPack'),packs[0]?.id||'',true);await loadStickers();
 });
}
const stickerButton=$('stickerButton');
stickerButton.addEventListener('pointerdown',event=>{
 // Keep the keyboard in place until the tap is delivered as a click.
 if(event.pointerType==='touch'&&event.isPrimary&&document.activeElement===draft)event.preventDefault();
});
stickerButton.onclick=()=>{
 if(stickerDialog.open)return;
 emojiPicker.remember();
 draft.blur();
 showExpressiveTab(false);
 stickerDialog.showModal();
};
$('selectEmoji').onclick=()=>showExpressiveTab(false);
$('selectStickers').onclick=()=>showExpressiveTab(true);
$('closeStickers').onclick=()=>stickerDialog.close();
$('sendPack').onchange=()=>stickerAction('stickerStatus',loadStickers);
$('stickBot').onclick=()=>{
 $('addDialog').close();stickDialog.showModal();
 stickerAction('stickStatus',async()=>{await loadPacks();selectPacks($('managePack'));await loadStickers(true);});
};
$('closeStick').onclick=()=>stickDialog.close();
$('managePack').onchange=()=>stickerAction('stickStatus',()=>loadStickers(true));
$('newPackForm').onsubmit=event=>{
 event.preventDefault();const form=event.target;
 stickerAction('stickStatus',async()=>{
  const result=await api('packs',{title:form.elements.title.value});
  form.reset();await loadPacks();selectPacks($('managePack'),result.id);await loadStickers(true);
 });
};
$('savePackForm').onsubmit=event=>{
 event.preventDefault();const form=event.target;
 stickerAction('stickStatus',async()=>{
  const id=packFromLink(form.elements.link.value);
  if(!id)throw new Error(t('Вставьте ссылку на стикерпак Unicorn Chat'));
  form.reset();await openPackPreview(id);
 });
};
$('stickerFile').onchange=event=>{
 const file=event.target.files[0], pack=$('managePack').value;event.target.value='';
 if(file&&pack)stickerAction('stickStatus',async()=>{await api('stickers?pack='+encodeURIComponent(pack),file);await loadStickers(true);});
};

const topicDialog=$('topicDialog'), topicForm=$('newTopicForm');
function topicRoot(person=selectedContact()){return person?.parent||person?.name||'';}
function renderTopics(){
 const selected=selectedContact(), root=topicRoot(selected), isParent=selected?.name===root;
 $('topicParentTitle').textContent=accountName(contacts.find(item=>item.name===root)||selected);
 $('newTopicForm').hidden=!isParent;
 $('deleteCurrentTopic').hidden=isParent||!selected?.parent;
 $('topicList').replaceChildren(...contacts.filter(item=>item.parent===root).map(topic=>{
  const row=document.createElement('div');row.className='topic-row';
  const open=actionButton(topic.title,()=>{topicDialog.close();choose(topic.name);});
  row.append(open);
  if(isParent){
   const remove=actionButton('Удалить',()=>act(async()=>{
    if(!confirm('Удалить подчат и всю его историю?'))return;
    await api(route('group-topic-delete',topic.name),{});
    contacts=contacts.filter(item=>item.name!==topic.name);
    renderTopics();renderContacts();
   }));
   remove.className='alt';row.append(remove);
  }
  return row;
 }));
}
$('manageGroupTopics').onclick=()=>{renderTopics();topicDialog.showModal();};
$('closeTopics').onclick=()=>topicDialog.close();
$('deleteCurrentTopic').onclick=()=>act(async()=>{
 const selected=selectedContact();
 if(!selected?.parent||!confirm('Удалить подчат и всю его историю?'))return;
 await api(route('group-topic-delete',selected.name),{});
 topicDialog.close();contacts=contacts.filter(item=>item.name!==selected.name);choose(selected.parent);
});
topicForm.onsubmit=async event=>{
 event.preventDefault();
 const selected=selectedContact(),parent=topicRoot(selected);
 try{
  const {room}=await api(route('group-topics',parent),{parent,title:topicForm.elements.title.value});
  topicForm.reset();topicDialog.close();await refresh();choose(room);
 }catch(error){$('topicError').textContent=error.message;$('topicError').hidden=false;}
};
const groupBotsDialog=$('groupBotsDialog'), groupBotForm=$('groupBotForm');
let groupBotsTarget='', groupBotsBusy=false;
function groupBotStatus(message=''){
 const output=$('groupBotStatus');output.textContent=message;output.hidden=!message;
}
function renderGroupBots({bots,canManage}){
 groupBotForm.hidden=!canManage;
 const list=$('groupBotsList');
 list.replaceChildren(...bots.map(bot=>{
  const row=document.createElement('li');
  row.append(bot.nickname+' (@'+bot.username+') ');
  if(canManage){
   const remove=actionButton(t('Удалить'),()=>changeGroupBot('remove',bot.username));
   remove.className='alt';row.append(remove);
  }
  return row;
 }));
 $('noGroupBots').hidden=bots.length>0;
}
async function openGroupBots(target){
 if(groupBotsBusy||groupBotsDialog.open)return;
 groupBotsBusy=true;
 const account=me;
 try{
  const result=await api(route('group-bots',target));
  if(me!==account)return;
  groupBotsTarget=target;groupBotForm.reset();groupBotStatus();
  renderGroupBots(result);groupBotsDialog.showModal();
 }catch(error){status(error.message);}
 finally{groupBotsBusy=false;}
}
async function changeGroupBot(action,username){
 if(groupBotsBusy)return;
 groupBotsBusy=true;groupBotStatus();
 try{
  const result=await api(route('group-bots',groupBotsTarget),{action,username});
  if(groupBotsDialog.open){renderGroupBots(result);groupBotForm.reset();}
 }catch(error){groupBotStatus(error.message);}
 finally{groupBotsBusy=false;}
}
$('openGroupBots').onclick=()=>openGroupBots(peer);
groupBotForm.onsubmit=event=>{
 event.preventDefault();changeGroupBot('add',groupBotForm.elements.username.value);
};
$('closeGroupBots').onclick=()=>groupBotsDialog.close();

const groupDialog=$('groupDialog'), groupForm=$('groupForm');
$('newGroup').onclick=()=>{
 $('addDialog').close();groupForm.reset();$('groupError').hidden=true;
 $('groupMembers').replaceChildren(...contacts.filter(item=>!item.isGroup&&!item.isBot).map(person=>{
  const label=document.createElement('label'), box=document.createElement('input');
  box.type='checkbox';box.name='members';box.value=person.name;
  label.append(box,document.createTextNode(accountName(person)));return label;
 }));
 groupDialog.showModal();
};
$('cancelGroup').onclick=()=>groupDialog.close();
groupForm.onsubmit=async event=>{
 event.preventDefault();
 const form=new FormData(groupForm);
 try{
  const {room}=await api('groups',{title:form.get('title'),members:form.getAll('members')});
  groupDialog.close();choose(room);
 }catch(err){$('groupError').textContent=err.message;$('groupError').hidden=false;}
};
async function shareGroupHistory(messages,own,account,target,stamp){
 if(sharing||Date.now()-lastShare<5000)return;
 const candidates=messages.filter(message=>message.initialKeys?.includes(own.id));
 if(!candidates.length)return;
 sharing=true;lastShare=Date.now();
 try{
  const {keys}=await api(route('keys',target));
  let shared=0;
  for(const message of candidates){
   if(stamp!==generation||account!==me||shared>=12)return;
   const covered=new Set([...message.initialKeys,...message.sharedKeys]);
   const missing=keys.filter(key=>!covered.has(key.id));
   if(!missing.length)continue;
   try{
    let envelope=message.body;
    if(message.encryptedAttachment){
     const result=await fetch('/api/encrypted-file/'+message.id);
     if(!result.ok)continue;
     envelope=await result.text();
    }
    const boxes=await secureChat.shareKeys(envelope,account,target,message.sender,own,missing);
    if(stamp!==generation||account!==me)return;
    await api(route('group-share',target),{id:message.id,source:own.id,boxes,revision:message.edited||0});
    shared++;
   }catch{}
  }
 }catch{}finally{sharing=false;}
}
games=createUnicornGames({
 api,route,act,
 identity:()=>({account:me,peer,label:selectedContact()?accountName(selectedContact()):peer}),
});
const addDialog=$('addDialog'), peopleSearchDialog=$('peopleSearchDialog');
$('addMenu').onclick=()=>addDialog.showModal();
$('closeAdd').onclick=()=>addDialog.close();
$('openPeopleSearch').onclick=()=>{
 addDialog.close();
 $('userSearch').reset();$('searchResult').hidden=true;searchGeneration++;
 peopleSearchDialog.showModal();
};
$('closePeopleSearch').onclick=()=>peopleSearchDialog.close();
community=createUnicornCommunity({
 api,account:()=>me,
 openContact:async username=>{
  const account=me,{person}=await api('contact',{username});
  if(account!==me)throw new Error(t('Аккаунт изменился'));
  if(!contacts.some(item=>item.name===person.name))contacts.push(person);
  choose(person.name);
 },
});
voice=createUnicornCalls({
 api, getDevice, keysFor:target=>api(route('keys',target)),
 identity:()=>({account:me,peer: selectedContact()?.isBot?'':peer,label:selectedContact()?accountName(selectedContact()):peer,group:!!selectedContact()?.isGroup,recording:voiceNotes?.inUse()||false}),
 status,
});
emojiPicker=createUnicornEmojiPicker({draft});
voiceNotes=createVoiceNotes({
 identity:()=>({account:me,peer: selectedContact()?.isBot?'':peer}),canRecord:()=>!voice?.inUse()&&!selectedContact()?.isBot,status,
 send:async(file,target,account,metadata,kind)=>{await sendAttachment(file,kind,target,account,metadata);refresh();},
 onChange:()=>voice?.updateButton(),
});
media=createUnicornMedia({identity:()=>({account:me,peer}),api,route,getDevice,openAttachment,downloadFile,attachmentAuthor,status});
voiceNotes?.update();
refresh();
setInterval(refresh,1500);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});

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

window.addEventListener('message',event=>{
 if(event.data!=='unicorn-notifications'||event.ports.length!==1)return;
 const port=event.ports[0];
 let sequence=0;
 const audioRequests=new Map();
 port.onmessage=event=>{
  try{audioRequests.get(JSON.parse(event.data).audioReady)?.();}catch{}
 };
 window.unicornNativeAudio=enabled=>new Promise(resolve=>{
  const id=++sequence;
  const finish=()=>{clearTimeout(timer);audioRequests.delete(id);resolve();};
  const timer=setTimeout(finish,350);
  audioRequests.set(id,finish);
  try{port.postMessage(JSON.stringify({audioMode:enabled,requestId:id}));}catch{finish();}
 });
 window.unicornOpenBrowser=()=>port.postMessage(JSON.stringify({openBrowser:true}));
 window.dispatchEvent(new Event('unicorn-native-ready'));
 window.unicornNativeNotify=(title,body)=>port.postMessage(JSON.stringify(
  title?{title:title.slice(0,80),body:body.slice(0,220)}:{permission:true}
 ));
 window.unicornNativeDownload=async file=>{
  const data=new Uint8Array(await file.arrayBuffer());
  port.postMessage(JSON.stringify({download:'start',name:file.name}));
  for(let offset=0;offset<data.length;offset+=49152){
   const chunk=btoa(String.fromCharCode(...data.subarray(offset,offset+49152)));
   port.postMessage(JSON.stringify({download:'chunk',chunk}));
  }
  port.postMessage(JSON.stringify({download:'finish'}));
 };
 if(dialog.open)updatePreferences();
});

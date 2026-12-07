'use strict';
window.createUnicornCommunity=({api,account,openContact})=>{
 const el=id=>document.getElementById(id);
 const discovery=el('discoveryDialog'), moderation=el('moderationDialog'), add=el('addDialog');
 const discoveryForm=el('discoveryForm'), roleForm=el('moderationRoleForm');
 const genderLabels={female:'Женский',male:'Мужской',other:'Другой'};
 let panel={}, target=null, modVersion=0, working=false;

 function showStatus(id,text=''){el(id).textContent=text;el(id).hidden=!text;}
 function button(label,handler){
  const node=document.createElement('button');node.type='button';node.className='alt';node.textContent=label;node.onclick=handler;
  return node;
 }
 function checkRow(label,checked,change,disabled=false){
  const row=document.createElement('label'), box=document.createElement('input');
  box.type='checkbox';box.checked=checked;box.disabled=disabled;
  if(change)box.onchange=()=>change(box.checked,box);
  row.append(box,document.createTextNode(label));return row;
 }
 function displayDiscovery(data){
  discoveryForm.reset();
  for(const [name,value] of Object.entries(data.own||{})){
   if(discoveryForm.elements.namedItem(name))discoveryForm.elements.namedItem(name).value=value;
  }
  el('hideDiscovery').hidden=!data.own;
  el('discoveryResults').replaceChildren(...data.people.map(person=>{
   const card=document.createElement('article');
   const title=document.createElement('strong');title.textContent=person.nickname+' · '+person.age+' · '+t(genderLabels[person.gender]);
   const description=document.createElement('p');description.textContent=person.description;
   const interests=document.createElement('p');interests.textContent=t('Интересы')+' · '+person.interests;
   const looking=document.createElement('p');looking.textContent=t('Ищет общение')+' · '+person.looking;
   const open=button(t('Открыть диалог'),async()=>{
    try{await openContact(person.username);discovery.close();}
    catch(error){showStatus('discoveryStatus',error.message);}
   });
   card.className='discovery-card';card.append(title,description,interests,looking,open);
   return card;
  }));
  showStatus('discoveryStatus',data.own&&!data.people.length?t('Подходящих анкет пока нет'):data.own?'':t('Опубликуйте свою анкету, чтобы увидеть участников.'));
 }
 async function loadDiscovery(){
  const owner=account();
  const data=await api('discovery');
  if(owner===account()&&discovery.open)displayDiscovery(data);
 }
 async function saveDiscovery(data){
  const owner=account(), submit=discoveryForm.querySelector('button[type=submit]');
  submit.disabled=true;el('hideDiscovery').disabled=true;
  try{
   await api('discovery',data);
   if(owner===account()&&discovery.open)await loadDiscovery();
  }catch(error){if(owner===account()&&discovery.open)showStatus('discoveryStatus',error.message);}
  finally{submit.disabled=false;el('hideDiscovery').disabled=false;}
 }
 el('openDiscovery').onclick=()=>{
  add.close();discovery.showModal();loadDiscovery().catch(error=>showStatus('discoveryStatus',error.message));
 };
 el('closeDiscovery').onclick=()=>discovery.close();
 discoveryForm.onsubmit=event=>{
  event.preventDefault();
  saveDiscovery({action:'publish',...Object.fromEntries(new FormData(discoveryForm))});
 };
 el('hideDiscovery').onclick=()=>saveDiscovery({action:'hide'});

 const has=id=>panel.capabilities?.includes(id);
 const actionLabels={
  delete:'Удалить аккаунт',restore:'Восстановить аккаунт',avatar:'Удалить аватар',
  bio:'Очистить описание',nickname:'Сбросить ник',sessions:'Завершить сеансы',discovery:'Снять анкету с публикации',
 };
 function drawRoles(){
  const id=Number(el('moderationRoleChoice').value);
  const role=panel.roles?.find(item=>item.id===id);
  const canEdit=!role||role.rights.every(has);
  el('moderationRoleName').value=role?.name||'';
  el('moderationRoleName').disabled=!canEdit;
  el('removeModerationRole').hidden=!role||!canEdit;
  roleForm.querySelector('button[type=submit]').disabled=!canEdit;
  el('moderationRights').replaceChildren(...(panel.catalog||[]).filter(right=>has(right.id)).map(right=>{
   const label=checkRow(right.label,!!role?.rights.includes(right.id),null,!canEdit);
   label.firstChild.name='right';label.firstChild.value=right.id;return label;
  }));
 }
 function drawPanel(){
  const choice=el('moderationRoleChoice'), id=choice.value;
  choice.replaceChildren(new Option(t('Новая роль'),''),
   ...panel.roles.map(role=>new Option(role.name,String(role.id))));
  if(panel.roles.some(role=>String(role.id)===id))choice.value=id;
  el('moderationRoleEditor').hidden=!has('admin:roles');drawRoles();
  el('moderationAuditBox').hidden=!has('admin:view');
  el('moderationAudit').replaceChildren(...panel.log.map(entry=>{
   const li=document.createElement('li');
   li.textContent=new Date(entry.created).toLocaleString()+' · '+entry.actor+' · '+entry.action+' · '+entry.target;
   return li;
  }));
  el('moderationUsers').replaceChildren(...panel.users.map(person=>
   button(person.nickname+' · @'+person.username,()=>loadTarget(person.name))
  ));
 }
 async function loadPanel(){
  const owner=account(), query=el('moderationQuery').value.trim();
  const data=await api('moderation?q='+encodeURIComponent(query));
  if(owner!==account()||!moderation.open)return;
  panel=data;drawPanel();
 }
 async function loadTarget(name){
  const owner=account(), stamp=++modVersion;
  try{
   const data=await api('moderation?target='+encodeURIComponent(name));
   if(owner!==account()||!moderation.open||stamp!==modVersion)return;
   target=name;
   el('moderationPerson').hidden=false;
   el('moderationPersonName').textContent=data.person.nickname+' · @'+data.person.username+(data.deleted?' · '+t('Аккаунт удалён'):'');
   el('moderationActions').replaceChildren(...Object.entries(actionLabels)
    .filter(([id])=>has('admin:'+id)&&!data.owner&&(id!=='delete'||!data.deleted)&&(id!=='restore'||data.deleted))
    .map(([id,label])=>button(t(label),()=>{
     if(['delete','sessions'].includes(id)&&!confirm(t(label)+'?'))return;
     editModeration({action:id,target:name});
    })));
   el('moderationLimits').replaceChildren(...panel.catalog.filter(item=>item.id.startsWith('restrict:')&&has(item.id)).map(item=>{
    const permission=item.id.slice(9);
    return checkRow(item.label.split(': ').at(-1),data.limits.includes(permission),(value,box)=>{
     box.disabled=true;
     editModeration({action:'restrict',target:name,permission,value}).catch(()=>{});
    },data.owner);
   }));
   el('moderationUserRoles').replaceChildren(...panel.roles.map(role=>checkRow(role.name,data.roles.includes(role.id),(value,box)=>{
    box.disabled=true;editModeration({action:'role-assign',target:name,id:role.id,value}).catch(()=>{});
   },data.owner||!has('admin:roles')||!role.rights.every(has))));
  }catch(error){if(owner===account()&&moderation.open&&stamp===modVersion)showStatus('moderationStatus',error.message);}
 }
 async function editModeration(data){
  if(working){if(target)loadTarget(target);return;}
  working=true;
  const owner=account();
  try{
   await api('moderation',data);
   if(owner!==account()||!moderation.open)return;
   await loadPanel();
   if(owner!==account()||!moderation.open)return;
   if(target)await loadTarget(target);
   showStatus('moderationStatus',t('Изменения сохранены'));
  }catch(error){
   if(owner!==account()||!moderation.open)return;
   if(target)await loadTarget(target);
   showStatus('moderationStatus',error.message);
  }finally{working=false;}
 }
 el('openModeration').onclick=()=>{
  add.close();
  target=null;panel={};el('moderationPerson').hidden=true;el('moderationQuery').value='';
  el('moderationUsers').replaceChildren();el('moderationRoleEditor').hidden=true;el('moderationAuditBox').hidden=true;
  showStatus('moderationStatus');moderation.showModal();loadPanel().catch(error=>showStatus('moderationStatus',error.message));
 };
 el('moderationSearch').onsubmit=event=>{
  event.preventDefault();loadPanel().catch(error=>showStatus('moderationStatus',error.message));
 };
 el('closeModeration').onclick=()=>moderation.close();
 el('moderationRoleChoice').onchange=drawRoles;
 roleForm.onsubmit=event=>{
  event.preventDefault();
  const data=new FormData(roleForm);
  const id=Number(el('moderationRoleChoice').value)||undefined;
  editModeration({action:'role-save',id,name:el('moderationRoleName').value,rights:data.getAll('right')});
 };
 el('removeModerationRole').onclick=()=>{
  if(confirm(t('Удалить роль у всех пользователей?')))editModeration({action:'role-delete',id:Number(el('moderationRoleChoice').value)});
 };
 return {close(){discovery.close();moderation.close();modVersion++;target=null;}};
};

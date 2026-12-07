const restrictions={
 "suspend": "Вход в аккаунт",
 "contacts": "Добавление новых собеседников",
 "private": "Сообщения в личных чатах",
 "group": "Сообщения в группах",
 "bot": "Сообщения ботам",
 "files": "Отправка файлов",
 "photos": "Отправка фото",
 "videos": "Отправка видео",
 "music": "Отправка музыки",
 "voice": "Отправка голосовых",
 "circles": "Отправка видеокружков",
 "stickers": "Отправка стикеров",
 "private_calls": "Личные звонки",
 "group_calls": "Групповые звонки",
 "groups": "Создание групп",
 "topics": "Управление подчата́ми",
 "reactions": "Реакции",
 "pins": "Закрепление сообщений",
 "games": "Игры",
 "edit": "Редактирование сообщений",
 "delete_messages": "Удаление сообщений",
 "profile": "Редактирование профиля",
 "avatar": "Изменение аватара",
 "packs": "Создание и редактирование стикерпаков",
 "pack_import": "Импорт стикерпаков",
 "pack_save": "Добавление чужих стикерпаков",
 "bots": "Создание и управление ботами",
 "desktop": "Статус активности на ПК",
 "mobile": "Статус активности на телефоне",
 "discovery": "Публикация анкеты общения",
 "search": "Поиск пользователей"
};
const actions={
 "view": "Поиск аккаунтов и просмотр журнала",
 "delete": "Удаление аккаунта",
 "restore": "Восстановление аккаунта",
 "avatar": "Удаление чужого аватара",
 "bio": "Очистка чужого описания",
 "nickname": "Сброс чужого ника",
 "sessions": "Завершение всех сеансов аккаунта",
 "discovery": "Снятие анкеты с публикации",
 "roles": "Создание ролей и назначение прав"
};
const catalog=[
 ...Object.entries(actions).map(([id,label])=>({id:'admin:'+id,label})),
 ...Object.entries(restrictions).map(([id,label])=>({id:'restrict:'+id,label:'Ограничивать: '+label})),
];
const validRights=new Set(catalog.map(item=>item.id));

export function createModeration(db,{json,fail,isOwner,profile,closeConnections}){
 db.exec(`
  CREATE TABLE IF NOT EXISTS moderation_roles(id INTEGER PRIMARY KEY,name TEXT UNIQUE COLLATE NOCASE,rights TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS moderation_members(account TEXT,role INTEGER,PRIMARY KEY(account,role));
  CREATE TABLE IF NOT EXISTS moderation_restrictions(account TEXT,permission TEXT,PRIMARY KEY(account,permission));
  CREATE TABLE IF NOT EXISTS moderation_deleted(account TEXT PRIMARY KEY, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS moderation_audit(id INTEGER PRIMARY KEY,actor TEXT,action TEXT,target TEXT,created INTEGER);
 `);
 const accountRights=db.prepare(`SELECT r.rights FROM moderation_roles r JOIN moderation_members m ON m.role=r.id WHERE m.account=?`);
 const restricted=db.prepare('SELECT 1 FROM moderation_restrictions WHERE account=? AND permission=?');
 const removed=db.prepare('SELECT 1 FROM moderation_deleted WHERE account=?');
 const writeAudit=db.prepare('INSERT INTO moderation_audit(actor,action,target,created) VALUES(?,?,?,?)');
 const isRemoved=account=>!!removed.get(account);
 function rights(account){
  return isOwner(account)?[...validRights]:[...new Set(accountRights.all(account).flatMap(row=>JSON.parse(row.rights)))];
 }
 function allowed(account,id){return isOwner(account)||rights(account).includes(id);}
 function requireRight(account,id){
  if(!allowed(account,id))fail(403,'Для этого действия не хватает прав');
 }
 function check(account,id){
  if(!isOwner(account)&&restricted.get(account,id))fail(403,'Для аккаунта ограничено действие: '+restrictions[id]);
 }
 function checkLogin(account){
  if(isRemoved(account))fail(403,'Аккаунт удалён');
  check(account,'suspend');
 }
 function checkTarget(actor,target){
  if(typeof target!=='string'||!db.prepare('SELECT 1 FROM identities WHERE account=?').get(target))fail(404,'Аккаунт не найден');
  if(actor===target||isOwner(target))fail(403,'Нельзя изменить права этого аккаунта');
  if(!isOwner(actor)&&rights(target).some(id=>!allowed(actor,id)))fail(403,'У этого аккаунта больше прав');
 }
 function checkRoleRights(actor,entries){
  if(!Array.isArray(entries)||entries.length>catalog.length||entries.some(id=>!validRights.has(id)))fail(400,'Некорректный список прав');
  for(const id of entries)requireRight(actor,id);
 }
 function endSessions(target){
  closeConnections(target);
  db.prepare('DELETE FROM device_sessions WHERE token IN (SELECT token FROM sessions WHERE name=?)').run(target);
  db.prepare('DELETE FROM sessions WHERE name=?').run(target);
 }
 function audit(actor,action,target){writeAudit.run(actor,action,String(target),Date.now());}
 const roles=()=>db.prepare('SELECT id,name,rights FROM moderation_roles ORDER BY name').all().map(row=>({...row,rights:JSON.parse(row.rights)}));
 async function route(req,url,actor,reply){
  const capabilities=rights(actor);
  if(!capabilities.length)fail(403,'Панель модерации недоступна');
  if(req.method==='GET'){
   const search=(url.searchParams.get('q')||'').trim().slice(0,40);
   const target=url.searchParams.get('target');
   if(target){
    if(!isOwner(actor)&&!allowed(actor,'admin:view')&&!allowed(actor,'admin:roles')&&!capabilities.some(id=>id.startsWith('restrict:')))
     requireRight(actor,'admin:view');
    const person=profile(target);
    if(!person)fail(404,'Аккаунт не найден');
    const userRoles=db.prepare('SELECT role FROM moderation_members WHERE account=?').all(target).map(row=>row.role);
    const limits=db.prepare('SELECT permission FROM moderation_restrictions WHERE account=?').all(target).map(row=>row.permission);
    return reply({person,roles:userRoles,limits,deleted:isRemoved(target),owner:isOwner(target)});
   }
   const users=search?db.prepare(`
    SELECT account AS name,username,nickname FROM identities
    WHERE instr(lower(username),lower(?))>0 OR instr(lower(nickname),lower(?))>0
    ORDER BY username LIMIT 30
   `).all(search,search):[];
   const log=allowed(actor,'admin:view')?db.prepare('SELECT actor,action,target,created FROM moderation_audit ORDER BY id DESC LIMIT 25').all():[];
   return reply({catalog,capabilities,roles:roles(),users,log});
  }
  if(req.method!=='POST')fail(404,'Страница не найдена');
  const data=await json(req);
  if(data.action==='role-save'||data.action==='role-delete'){
   requireRight(actor,'admin:roles');
   const existing=Number.isSafeInteger(data.id)&&db.prepare('SELECT id,name,rights FROM moderation_roles WHERE id=?').get(data.id);
   if(data.id!==undefined&&!existing)fail(404,'Роль не найдена');
   if(existing)checkRoleRights(actor,JSON.parse(existing.rights));
   if(data.action==='role-delete'){
    if(!existing)fail(400,'Выберите роль');
    db.exec('BEGIN');
    try{
     db.prepare('DELETE FROM moderation_members WHERE role=?').run(existing.id);
     db.prepare('DELETE FROM moderation_roles WHERE id=?').run(existing.id);
     audit(actor,data.action,existing.name);db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    return reply({});
   }
   const name=typeof data.name==='string'?data.name.trim():'';
   if(!name||name.length>48)fail(400,'Введите название роли до 48 символов');
   checkRoleRights(actor,data.rights);
   const duplicate=db.prepare('SELECT id FROM moderation_roles WHERE name=? COLLATE NOCASE').get(name);
   if(duplicate&&duplicate.id!==existing?.id)fail(409,'Роль с таким названием уже есть');
   const grants=JSON.stringify([...new Set(data.rights)]);
   if(existing)db.prepare('UPDATE moderation_roles SET name=?,rights=? WHERE id=?').run(name,grants,existing.id);
   else db.prepare('INSERT INTO moderation_roles(name,rights) VALUES(?,?)').run(name,grants);
   audit(actor,data.action,name);
   return reply({});
  }
  const target=data.target;
  checkTarget(actor,target);
  if(data.action==='role-assign'){
   requireRight(actor,'admin:roles');
   const role=Number.isSafeInteger(data.id)&&db.prepare('SELECT rights FROM moderation_roles WHERE id=?').get(data.id);
   if(!role||typeof data.value!=='boolean')fail(400,'Выберите роль');
   checkRoleRights(actor,JSON.parse(role.rights));
   if(data.value)db.prepare('INSERT OR IGNORE INTO moderation_members VALUES(?,?)').run(target,data.id);
   else db.prepare('DELETE FROM moderation_members WHERE account=? AND role=?').run(target,data.id);
  }else if(data.action==='restrict'){
   const permission=data.permission;
   if(!Object.hasOwn(restrictions,permission)||typeof data.value!=='boolean')fail(400,'Выберите ограничение');
   requireRight(actor,'restrict:'+permission);
   if(data.value)db.prepare('INSERT OR IGNORE INTO moderation_restrictions VALUES(?,?)').run(target,permission);
   else db.prepare('DELETE FROM moderation_restrictions WHERE account=? AND permission=?').run(target,permission);
   if(data.value&&permission==='suspend')endSessions(target);
   if(data.value&&['private_calls','group_calls'].includes(permission))closeConnections(target);
   if(data.value&&permission==='discovery')db.prepare('DELETE FROM people_discovery WHERE account=?').run(target);
  }else{
   if(!Object.hasOwn(actions,data.action)||['view','roles'].includes(data.action))fail(400,'Неизвестное действие');
   requireRight(actor,'admin:'+data.action);
   if(data.action==='delete'){
    db.prepare('INSERT OR REPLACE INTO moderation_deleted VALUES(?,?)').run(target,Date.now());
    db.prepare('DELETE FROM people_discovery WHERE account=?').run(target);
    endSessions(target);
   }
   if(data.action==='restore')db.prepare('DELETE FROM moderation_deleted WHERE account=?').run(target);
   if(data.action==='sessions')endSessions(target);
   if(data.action==='avatar')db.prepare('UPDATE profiles SET avatar=NULL,mime=NULL WHERE name=?').run(target);
   if(data.action==='bio')db.prepare('DELETE FROM profile_bios WHERE account=?').run(target);
   if(data.action==='nickname')db.prepare('UPDATE identities SET nickname=username WHERE account=?').run(target);
   if(data.action==='discovery')db.prepare('DELETE FROM people_discovery WHERE account=?').run(target);
  }
  audit(actor,data.action+(data.action==='restrict'?':'+data.permission:''),target);
  return reply({});
 }
 return {isRemoved,rights,check,checkLogin,route};
}

import {createHash,randomBytes} from 'node:crypto';

const tokenFormat=/^ucbot_[a-f0-9]{64}$/;
const usernameFormat=/^[a-z][a-z0-9_]{2,19}_bot$/;
const digest=value=>createHash('sha256').update(value).digest('hex');
const newToken=()=> 'ucbot_'+randomBytes(32).toString('hex');
const hexId=()=>randomBytes(16).toString('hex');

export function createBotApi(db,{json,fail,requireUnblocked,checkOwner=()=>{}}){
 db.exec(`
   CREATE TABLE IF NOT EXISTS unicorn_bots(
     account TEXT PRIMARY KEY, owner TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, enabled INTEGER NOT NULL DEFAULT 1
   );
   CREATE INDEX IF NOT EXISTS unicorn_bots_owner ON unicorn_bots(owner);
   CREATE TABLE IF NOT EXISTS unicorn_bot_chats(
     bot TEXT NOT NULL, member TEXT NOT NULL, chat_id TEXT NOT NULL UNIQUE,
     PRIMARY KEY(bot,member)
   );
   CREATE TABLE IF NOT EXISTS unicorn_bot_sent(
     bot TEXT NOT NULL, chat_id TEXT NOT NULL, request_id TEXT NOT NULL,
     message_id INTEGER NOT NULL, created INTEGER NOT NULL,
     PRIMARY KEY(bot,chat_id,request_id)
   );
   CREATE INDEX IF NOT EXISTS unicorn_bot_sent_expiry ON unicorn_bot_sent(created);
   CREATE TABLE IF NOT EXISTS unicorn_group_bots (
     room TEXT NOT NULL, bot TEXT NOT NULL, chat_id TEXT NOT NULL UNIQUE,
     after_id INTEGER NOT NULL, added INTEGER NOT NULL, PRIMARY KEY(room,bot)
   );
   CREATE INDEX IF NOT EXISTS unicorn_group_bots_account ON unicorn_group_bots(bot);
   CREATE TRIGGER IF NOT EXISTS unicorn_group_bots_cleanup AFTER DELETE ON groups_chat
   BEGIN DELETE FROM unicorn_group_bots WHERE room='#'||OLD.id; END;
 `);
 const loads=new Map();
 let lastPrune=0;
 const find=db.prepare('SELECT account,owner,enabled FROM unicorn_bots WHERE account=?');
 const identity=db.prepare('SELECT username,nickname FROM identities WHERE account=?');
 const insert=db.prepare(`INSERT INTO messages(id,sender,recipient,body,created)
   VALUES((SELECT last+1 FROM message_id_sequence WHERE slot=1),?,?,?,?)`);
 const fromToken=db.prepare('SELECT account,owner FROM unicorn_bots WHERE enabled=1 AND token_hash=?');
 const lookupChat=db.prepare('SELECT member,chat_id FROM unicorn_bot_chats WHERE bot=? AND chat_id=?');
 const recentUpdates=db.prepare(`
   SELECT m.id,m.body,m.created,c.chat_id,i.username,i.nickname
   FROM messages m
   JOIN unicorn_bot_chats c ON c.bot=m.recipient AND c.member=m.sender
   JOIN identities i ON i.account=m.sender
   WHERE m.recipient=? AND m.id>=? AND m.filename IS NULL
   ORDER BY m.id LIMIT ?
 `);
 const groupUpdates=db.prepare(`
   SELECT m.id,m.created,m.sender,c.chat_id,i.username,i.nickname,a.kind
   FROM unicorn_group_bots c
   JOIN messages m ON m.recipient=c.room AND m.id>c.after_id
   LEFT JOIN identities i ON i.account=m.sender
   LEFT JOIN encrypted_attachments a ON a.message=m.id
   WHERE c.bot=? AND m.id>=?
   ORDER BY m.id LIMIT ?
 `);
 const groupBots=db.prepare(`
   SELECT i.username,i.nickname,c.added
   FROM unicorn_group_bots c JOIN unicorn_bots b ON b.account=c.bot
   JOIN identities i ON i.account=c.bot WHERE c.room=? AND b.enabled=1
   ORDER BY i.username
 `);
 function manageGroup(room,{action,username}){
  if(typeof username!=='string')fail(400,'Укажите имя бота');
  const handle=username.trim().replace(/^@/,'').toLowerCase();
  if(!usernameFormat.test(handle))fail(400,'Укажите имя бота');
  const bot=db.prepare(`
    SELECT b.account,b.owner,b.enabled FROM unicorn_bots b JOIN identities i ON i.account=b.account
    WHERE i.username=?
  `).get(handle);
  if(!bot)fail(404,'Бот не найден');
  if(action==='remove'){
   db.prepare('DELETE FROM unicorn_group_bots WHERE room=? AND bot=?').run(room,bot.account);
   return;
  }
  if(action!=='add')fail(400,'Выберите действие');
  if(!bot.enabled)fail(409,'Бот отключён');
  checkOwner(bot.owner);
  if(db.prepare('SELECT 1 FROM unicorn_group_bots WHERE room=? AND bot=?').get(room,bot.account))return;
  if(groupBots.all(room).length>=10)fail(409,'В группу можно добавить до 10 ботов');
  db.prepare(`
    INSERT INTO unicorn_group_bots VALUES (?, ?, ?, (SELECT last FROM message_id_sequence WHERE slot=1), ?)
  `).run(room,bot.account,hexId(),Date.now());
 }
 function transaction(operation){
  db.exec('BEGIN');
  try{
   const data=operation();db.exec('COMMIT');return data;
  }catch(error){db.exec('ROLLBACK');throw error;}
 }
 function rateLimit(key,max){
  const now=Date.now();
  if(now-lastPrune>60000){
   for(const [id,value] of loads)if(value.until<=now)loads.delete(id);
   lastPrune=now;
  }
  let quota=loads.get(key);
  if(!quota||quota.until<=now){quota={count:0,until:now+60000};loads.set(key,quota);}
  if(++quota.count>max)fail(429,'Слишком много запросов. Попробуйте через минуту.');
 }
 function requireText(text){
  if(typeof text!=='string'||!text.trim()||text.length>3000||text.includes('\u0000'))
   fail(400,'Введите текст до 3000 символов');
 }
 function insertMessage(sender,recipient,text,created){
  return Number(insert.run(sender,recipient,text,created).lastInsertRowid);
 }
 function authenticate(req){
  const value=req.headers.authorization;
  const token=typeof value==='string'&&value.startsWith('Bearer ')?value.slice(7):'';
  const bot=tokenFormat.test(token)&&fromToken.get(digest(token));
  if(!bot)fail(401,'Недействительный токен бота');
  checkOwner(bot.owner);
  return bot.account;
 }
 function postUserMessage(member,bot,text){
  const record=find.get(bot);
  if(!record?.enabled)fail(409,'Бот отключён');
  checkOwner(record.owner);
  requireText(text);requireUnblocked(member,bot);
  rateLimit('in:'+member+':'+bot,60);
  return transaction(()=>{
   db.prepare('INSERT OR IGNORE INTO unicorn_bot_chats(bot,member,chat_id) VALUES(?,?,?)').run(bot,member,hexId());
   return {id:insertMessage(member,bot,text,Date.now())};
  });
 }
 async function publicRequest(req,url,reply){
  const method=url.pathname.slice('/bot/v1/'.length);
  const account=authenticate(req);
  rateLimit('api:'+account,120);
  if(req.method==='GET'&&method==='getMe'){
   const bot=identity.get(account);
   return reply({ok:true,result:{username:bot.username,first_name:bot.nickname,is_bot:true}});
  }
  if(req.method==='GET'&&method==='getUpdates'){
   const offset=Number(url.searchParams.get('offset')??0);
   const limit=Number(url.searchParams.get('limit')??50);
   if(!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>100)
    fail(400,'Некорректный offset или limit');
   const result=recentUpdates.all(account,offset,limit).map(row=>({
    update_id:row.id,
    message:{message_id:row.id,date:Math.floor(row.created/1000),
     text:row.body,chat:{id:row.chat_id,type:'private'},
     from:{username:row.username,first_name:row.nickname,is_bot:false}},
   }));
   if(url.searchParams.get('include_groups')!=='1')return reply({ok:true,result});
   for(const row of groupUpdates.all(account,offset,limit)){
    result.push({
     update_id:row.id,
     message:{message_id:row.id,date:Math.floor(row.created/1000),
      chat:{id:row.chat_id,type:'group'},
      from:{id:digest(JSON.stringify([account,row.sender])),username:row.username,first_name:row.nickname,is_bot:false},
      encrypted:true,kind:row.kind||'text'},
    });
   }
   result.sort((a,b)=>a.update_id-b.update_id);
   return reply({ok:true,result:result.slice(0,limit)});
  }
  if(req.method==='POST'&&method==='sendMessage'){
   const {chat_id,text,request_id}=await json(req);
   if(authenticate(req)!==account)fail(401,'Недействительный токен бота');
   requireText(text);
   if(typeof chat_id!=='string'||!/^[a-f0-9]{32}$/.test(chat_id))fail(400,'Некорректный chat_id');
   if(request_id!==undefined&&(typeof request_id!=='string'||!/^[A-Za-z0-9_:-]{1,80}$/.test(request_id)))
    fail(400,'Некорректный request_id');
   const chat=lookupChat.get(account,chat_id);
   if(!chat)fail(404,'Диалог не найден');
   requireUnblocked(account,chat.member);
   const prior=request_id&&db.prepare('SELECT message_id,created FROM unicorn_bot_sent WHERE bot=? AND chat_id=? AND request_id=?')
    .get(account,chat_id,request_id);
   if(prior)return reply({ok:true,result:{message_id:prior.message_id,date:Math.floor(prior.created/1000),chat:{id:chat_id,type:'private'}}});
   rateLimit('out:'+account,60);
   rateLimit('out-chat:'+account+':'+chat_id,25);
   const now=Date.now();
   const id=transaction(()=>{
    const messageId=insertMessage(account,chat.member,text,now);
    if(request_id){
     db.prepare('INSERT INTO unicorn_bot_sent VALUES(?,?,?,?,?)').run(account,chat_id,request_id,messageId,now);
     db.prepare('DELETE FROM unicorn_bot_sent WHERE created<?').run(now-7*86400000);
    }
    return messageId;
   });
   return reply({ok:true,result:{message_id:id,date:Math.floor(now/1000),text,chat:{id:chat_id,type:'private'}}});
  }
  fail(404,'Метод Bot API не найден');
 }
 async function manage(req,owner,reply){
  if(req.method==='GET'){
   const bots=db.prepare(`SELECT b.account AS name,i.username,i.nickname,b.enabled
    FROM unicorn_bots b JOIN identities i ON i.account=b.account WHERE b.owner=? ORDER BY i.username`).all(owner);
   return reply({bots});
  }
  if(req.method!=='POST')fail(404,'Страница не найдена');
  const data=await json(req);
  if(data.action==='create'){
   const username=typeof data.username==='string'?data.username.trim().replace(/^@/,'').toLowerCase():'';
   const nickname=typeof data.nickname==='string'?data.nickname.trim():'';
   if(!usernameFormat.test(username))fail(400,'Имя бота должно оканчиваться на _bot и содержать только латинские буквы, цифры и подчёркивания');
   if(!nickname||nickname.length>48||/[\u0000-\u001f]/.test(nickname))fail(400,'Введите название до 48 символов');
   if(db.prepare('SELECT 1 FROM identities WHERE lower(username)=?').get(username))fail(409,'Это имя уже занято');
   if(db.prepare('SELECT COUNT(*) AS n FROM unicorn_bots WHERE owner=?').get(owner).n>=5)
    fail(409,'Можно создать до пяти ботов');
   const account='@'+hexId(), token=newToken();
   transaction(()=>{
    db.prepare('INSERT INTO users VALUES(?,?,?)').run(account,hexId(),randomBytes(64));
    db.prepare('INSERT INTO identities(account,username,nickname) VALUES(?,?,?)').run(account,username,nickname);
    db.prepare('INSERT INTO unicorn_bots(account,owner,token_hash) VALUES(?,?,?)').run(account,owner,digest(token));
   });
   return reply({bot:{name:account,username,nickname,enabled:1},token});
  }
  const bot=typeof data.name==='string'&&find.get(data.name);
  if(!bot||bot.owner!==owner)fail(404,'Бот не найден');
  if(data.action==='disable'){
   transaction(()=>{
    db.prepare('UPDATE unicorn_bots SET enabled=0 WHERE account=?').run(bot.account);
    db.prepare('DELETE FROM unicorn_group_bots WHERE bot=?').run(bot.account);
   });
   return reply({});
  }
  if(data.action==='rotate'){
   const token=newToken();
   db.prepare('UPDATE unicorn_bots SET token_hash=?,enabled=1 WHERE account=?').run(digest(token),bot.account);
   return reply({token});
  }
  fail(400,'Неизвестное действие');
 }
 return {find:account=>find.get(account),postUserMessage,manage,publicRequest,manageGroup,groupBots:room=>groupBots.all(room)};
}

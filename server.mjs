import {games as gameKinds,initial as initialGame,move as gameMove,present as presentGame} from './mini-games.mjs';
import http from 'node:http';
import {createBotApi} from './bot-api.mjs';
import {createModeration} from './moderation.mjs';
import {createDiscovery} from './discovery.mjs';
import {authenticatorKey,authenticatorVault,codeStep} from './two-factor.mjs';
import {telegramImportAvailable,telegramPackName,telegramStickers,stickerMime,stickerImportLimit,stickerImportBytes,stickerFileLimit} from './telegram-stickers.mjs';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,randomInt,scryptSync,timingSafeEqual,createHmac,createHash} from 'node:crypto';
import {readFileSync,mkdirSync} from 'node:fs';

const dir=process.env.DATA_DIR||fileURLToPath(new URL('./data/',import.meta.url));
mkdirSync(dir,{recursive:true,mode:0o700});
const db=new DatabaseSync(dir+'/chat.sqlite');
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(name TEXT PRIMARY KEY, salt TEXT, hash BLOB);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,name TEXT,expires INTEGER);
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, sender TEXT, recipient TEXT, body TEXT, filename TEXT, file BLOB, created INTEGER);
CREATE TABLE IF NOT EXISTS games(id INTEGER PRIMARY KEY,a TEXT,b TEXT,board TEXT,turn TEXT,result TEXT);`);
db.exec(`CREATE TABLE IF NOT EXISTS profiles(name TEXT PRIMARY KEY, avatar BLOB, mime TEXT, secret TEXT, pending TEXT, last_step INTEGER, recovery TEXT);`);
db.exec(`CREATE TABLE IF NOT EXISTS email_factors(name TEXT PRIMARY KEY, address TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS authenticator_setup(name TEXT PRIMARY KEY, token TEXT NOT NULL, seed TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS factor_attempts(name TEXT, purpose TEXT, failures INTEGER NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(name,purpose));
CREATE TABLE IF NOT EXISTS email_codes(name TEXT, purpose TEXT, address TEXT, hash TEXT,
  expires INTEGER, sent INTEGER, attempts INTEGER, PRIMARY KEY(name,purpose));`);
db.exec(`CREATE TABLE IF NOT EXISTS device_sessions(device TEXT, token TEXT UNIQUE, PRIMARY KEY(device,token));
CREATE TABLE IF NOT EXISTS device_details(device TEXT PRIMARY KEY,label TEXT NOT NULL,user_agent TEXT NOT NULL DEFAULT '',created INTEGER NOT NULL,last_seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS groups_chat(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, owner TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS group_members(room TEXT, name TEXT, PRIMARY KEY(room,name));
CREATE TABLE IF NOT EXISTS global_owners(account TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS reserved_owner_names(username TEXT PRIMARY KEY);
INSERT OR IGNORE INTO reserved_owner_names VALUES('timofey4ik'),('dizlofos');
CREATE TABLE IF NOT EXISTS device_keys(id TEXT PRIMARY KEY, name TEXT, public_key TEXT);
CREATE INDEX IF NOT EXISTS public_keys_account ON device_keys(name);
CREATE TABLE IF NOT EXISTS stickers(id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT, image BLOB, mime TEXT);
CREATE TABLE IF NOT EXISTS sticker_messages(message INTEGER PRIMARY KEY, mime TEXT);
CREATE TABLE IF NOT EXISTS encrypted_attachments(message INTEGER PRIMARY KEY, kind TEXT);
CREATE INDEX IF NOT EXISTS message_inbox ON messages(recipient,id);`);
db.exec(`CREATE TABLE IF NOT EXISTS identities(account TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, nickname TEXT NOT NULL, changed INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS profile_bios(account TEXT PRIMARY KEY, bio TEXT NOT NULL);
INSERT OR IGNORE INTO identities(account,username,nickname) SELECT name,name,name FROM users;
CREATE TABLE IF NOT EXISTS contacts(owner TEXT, target TEXT, PRIMARY KEY(owner,target));`);
if(!db.prepare('PRAGMA table_info(groups_chat)').all().some(column=>column.name==='parent_room'))
  db.exec('ALTER TABLE groups_chat ADD COLUMN parent_room TEXT');
function assignBootstrapOwners(){
  db.prepare(`INSERT OR IGNORE INTO global_owners(account)
    SELECT account FROM identities
    WHERE lower(username) IN ('timofey4ik','dizlofos')
       OR lower(account) IN ('timofey4ik','dizlofos')`).run();
}
assignBootstrapOwners();
db.exec(`CREATE TABLE IF NOT EXISTS group_key_sets(message INTEGER PRIMARY KEY, keys TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS group_key_shares(message INTEGER, recipient TEXT, source TEXT, nonce TEXT, box TEXT,
 PRIMARY KEY(message,recipient));`);
const keyId=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function envelopeKeys(value){
  try{
    const envelope=JSON.parse(Buffer.from(value.slice(4),'base64url').toString('utf8'));
    if(!Array.isArray(envelope.boxes)||envelope.boxes.length>248)throw new Error();
    const ids=envelope.boxes.map(box=>box?.[0]);
    if(!ids.length||!ids.every(keyId))throw new Error();
    return ids;
  }catch{fail(400,'Некорректный набор ключей сообщения');}
}
db.exec(`CREATE TABLE IF NOT EXISTS chat_reads(account TEXT, peer TEXT, cursor INTEGER NOT NULL,
 PRIMARY KEY(account,peer));
CREATE INDEX IF NOT EXISTS direct_inbox ON messages(recipient,sender,id);`);
db.exec(`CREATE TABLE IF NOT EXISTS minigames(id INTEGER PRIMARY KEY AUTOINCREMENT, a TEXT,b TEXT,kind TEXT,state TEXT,turn TEXT,result TEXT);
INSERT OR IGNORE INTO minigames(id,a,b,kind,state,turn,result)
 SELECT id,a,b,'ttt',json_object('board',board),turn,result FROM games;
CREATE TABLE IF NOT EXISTS message_edits(message INTEGER PRIMARY KEY, edited INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sticker_packs(id TEXT PRIMARY KEY, owner TEXT, title TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sticker_pack_items(pack TEXT, sticker INTEGER UNIQUE);
CREATE TABLE IF NOT EXISTS saved_sticker_packs(account TEXT, pack TEXT, PRIMARY KEY(account,pack));`);
db.exec(`CREATE TABLE IF NOT EXISTS presence(account TEXT PRIMARY KEY, seen INTEGER NOT NULL DEFAULT 0, dnd INTEGER NOT NULL DEFAULT 0);`);
const activityNames=new Set(["spotify","youtube-music","roblox","cs2","dota2","valorant","fortnite","minecraft","gta-v","overwatch","rocket-league","apex-legends","terraria","stardew-valley","hades"]);
const activities=new Map(), mobileActivities=new Map(), activityLifetime=45000;
function activityFor(viewer,account){
  const mobile=mobileActivities.get(account);
  const value=mobile?.expires>Date.now()?mobile:activities.get(account);
  if(!value||value.expires<=Date.now())return null;
  if(viewer!==account&&blockedBetween(viewer,account))return null;
  return value.name;
}
function clearActivity(account,token){
  for(const list of [activities,mobileActivities])if(list.get(account)?.token===token)list.delete(account);
}
const presenceFor=account=>db.prepare('SELECT seen AS lastSeen,dnd FROM presence WHERE account=?').get(account)
  ||{lastSeen:0,dnd:0};
const messageReactions=['❤️','👍','👎','🔥','🥰','👏','😁','🎉','😮','😢','🤔','💯'];
const touchPresence=db.prepare(`INSERT INTO presence(account,seen) VALUES(?,?) ON CONFLICT(account)
  DO UPDATE SET seen=excluded.seen WHERE excluded.seen-presence.seen>=10000`);
db.exec(`CREATE TABLE IF NOT EXISTS message_reactions(message INTEGER, account TEXT, emoji TEXT NOT NULL, PRIMARY KEY(message,account));
CREATE TABLE IF NOT EXISTS message_pins(chat TEXT PRIMARY KEY, message INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS message_pins_message ON message_pins(message);
CREATE TABLE IF NOT EXISTS message_id_sequence(slot INTEGER PRIMARY KEY CHECK(slot=1), last INTEGER NOT NULL);
INSERT OR IGNORE INTO message_id_sequence SELECT 1,COALESCE(MAX(id),0) FROM messages;
CREATE TRIGGER IF NOT EXISTS keep_message_id_sequence AFTER INSERT ON messages
  BEGIN UPDATE message_id_sequence SET last=MAX(last,NEW.id) WHERE slot=1; END;`);
const packId=value=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
function accessiblePack(account,id){
  return db.prepare(`SELECT p.id,p.title,p.owner=? AS own FROM sticker_packs p WHERE id=? AND
   (p.owner=? OR EXISTS(SELECT 1 FROM saved_sticker_packs s WHERE s.pack=p.id AND s.account=?))`).get(account,id,account,account);
}
const currentGame=(me,peer)=>db.prepare(`SELECT * FROM minigames WHERE (a=? AND b=?) OR (a=? AND b=?) ORDER BY id DESC LIMIT 1`).get(me,peer,peer,me);
const renamePeriod=30*24*3600000;
const validUsername=value=>typeof value==='string'&&/^[-_a-zA-Z0-9а-яА-ЯёЁ]{3,24}$/.test(value);
const identity=name=>db.prepare('SELECT username,nickname,changed FROM identities WHERE account=?').get(name);
const isGlobalOwner=name=>{
  if(db.prepare('SELECT 1 FROM global_owners WHERE account=?').get(name))return true;
  const row=identity(name);
  return ['dizlofos','timofey4ik'].includes(String(row?.username||'').toLowerCase())
    ||['dizlofos','timofey4ik'].includes(String(name||'').toLowerCase());
};
const isGroupOwner=(name,room)=>isGlobalOwner(name)||!!db.prepare('SELECT 1 FROM groups_chat WHERE id=? AND owner=?')
  .get(Number(room.slice(1)),name);
function publicProfile(name){
  const person=db.prepare(`SELECT i.account AS name,i.username,i.nickname,p.avatar IS NOT NULL AS avatar,EXISTS(SELECT 1 FROM global_owners o WHERE o.account=i.account) AS isOwner,COALESCE(b.bio,'') AS bio,
    EXISTS(SELECT 1 FROM unicorn_bots u WHERE u.account=i.account) AS isBot
    FROM identities i LEFT JOIN profiles p ON p.name=i.account LEFT JOIN profile_bios b ON b.account=i.account WHERE i.account=?`).get(name);
  if(person)person.roles=db.prepare('SELECT r.name FROM moderation_roles r JOIN moderation_members m ON m.role=r.id WHERE m.account=? ORDER BY r.name').all(name).map(row=>row.name);
  return person;
}
function knows(me,target){
  const current=callFor(me);
  return me===target||(current&&(current.caller===target||current.callee===target))||db.prepare(`SELECT 1 WHERE EXISTS(SELECT 1 FROM contacts WHERE owner=? AND target=?)
    OR EXISTS(SELECT 1 FROM messages WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?))
    OR EXISTS(SELECT 1 FROM group_members a JOIN group_members b ON a.room=b.room WHERE a.name=? AND b.name=?)`)
    .get(me,target,me,target,target,me,me,target);
}
const secure=process.env.SECURE_COOKIE==='1'?'; Secure':'';
const sessionLifetime=30*24*60*60*1000,sessionCookieAge=30*24*60*60,deviceCookieAge=365*24*60*60;
const deviceRef=device=>createHash('sha256').update(device).digest('hex');
function deviceLabel(agent=''){
 const browser=/Edg\//.test(agent)?'Edge':/Firefox\//.test(agent)?'Firefox':/Chrome\//.test(agent)?'Chrome':/Safari\//.test(agent)?'Safari':'Браузер';
 const system=/Android/.test(agent)?'Android':/iPhone|iPad/.test(agent)?'iPhone/iPad':/Windows/.test(agent)?'Windows':/Mac OS/.test(agent)?'macOS':/Linux/.test(agent)?'Linux':'';
 return system?browser+' · '+system:browser;
}
const cookie=(key,value,age=604800)=>key+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+secure;
const readCookie=(req,key)=>(req.headers.cookie||'').match(new RegExp('(?:^|;\\s*)'+key+'=([a-f0-9]{64})(?=;|$)'))?.[1];
const deviceAccounts=device=>db.prepare(`SELECT DISTINCT s.name FROM device_sessions d JOIN sessions s ON s.token=d.token
 WHERE d.device=? AND s.expires>? ORDER BY s.name`).all(device,Date.now()).map(row=>row.name);
const videoCalls=new Map();
const videoCallLimit=6, videoCallIdle=90000;
function videoAllowed(call,account){
  return call.group?!!member(call.chat,account):call.people.includes(account);
}
function removeVideoParticipant(call,account){
  const leaving=call.joined.get(account);
  if(!leaving)return;
  call.joined.delete(account);
  for(const entry of call.joined.values())entry.signals=entry.signals.filter(signal=>signal.from!==leaving.id);
  if(!call.group||!call.joined.size)videoCalls.delete(call.id);
}
function sweepVideoCalls(now){
  for(const call of videoCalls.values()){
    if(!call.group&&call.joined.size===1&&now-call.created>60000){
      videoCalls.delete(call.id);
      continue;
    }
    for(const entry of call.joined.values()){
      if(now-entry.seen>videoCallIdle||!videoAllowed(call,entry.account))removeVideoParticipant(call,entry.account);
    }
  }
}
function videoCallView(call,account,joined=false){
  if(!call)return null;
  const self=call.joined.get(account);
  return {
    id:call.id, group:call.group, chat:call.group?call.chat:call.people.find(name=>name!==account),
    title:call.group?call.title:identity(call.people.find(name=>name!==account))?.nickname,
    self:self?.id||null, participants:[...call.joined.values()].map(({id,account,key,camera,screen,mic})=>({
      id,account,key,camera,screen,mic,label:identity(account)?.nickname||account,
    })),
    signals:joined?self?.signals||[]:[],
  };
}
const calls=new Map();
const callFor=(name,id)=>[...calls.values()].find(call=>(!id||call.id===id)
  &&(call.caller===name||call.callee===name)&&(id||call.phase!=='ended'));
function sweepCalls(now){
  for(const [id,call] of calls){
    if(call.expires<=now||(call.phase==='active'&&now-Math.min(call.callerSeen,call.calleeSeen)>120000))calls.delete(id);
  }
}
function iceServers(name){
  const result=[{urls:process.env.RTC_STUN_URL||'stun:stun.cloudflare.com:3478'}];
  const turnURL=process.env.RTC_TURN_URL, secret=process.env.RTC_TURN_SECRET;
  if(turnURL&&secret){
    const username=Math.floor(Date.now()/1000+3600)+':'+name;
    result.push({urls:turnURL,username,credential:createHmac('sha1',secret).update(username).digest('base64')});
  }
  return result;
}
const mailKey=process.env.RESEND_API_KEY;
const mailFrom=process.env.MAIL_FROM;
const mailAvailable=!!(mailKey&&mailFrom);
const codeKey=mailAvailable?createHmac('sha256',mailKey).update('Unicorn Chat email verification').digest():randomBytes(32);
const codeHash=(name,purpose,address,code)=>createHmac('sha256',codeKey)
  .update(JSON.stringify([name,purpose,address,code])).digest('hex');
const emailFactor=name=>db.prepare('SELECT address FROM email_factors WHERE name=?').get(name)?.address;
const emailChallenge=(name,purpose)=>db.prepare('SELECT * FROM email_codes WHERE name=? AND purpose=?').get(name,purpose);
async function sendCode(name,purpose,address){
  if(!mailAvailable)fail(503,'На сервере ещё не настроена отправка почты');
  const now=Date.now(), previous=emailChallenge(name,purpose);
  if(previous&&now-previous.sent<60000){
    if(previous.address===address&&previous.expires>now&&previous.attempts<5)return;
    fail(429,'Подождите минуту перед повторной отправкой');
  }
  const code=String(randomInt(1000000)).padStart(6,'0');
  const hash=codeHash(name,purpose,address,code);
  db.prepare('INSERT OR REPLACE INTO email_codes VALUES(?,?,?,?,?,?,0)').run(name,purpose,address,hash,now+600000,now);
  try{
    const response=await fetch('https://api.resend.com/emails',{
      method:'POST',signal:AbortSignal.timeout(10000),
      headers:{Authorization:'Bearer '+mailKey,'Content-Type':'application/json'},
      body:JSON.stringify({from:mailFrom,to:[address],subject:'Код Unicorn Chat',text:'Ваш код: '+code+'\nДействует 10 минут. Никому его не сообщайте.'}),
    });
    if(!response.ok)throw new Error('Mail service HTTP '+response.status);
  }catch(err){
    db.prepare('DELETE FROM email_codes WHERE name=? AND purpose=? AND hash=?').run(name,purpose,hash);
    console.error('Email delivery failed:',err.message);
    fail(503,'Не удалось отправить письмо. Попробуйте позже');
  }
}
function verifyEmailCode(name,purpose,address,code,{consume=true}={}){
  const row=emailChallenge(name,purpose);
  if(!row||row.address!==address||row.expires<=Date.now()||row.attempts>=5)return false;
  db.prepare('UPDATE email_codes SET attempts=attempts+1 WHERE name=? AND purpose=?').run(name,purpose);
  if(typeof code!=='string'||!/^\d{6}$/.test(code)||!timingSafeEqual(Buffer.from(row.hash),Buffer.from(codeHash(name,purpose,address,code))))return false;
  if(consume)db.prepare('DELETE FROM email_codes WHERE name=? AND purpose=?').run(name,purpose);
  return true;
}
const digest=code=>createHash('sha256').update(code).digest('hex');
const profile=name=>db.prepare('SELECT * FROM profiles WHERE name=?').get(name);
function secondFactor(name,settings,code){
  if(typeof code!=='string')return false;
  code=code.trim().toLowerCase();
  const step=/^\d{6}$/.test(code)?codeStep(vault.open(name,settings.secret),code):null;
  if(step!==null&&step>(settings.last_step??-1)){
    db.prepare('UPDATE profiles SET last_step=? WHERE name=?').run(step,name);return true;
  }
  if(!/^[a-f0-9]{20}$/.test(code))return false;
  const codes=JSON.parse(settings.recovery||'[]'), index=codes.indexOf(digest(code));
  if(index<0)return false;
  codes.splice(index,1);
  db.prepare('UPDATE profiles SET recovery=? WHERE name=?').run(JSON.stringify(codes),name);
  return true;
}
const vault=authenticatorVault(process.env.TOTP_KEY_FILE||dir+'/authenticator.key');
const factorAttempts=db.prepare('SELECT failures,expires FROM factor_attempts WHERE name=? AND purpose=?');
const windowMs=10*60*1000;
function checkFactorAttempt(name,purpose,verify){
 const now=Date.now(), previous=factorAttempts.get(name,purpose);
 const active=previous?.expires>now;
 if(active&&previous.failures>=8)fail(429,'Слишком много попыток. Попробуйте через 10 минут.');
 if(verify()){
  db.prepare('DELETE FROM factor_attempts WHERE name=? AND purpose=?').run(name,purpose);
  return true;
 }
 db.prepare(`INSERT INTO factor_attempts VALUES(?,?,?,?) ON CONFLICT(name,purpose)
  DO UPDATE SET failures=excluded.failures,expires=excluded.expires`).run(name,purpose,active?previous.failures+1:1,active?previous.expires:now+windowMs);
 return false;
}
function replaceRecoveryCodes(name){
 const codes=Array.from({length:10},()=>randomBytes(10).toString('hex'));
 db.prepare('UPDATE profiles SET recovery=? WHERE name=?').run(JSON.stringify(codes.map(digest)),name);
 return codes;
}
function revokeFactorSessions(name,token){
 db.prepare('DELETE FROM sessions WHERE name=? AND token<>?').run(name,token);
 db.prepare('DELETE FROM device_sessions WHERE token NOT IN (SELECT token FROM sessions)').run();
}
function authenticatorSettings(name,token,{action,code,emailCode},settings,email){
 if(action==='totp-start'){
  if(settings?.secret&&!email)fail(409,'Аутентификатор уже подключён');
  const secret=randomBytes(20);
  db.prepare('DELETE FROM authenticator_setup WHERE expires<=?').run(Date.now());
  db.prepare('INSERT OR REPLACE INTO authenticator_setup VALUES(?,?,?,?)')
    .run(name,token,vault.seal(name,secret),Date.now()+windowMs);
  const username=db.prepare('SELECT username FROM identities WHERE account=?').get(name).username;
  const key=authenticatorKey(secret);
  const uri='otpauth://totp/'+encodeURIComponent('Unicorn Chat:'+username)+'?'+new URLSearchParams({secret:key,issuer:'Unicorn Chat'});
  return {key,uri};
 }
 if(action==='totp-enable'){
  if(settings?.secret&&!email)fail(409,'Аутентификатор уже подключён');
  const pending=db.prepare('SELECT seed FROM authenticator_setup WHERE name=? AND token=? AND expires>?').get(name,token,Date.now());
  if(!pending)fail(409,'Ключ настройки истёк. Начните подключение заново.');
  let step;
  if(!checkFactorAttempt(name,'setup',()=>{step=codeStep(vault.open(name,pending.seed),code);return step!==null;}))
   fail(400,'Код из приложения неверный');
  if(email&&!verifyEmailCode(name,'totp-migration',email,emailCode))fail(400,'Код из письма неверный или истёк');
  db.exec('BEGIN');
  try{
   db.prepare(`INSERT INTO profiles(name,secret,last_step) VALUES(?,?,?) ON CONFLICT(name)
    DO UPDATE SET secret=excluded.secret,pending=NULL,last_step=excluded.last_step`).run(name,pending.seed,step);
   const codes=replaceRecoveryCodes(name);
   db.prepare('DELETE FROM authenticator_setup WHERE name=?').run(name);
   db.prepare('DELETE FROM email_factors WHERE name=?').run(name);
   db.prepare('DELETE FROM email_codes WHERE name=?').run(name);
   revokeFactorSessions(name,token);
   db.exec('COMMIT');
   return {factor:'totp',codes};
  }catch(error){db.exec('ROLLBACK');throw error;}
 }
 if(!settings?.secret||email)fail(409,'Обновите настройки и попробуйте снова');
 if(!checkFactorAttempt(name,'totp',()=>secondFactor(name,settings,code)))fail(400,'Неверный или уже использованный код');
 if(action==='totp-recovery')return {factor:'totp',codes:replaceRecoveryCodes(name)};
 db.exec('BEGIN');
 try{
  db.prepare('UPDATE profiles SET secret=NULL,pending=NULL,last_step=NULL,recovery=NULL WHERE name=?').run(name);
  db.prepare('DELETE FROM authenticator_setup WHERE name=?').run(name);
  revokeFactorSessions(name,token);
  db.exec('COMMIT');
 }catch(error){db.exec('ROLLBACK');throw error;}
 return {factor:'off'};
}
function stickerType(file){
  const mime=stickerMime(file);
  if(!mime)fail(400,'Выберите PNG, JPEG, WebP, GIF или WebM');
  return mime;
}
function avatarType(file){
  if(file.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return 'image/png';
  if(file.subarray(0,3).equals(Buffer.from('ffd8ff','hex')))return 'image/jpeg';
  if(file.toString('ascii',0,4)==='RIFF'&&file.toString('ascii',8,12)==='WEBP')return 'image/webp';
  fail(400,'Выберите PNG, JPEG или WebP');
}
const publicFiles=new Map([
  ['/', ['index.html','text/html; charset=utf-8']],
  ['/i18n.js', ['i18n.js','text/javascript; charset=utf-8']],
  ['/client.js', ['client.js','text/javascript; charset=utf-8']],
  ['/manifest.webmanifest', ['manifest.webmanifest','application/manifest+json']],
  ['/sw.js', ['sw.js','text/javascript; charset=utf-8']],
  ['/secure-chat.js', ['secure-chat.js','text/javascript; charset=utf-8']],
  ['/calls.js', ['calls.js','text/javascript; charset=utf-8']],
  ['/voice-notes.js', ['voice-notes.js','text/javascript; charset=utf-8']],
  ['/media.js', ['media.js','text/javascript; charset=utf-8']],
  ['/chat.css', ['chat.css','text/css; charset=utf-8']],
  ['/extras.js', ['extras.js','text/javascript; charset=utf-8']],
  ['/community.js', ['community.js','text/javascript; charset=utf-8']],
  ['/downloads/UnicornChat.exe', ['downloads/UnicornChat.exe','application/octet-stream']],
  ['/downloads/unicorn-bot-example.mjs', ['examples/unicorn-bot-example.mjs','application/octet-stream']],
  ...[180,192,512].map(size=>['/app-icons/icon-'+size+'.png',['app-icons/icon-'+size+'.png','image/png']]),
].map(([route,[file,type]])=>[route,{content:readFileSync(new URL(file,import.meta.url)),type}]));
function validEnvelope(value,limit){
  return typeof value==='string'&&value.length>=30&&value.length<=limit&&/^uc2:[A-Za-z0-9_-]+$/.test(value);
}
const attempts=new Map();
function fail(status,message){throw Object.assign(new Error(message),{status});}
async function body(req,limit){
  const chunks=[]; let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>limit)fail(413,'Файл или сообщение слишком большое');chunks.push(chunk);}
  return Buffer.concat(chunks);
}
const json=async (req,limit=16000)=>JSON.parse(await body(req,limit));
db.exec(`CREATE TABLE IF NOT EXISTS chat_settings(owner TEXT,peer TEXT,archived INTEGER NOT NULL DEFAULT 0,
 muted INTEGER NOT NULL DEFAULT 0,unread INTEGER NOT NULL DEFAULT 0,folder TEXT NOT NULL DEFAULT '',
 blocked INTEGER NOT NULL DEFAULT 0,cleared INTEGER NOT NULL DEFAULT 0,deleted INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(owner,peer));`);
const chatSetting=(owner,peer)=>db.prepare('SELECT * FROM chat_settings WHERE owner=? AND peer=?').get(owner,peer);
function blockedBetween(a,b){
  return !!db.prepare('SELECT 1 FROM chat_settings WHERE blocked=1 AND ((owner=? AND peer=?) OR (owner=? AND peer=?))').get(a,b,b,a);
}
function requireUnblocked(a,b){
  if(blockedBetween(a,b))fail(403,'Общение с этим пользователем заблокировано');
}
function removeMessages(condition,args){
  const messages='SELECT id FROM messages WHERE '+condition;
  for(const [table,column] of [['group_key_sets','message'],['group_key_shares','message'],['message_edits','message'],
    ['encrypted_attachments','message'],['sticker_messages','message'],['message_reactions','message'],['message_pins','message']])
    db.prepare(`DELETE FROM ${table} WHERE ${column} IN (${messages})`).run(...args);
  db.prepare('DELETE FROM messages WHERE '+condition).run(...args);
}
function removeRoom(room){
  removeMessages('recipient=?',[room]);
  for(const [table,column] of [['chat_reads','peer'],['chat_settings','peer'],['group_members','room']])
    db.prepare(`DELETE FROM ${table} WHERE ${column}=?`).run(room);
  db.prepare('DELETE FROM groups_chat WHERE id=?').run(Number(room.slice(1)));
}
const isGroup=peer=>typeof peer==='string'&&/^#[1-9]\d{0,14}$/.test(peer);
const member=(room,name)=>db.prepare('SELECT 1 FROM group_members WHERE room=? AND name=?').get(room,name);
const roomFor=id=>'#'+id;
const canRead=(message,me)=>message&&message.id>(chatSetting(me,message.recipient===me?message.sender:message.recipient)?.cleared||0)&&(message.sender===me||message.recipient===me||(isGroup(message.recipient)&&member(message.recipient,me)));
const hasDirectContact=(me,peer)=>!!db.prepare(`SELECT 1 FROM contacts WHERE owner=? AND target=?
  UNION ALL SELECT 1 FROM messages WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?) LIMIT 1`).get(me,peer,me,peer,peer,me);
function pair(me,peer){
  if(isGroup(peer)){
    if(!member(peer,me))fail(404,'Группа не найдена');
    return;
  }
  if(typeof peer!=='string'||peer===me||!db.prepare('SELECT 1 FROM users WHERE name=?').get(peer)||moderation.isRemoved(peer)||!knows(me,peer))fail(404,'Собеседник не найден');
}
function closeModeratedConnections(account){
  for(const call of videoCalls.values()){
    if(!call.group&&call.people.includes(account))videoCalls.delete(call.id);
    else if(call.joined.has(account))removeVideoParticipant(call,account);
  }
  for(const call of calls.values())if(call.caller===account||call.callee===account)calls.delete(call.id);
  activities.delete(account);mobileActivities.delete(account);
}
const moderation=createModeration(db,{json,fail,isOwner:isGlobalOwner,profile:publicProfile,closeConnections:closeModeratedConnections});
const discovery=createDiscovery(db,{json,fail,blocked:blockedBetween,isRemoved:moderation.isRemoved});
const botApi=createBotApi(db,{json,fail,requireUnblocked,checkOwner:owner=>{
  moderation.checkLogin(owner);moderation.check(owner,'bots');
}});
http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
  const url=new URL(req.url,'http://localhost'), p=url.pathname, post=req.method==='POST';
  const reply=(value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
  try{
    if((req.method==='GET'||req.method==='HEAD')&&publicFiles.has(p)){
      const asset=publicFiles.get(p);
      if(p==='/downloads/UnicornChat.exe')res.setHeader('Content-Disposition','attachment; filename=UnicornChat.exe');
      res.writeHead(200,{'Content-Type':asset.type,'Content-Length':asset.content.length});
      return res.end(req.method==='HEAD'?undefined:asset.content);
    }
    if(p.startsWith('/bot/v1/'))return await botApi.publicRequest(req,url,reply);
    const now=Date.now();
    const sessionCookie=readCookie(req,'session');
    const deviceCookie=readCookie(req,'device');
    const deviceHeader=req.headers['x-unicorn-device'];
    const rememberedDevice=typeof deviceHeader==='string'&&/^[a-f0-9]{64}$/.test(deviceHeader)?deviceHeader:null;
    let device=deviceCookie||rememberedDevice;
    let token=sessionCookie;
    let session=token&&db.prepare('SELECT name,expires FROM sessions WHERE token=? AND expires>?').get(token,now);
    if(session){
      const bound=db.prepare('SELECT device FROM device_sessions WHERE token=?').get(token);
      device=bound?.device||randomBytes(32).toString('hex');
      if(!bound)db.prepare('INSERT INTO device_sessions VALUES(?,?)').run(device,token);
    }else{
      const restore=db.prepare(`SELECT s.token,s.name,s.expires FROM device_sessions d JOIN sessions s ON s.token=d.token
        WHERE d.device=? AND s.expires>? ORDER BY s.expires DESC,s.token LIMIT 1`);
      session=device&&restore.get(device,now);
      if(!session&&rememberedDevice&&rememberedDevice!==device){
        device=rememberedDevice;
        session=restore.get(device,now);
      }
      token=session?.token;
      if(!session)device=null;
    }
    const me=session?.name;
    if(post&&(p==='/api/register'||p==='/api/login')){
      const now=Date.now(), ip=req.socket.remoteAddress;
      for(const [key,value] of attempts)if(value.until<now)attempts.delete(key);
      const quota=attempts.get(ip)||{count:0,until:now+60000};
      if(++quota.count>40)fail(429,'Слишком много попыток. Попробуйте через минуту.');
      attempts.set(ip,quota);
      const {name:username,password,code}=await json(req);
      if(!validUsername(username)||typeof password!=='string'||password.length<8||password.length>128)fail(400,'Имя: 3–24 символа. Пароль: 8–128 символов.');
      const user=db.prepare('SELECT u.name,u.salt,u.hash FROM users u JOIN identities i ON i.account=u.name WHERE i.username=?').get(username);
      let name=user?.name;
      if(p==='/api/login'&&name&&botApi.find(name))fail(401,'Неверное имя или пароль');
      const salt=user?.salt||randomBytes(16).toString('hex');
      const hash=scryptSync(password,salt,64);
      if(p.endsWith('register')){
        if(user||db.prepare('SELECT 1 FROM identities i JOIN unicorn_bots b ON b.account=i.account WHERE lower(i.username)=lower(?)').get(username))
          fail(409,'Это имя уже занято');
        if(db.prepare('SELECT 1 FROM reserved_owner_names WHERE lower(username)=lower(?)').get(username))
          fail(409,'Это имя зарезервировано для владельца Unicorn Chat');
        name=db.prepare('SELECT 1 FROM users WHERE name=?').get(username)?'@'+randomBytes(16).toString('hex'):username;
        db.exec('BEGIN');
        try{
          db.prepare('INSERT INTO users VALUES(?,?,?)').run(name,salt,hash);
          db.prepare('INSERT INTO identities(account,username,nickname) VALUES(?,?,?)').run(name,username,username);
          db.exec('COMMIT');
        }catch(error){db.exec('ROLLBACK');throw error;}
      }else if(!user||!timingSafeEqual(hash,user.hash))fail(401,'Неверное имя или пароль');
      moderation.checkLogin(name);
      const email=emailFactor(name), settings=profile(name);
      if(email){
        if(!code){
          await sendCode(name,'login',email);
          return reply({error:'Введите шестизначный код из письма',secondFactor:'email'},401);
        }
        if(!verifyEmailCode(name,'login',email,code))
          return reply({error:'Код неверный или истёк. Запросите новый при необходимости.',secondFactor:'email'},401);
      }else if(settings?.secret&&(!code||!checkFactorAttempt(name,'totp',()=>secondFactor(name,settings,code)))){
        return reply({error:code?'Неверный или уже использованный код':'Введите код из приложения или резервный код',secondFactor:'totp'},401);
      }
      const activeToken=randomBytes(32).toString('hex');
      const deviceToken=device||randomBytes(32).toString('hex');
      db.prepare('DELETE FROM sessions WHERE expires<?').run(now);
      db.prepare('DELETE FROM device_sessions WHERE token NOT IN (SELECT token FROM sessions)').run();
      if(me)db.prepare('INSERT OR IGNORE INTO device_sessions VALUES(?,?)').run(deviceToken,token);
      db.prepare(`DELETE FROM sessions WHERE name=? AND token IN
        (SELECT token FROM device_sessions WHERE device=?)`).run(name,deviceToken);
      db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(activeToken,name,now+sessionLifetime);
      db.prepare('INSERT INTO device_sessions VALUES(?,?)').run(deviceToken,activeToken);
      db.prepare(`INSERT INTO device_details(device,label,user_agent,created,last_seen) VALUES(?,?,?,?,?)
        ON CONFLICT(device) DO UPDATE SET label=excluded.label,user_agent=excluded.user_agent,last_seen=excluded.last_seen`)
        .run(deviceToken,deviceLabel(req.headers['user-agent']||''),req.headers['user-agent']||'',now,now);
      touchPresence.run(name,Date.now());
      res.setHeader('Set-Cookie',[cookie('session',activeToken,sessionCookieAge),cookie('device',deviceToken,deviceCookieAge)]);
      return reply({name,deviceToken});
    }
    if(!me)return reply({error:'Войдите в аккаунт',sessionRequired:true},401);
    assignBootstrapOwners();
    moderation.checkLogin(me);
    const authNow=Date.now();
    const renew=session.expires-authNow<sessionLifetime*0.75;
    if(renew)db.prepare('UPDATE sessions SET expires=? WHERE token=?').run(authNow+sessionLifetime,token);
    const cookies=[];
    if(renew||token!==sessionCookie){
      const seconds=renew?sessionCookieAge:Math.max(1,Math.ceil((session.expires-authNow)/1000));
      cookies.push(cookie('session',token,seconds));
    }
    const detail=db.prepare(`INSERT INTO device_details(device,label,user_agent,created,last_seen) VALUES(?,?,?,?,?)
      ON CONFLICT(device) DO UPDATE SET label=excluded.label,user_agent=excluded.user_agent,last_seen=excluded.last_seen
      WHERE excluded.last_seen-device_details.last_seen>=60000`).run(device,deviceLabel(req.headers['user-agent']||''),req.headers['user-agent']||'',authNow,authNow);
    if(renew||device!==deviceCookie||detail.changes)cookies.push(cookie('device',device,deviceCookieAge));
    if(cookies.length)res.setHeader('Set-Cookie',cookies);
    if(!post&&p==='/api/sessions'){
      const rows=db.prepare(`SELECT d.device,s.expires FROM device_sessions d JOIN sessions s ON s.token=d.token
        WHERE s.name=? AND s.expires>? ORDER BY s.expires DESC`).all(me,authNow);
      const seen=new Set();
      const sessions=rows.filter(row=>{if(seen.has(row.device))return false;seen.add(row.device);return true;}).map(row=>{
        const detail=db.prepare('SELECT label,created,last_seen FROM device_details WHERE device=?').get(row.device);
        return {id:deviceRef(row.device),label:detail?.label||'Устройство',created:detail?.created||0,lastSeen:detail?.last_seen||0,current:row.device===device};
      });
      return reply({currentId:device?deviceRef(device):null,sessions});
    }
    if(post&&p==='/api/sessions/revoke'){
      const body=await json(req);
      if(body.allOther===true){db.prepare(`DELETE FROM sessions WHERE name=? AND token IN
        (SELECT d.token FROM device_sessions d WHERE d.device<>?)`).run(me,device||'');}
      else if(typeof body.id==='string'&&/^[a-f0-9]{64}$/.test(body.id)){
        const target=db.prepare('SELECT device FROM device_details').all().find(row=>deviceRef(row.device)===body.id)?.device;
        if(!target)fail(404,'Устройство не найдено');
        if(target===device)fail(400,'Нельзя завершить текущий сеанс');
        db.prepare(`DELETE FROM sessions WHERE name=? AND token IN
          (SELECT token FROM device_sessions WHERE device=?)`).run(me,target);
      }else fail(400,'Укажите устройство или allOther');
      db.prepare('DELETE FROM device_sessions WHERE token NOT IN (SELECT token FROM sessions)').run();
      return reply({});
    }
    if(!post&&p==='/api/accounts')return reply({accounts:(device?deviceAccounts(device):[me]).map(publicProfile)});
    if(post&&p==='/api/switch'){
      const {name}=await json(req);
      const target=device&&typeof name==='string'&&db.prepare(`SELECT s.token FROM device_sessions d JOIN sessions s ON s.token=d.token
        WHERE d.device=? AND s.name=? AND s.expires>?`).get(device,name,Date.now());
      if(!target)fail(404,'Аккаунт не найден на этом устройстве');
      clearActivity(me,token);
      db.prepare('UPDATE sessions SET expires=? WHERE token=?').run(Date.now()+sessionLifetime,target.token);
      touchPresence.run(name,Date.now());
      res.setHeader('Set-Cookie',[cookie('session',target.token,sessionCookieAge),cookie('device',device,deviceCookieAge)]);
      return reply({name});
    }
    if(post&&p==='/api/logout'){
      clearActivity(me,token);
      db.prepare('DELETE FROM sessions WHERE token=?').run(token);
      db.prepare('DELETE FROM device_sessions WHERE token=?').run(token);
      const next=device&&db.prepare(`SELECT s.token FROM device_sessions d JOIN sessions s ON s.token=d.token
        WHERE d.device=? AND s.expires>? LIMIT 1`).get(device,Date.now());
      res.setHeader('Set-Cookie',[cookie('session',next?.token||'',next?sessionCookieAge:0),cookie('device',device||'',next?deviceCookieAge:0)]);return reply({clearDevice:!next});
    }
    if(p==='/api/moderation')return await moderation.route(req,url,me,reply);
    if(p==='/api/discovery')return await discovery.route(req,me,reply,()=>moderation.check(me,'discovery'));
    if(p==='/api/bots'){moderation.check(me,'bots');return await botApi.manage(req,me,reply);}
    if(!post&&p==='/api/call-config')return reply({iceServers:iceServers(me)});
    if(p==='/api/video-calls'&&(req.method==='GET'||post)){
      if(!post){
        const id=url.searchParams.get('id'), joinId=url.searchParams.get('join');
        const chat=url.searchParams.get('chat');
        sweepVideoCalls(Date.now());
        if(id){
          const call=videoCalls.get(id);
          if(!call||!videoAllowed(call,me))return reply({call:null});
          const self=call.joined.get(me);
          if(!self||self.id!==joinId)return reply({call:null});
          const ack=Number(url.searchParams.get('ack'));
          if(Number.isSafeInteger(ack)&&ack>0)self.signals=self.signals.filter(signal=>signal.seq>ack);
          self.seen=Date.now();
          return reply({call:videoCallView(call,me,true)});
        }
        const available=[...videoCalls.values()].filter(call=>videoAllowed(call,me));
        const active=available.find(call=>!call.group&&!call.joined.has(me));
        const selected=available.find(call=>call.group?call.chat===chat:call.people.includes(chat));
        return reply({incoming:videoCallView(active,me),available:videoCallView(selected,me)});
      }
      const {action,id,chat,key,joinId,to,signal,camera,screen,mic}=await json(req,35000);
      const now=Date.now();
      sweepVideoCalls(now);
      let call=videoCalls.get(id);
      if(action==='join'){
        if(!keyId(key)||!db.prepare('SELECT 1 FROM device_keys WHERE id=? AND name=?').get(key,me))
          fail(400,'Ключ этого устройства ещё не зарегистрирован');
        if(id&&(!call||!videoAllowed(call,me)))fail(404,'Звонок завершён');
        moderation.check(me,(call?.group||isGroup(chat))?'group_calls':'private_calls');
        if(!call){
          pair(me,chat);
          if(botApi.find(chat))fail(400,'Звонки с ботами недоступны');
          if(!isGroup(chat))moderation.check(chat,'private_calls');
          if(!isGroup(chat))requireUnblocked(me,chat);
          const group=isGroup(chat);
          call=[...videoCalls.values()].find(entry=>group?entry.group&&entry.chat===chat:
            !entry.group&&entry.people.includes(me)&&entry.people.includes(chat));
          if(!call){
            if(videoCalls.size>=64)fail(429,'Слишком много звонков. Попробуйте позже.');
            if(!group&&[...videoCalls.values()].some(entry=>entry.joined.has(chat)||!entry.group&&entry.people.includes(chat)))
              fail(409,'Один из участников уже занят звонком');
            call={id:randomBytes(16).toString('hex'),group,chat,people:group?[]:[me,chat],
              title:group?db.prepare('SELECT title FROM groups_chat WHERE id=?').get(Number(chat.slice(1)))?.title:null,
              joined:new Map(),created:now,sequence:0};
          }
        }
        if(call.joined.has(me)||[...videoCalls.values()].some(entry=>entry.joined.has(me)))
          fail(409,'Звонок уже открыт на другом устройстве');
        if(call.joined.size>=videoCallLimit)fail(409,'В звонке уже шесть участников');
        call.joined.set(me,{account:me,key,id:randomBytes(16).toString('hex'),seen:now,mic:true,camera:false,screen:false,signals:[]});
        videoCalls.set(call.id,call);
        return reply({call:videoCallView(call,me)});
      }
      if(!call||!videoAllowed(call,me))fail(404,'Звонок завершён');
      const self=call.joined.get(me);
      if(action==='decline'&&!call.group&&!self){
        videoCalls.delete(call.id);
        return reply({});
      }
      if(!self||self.id!==joinId)fail(404,'Звонок завершён');
      self.seen=now;
      if(action==='leave'){removeVideoParticipant(call,me);return reply({});}
      if(action==='media'){
        if([camera,screen,mic].some(value=>typeof value!=='boolean'))fail(400,'Некорректное состояние звонка');
        Object.assign(self,{camera,screen,mic});
        return reply({});
      }
      if(action==='signal'){
        const target=[...call.joined.values()].find(entry=>entry.id===to&&entry!==self&&videoAllowed(call,entry.account));
        if(!target)fail(404,'Участник вышел из звонка');
        if(!validEnvelope(signal,32000))fail(400,'Некорректный сигнал звонка');
        if(target.signals.length>=16)fail(429,'Подождите подключения участника');
        target.signals.push({seq:++call.sequence,from:self.id,signal});
        return reply({});
      }
      fail(400,'Неизвестное действие звонка');
    }
    if(p==='/api/calls'){
      const now=Date.now();
      sweepCalls(now);
      if(req.method==='GET'){
        const id=url.searchParams.get('id');
        const call=callFor(me,id);
        if(call?.phase==='active')call[call.caller===me?'callerSeen':'calleeSeen']=now;
        return reply({call:call||null});
      }
      if(post){
        const {action,id,peer,signal}=await json(req,86000);
        if(action==='start'){
          if(typeof peer!=='string'||isGroup(peer))fail(400,'Звонки доступны в личных диалогах');
          pair(me,peer);
          if(botApi.find(peer))fail(400,'Звонки с ботами недоступны');
          moderation.check(me,'private_calls');moderation.check(peer,'private_calls');
          requireUnblocked(me,peer);
          if(!validEnvelope(signal,82000))fail(400,'Некорректный сигнал звонка');
          if(calls.size>=1000||callFor(me)||callFor(peer))fail(409,'Один из участников уже занят звонком');
          const call={id:randomBytes(16).toString('hex'),caller:me,callee:peer,callerNick:identity(me).nickname,calleeNick:identity(peer).nickname,phase:'ringing',offer:signal,expires:now+60000};
          calls.set(call.id,call);
          return reply({call});
        }
        if(typeof id!=='string'||!id)fail(400,'Звонок не указан');
        const call=callFor(me,id);
        if(!call)fail(404,'Звонок завершён');
        if(action==='accept'&&call.callee===me&&call.phase==='ringing'){
          if(!validEnvelope(signal,82000))fail(400,'Некорректный сигнал звонка');
          call.phase='active';call.answer=signal;call.callerSeen=now;call.calleeSeen=now;call.expires=now+4*3600000;
          return reply({call});
        }
        if(action==='end'){
          call.phase='ended';call.expires=now+30000;delete call.offer;delete call.answer;
          return reply({});
        }
        fail(409,'Звонок уже изменился');
      }
    }
    if(post&&p==='/api/device-key'){
      const {x,y}=await json(req);
      const coord=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value);
      if(!coord(x)||!coord(y))fail(400,'Недействительный открытый ключ');
      const id=digest(JSON.stringify([me,x,y])), publicKey=JSON.stringify({crv:'P-256',kty:'EC',x,y});
      if(!db.prepare('SELECT 1 FROM device_keys WHERE id=?').get(id)){
        if(db.prepare('SELECT COUNT(*) AS n FROM device_keys WHERE name=?').get(me).n>=8)fail(409,'Достигнут лимит ключей устройств');
        db.prepare('INSERT INTO device_keys VALUES(?,?,?)').run(id,me,publicKey);
      }
      return reply({id});
    }
    if(post&&p==='/api/groups'){
      moderation.check(me,'groups');
      const {title,members}=await json(req);
      const label=typeof title==='string'?title.trim():'';
      if(!label||label.length>60||!Array.isArray(members)||members.length>30)fail(400,'Введите название и выберите до 30 участников');
      const names=[...new Set(members)];
      if(!names.length)fail(400,'Выберите хотя бы одного участника');
      for(const name of names){
        pair(me,name);
        if(botApi.find(name))fail(400,'Ботов можно добавить через меню «Боты группы» после создания группы');
      }
      if(names.some(isGroup))fail(400,'Выберите пользователей для группы');
      const count=db.prepare('SELECT COUNT(*) AS n FROM groups_chat WHERE owner=?').get(me).n;
      if(count>=25)fail(413,'Можно создать до 25 групп');
      db.exec('BEGIN');
      let room;
      try{
        const result=db.prepare('INSERT INTO groups_chat(title,owner) VALUES(?,?)').run(label,me);
        room=roomFor(result.lastInsertRowid);
        const insert=db.prepare('INSERT INTO group_members VALUES(?,?)');
        for(const name of [me,...names])insert.run(room,name);
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return reply({room});
    }
    if(!post&&p==='/api/search'){
      moderation.check(me,'search');
      const term=(url.searchParams.get('username')||'').trim().replace(/^@/,'')
        .replace(/[^-_a-zA-Z0-9а-яА-ЯёЁ]/g,'').slice(0,24);
      if(term.length<2)return reply({person:null,people:[]});
      const matches=db.prepare("SELECT account,username FROM identities WHERE account<>? AND username LIKE ? AND NOT EXISTS(SELECT 1 FROM moderation_deleted d WHERE d.account=identities.account) ORDER BY CASE WHEN username=? THEN 0 WHEN username LIKE ? THEN 1 ELSE 2 END,username LIMIT 8")
        .all(me,'%'+term+'%',term,term+'%');
      const people=matches.map(match=>{
        const person=publicProfile(match.account);
        if(person&&!knows(me,person.name))person.avatar=false;
        return person;
      });
      return reply({person:people.find(person=>person.username===term)||null,people});
    }
    if(post&&p==='/api/presence'){
      const {dnd}=await json(req);
      if(typeof dnd!=='boolean')fail(400,'Выберите статус');
      db.prepare(`INSERT INTO presence(account,seen,dnd) VALUES(?,?,?) ON CONFLICT(account)
        DO UPDATE SET seen=excluded.seen,dnd=excluded.dnd`).run(me,Date.now(),Number(dnd));
      return reply({});
    }
    if(post&&p==='/api/desktop-activity'){
      const {name}=await json(req);
      if(name)moderation.check(me,'desktop');
      if(name===''){if(activities.get(me)?.token===token)activities.delete(me);return reply({});}
      if(!activityNames.has(name))fail(400,'Неизвестная активность');
      const now=Date.now();
      for(const [account,entry] of activities)if(entry.expires<=now)activities.delete(account);
      activities.set(me,{name,token,expires:now+activityLifetime});
      return reply({});
    }
    if(p==='/api/mobile-activity'){
      if(!post){
        const current=mobileActivities.get(me);
        return reply({name:current?.expires>Date.now()?current.name:'',expires:current?.expires||0});
      }
      const {name}=await json(req);
      if(name===''){mobileActivities.delete(me);return reply({name,expires:0});}
      moderation.check(me,'mobile');
      if(!activityNames.has(name))fail(400,'Неизвестная активность');
      const now=Date.now(), expires=now+3600000;
      for(const [account,entry] of mobileActivities)if(entry.expires<=now)mobileActivities.delete(account);
      mobileActivities.set(me,{name,token,expires});
      return reply({name,expires});
    }
    if(!post&&p==='/api/profile'){
      const target=url.searchParams.get('name')||me;
      const person=!moderation.isRemoved(target)&&knows(me,target)&&publicProfile(target);
      if(!person)fail(404,'Профиль не найден');
      return reply({person:{...person,...presenceFor(target),activity:activityFor(me,target)},...(target===me?{usernameChangeAt:identity(me).changed+renamePeriod}:{})});
    }
    if(post&&p==='/api/contact'){
      const {username}=await json(req);
      const match=typeof username==='string'&&db.prepare('SELECT account FROM identities WHERE username=?').get(username);
      if(!match||match.account===me||moderation.isRemoved(match.account))fail(404,'Аккаунт не найден');
      if(!hasDirectContact(me,match.account))moderation.check(me,'contacts');
      db.prepare('INSERT OR IGNORE INTO contacts VALUES(?,?)').run(me,match.account);
      db.prepare('UPDATE chat_settings SET deleted=0 WHERE owner=? AND peer=?').run(me,match.account);
      return reply({person:{...publicProfile(match.account),...presenceFor(match.account)}});
    }
    if(post&&p==='/api/profile'){
      moderation.check(me,'profile');
      const {username,nickname,bio}=await json(req), now=Date.now();
      const display=typeof nickname==='string'?nickname.trim():'';
      if(!validUsername(username)||!display||display.length>48||/[\x00-\x1f\x7f]/.test(display))fail(400,'Имя пользователя: 3–24 символа. Ник: 1–48 символов.');
      if(bio!==undefined&&(typeof bio!=='string'||bio.length>160||/[\x00-\x09\x0b-\x1f\x7f]/.test(bio)))fail(400,'Описание может содержать до 160 символов.');
      const current=identity(me), changed=username!==current.username;
      if(changed&&isGlobalOwner(me))fail(403,'Владелец Unicorn Chat не может сменить имя пользователя');
      if(changed&&db.prepare('SELECT 1 FROM reserved_owner_names WHERE lower(username)=lower(?)').get(username))
        fail(403,'Это имя зарезервировано для владельца Unicorn Chat');
      if(changed&&current.changed&&now-current.changed<renamePeriod)
        fail(409,'Следующая смена имени пользователя доступна '+new Date(current.changed+renamePeriod).toISOString().slice(0,10));
      if(changed&&db.prepare(`SELECT 1 FROM identities i WHERE i.username=? OR
        (lower(i.username)=lower(?) AND EXISTS(SELECT 1 FROM unicorn_bots b WHERE b.account=i.account))`).get(username,username))fail(409,'Это имя пользователя уже занято');
      db.exec('BEGIN');
      try{
        db.prepare('UPDATE identities SET username=?,nickname=?,changed=? WHERE account=?').run(username,display,changed?now:current.changed,me);
        if(bio!==undefined)db.prepare('INSERT INTO profile_bios VALUES(?,?) ON CONFLICT(account) DO UPDATE SET bio=excluded.bio').run(me,bio.trim());
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return reply({person:publicProfile(me),usernameChangeAt:(changed?now:current.changed)+renamePeriod});
    }
    if(post&&p==='/api/dialog-action'){
      const {action,peer:target,value}=await json(req);
      pair(me,target);
      const group=isGroup(target);
      const setting=chatSetting(me,target);
      if(action==='delete-group'||action==='clear-all')moderation.check(me,'delete_messages');
      if(action==='leave'||action==='delete-group'){
        if(!group)fail(400,'Выберите группу');
        const room=db.prepare('SELECT owner,parent_room FROM groups_chat WHERE id=?').get(Number(target.slice(1)));
        if(!room)fail(404,'Группа не найдена');
        if(action==='delete-group'&&room.owner!==me)fail(403,'Удалить группу может только её создатель');
        const rooms=[target,...db.prepare('SELECT id FROM groups_chat WHERE parent_room=?').all(target).map(row=>roomFor(row.id))];
        db.exec('BEGIN');
        try{
          for(const current of rooms.reverse()){
            if(action==='delete-group'){removeRoom(current);continue;}
            db.prepare('DELETE FROM group_members WHERE room=? AND name=?').run(current,me);
            db.prepare('DELETE FROM chat_reads WHERE peer=? AND account=?').run(current,me);
            db.prepare('DELETE FROM chat_settings WHERE peer=? AND owner=?').run(current,me);
            db.prepare('DELETE FROM group_key_shares WHERE message IN (SELECT id FROM messages WHERE recipient=?) AND recipient IN (SELECT id FROM device_keys WHERE name=?)').run(current,me);
            const next=db.prepare('SELECT name FROM group_members WHERE room=? ORDER BY rowid LIMIT 1').get(current);
            if(!next)removeRoom(current);
            else db.prepare('UPDATE groups_chat SET owner=? WHERE id=? AND owner=?').run(next.name,Number(current.slice(1)),me);
          }
          db.exec('COMMIT');
        }catch(error){db.exec('ROLLBACK');throw error;}
        return reply({removed:rooms});
      }
      if(group&&['block','mute','unread','delete'].includes(action))fail(400,'Действие доступно в личных чатах');
      const set=(field,next)=>db.prepare(`INSERT INTO chat_settings(owner,peer,${field}) VALUES(?,?,?)
        ON CONFLICT(owner,peer) DO UPDATE SET ${field}=excluded.${field}`).run(me,target,next);
      if(action==='archive'||action==='unread'||action==='block'){
        if(typeof value!=='boolean')fail(400,'Выберите действие');
        const field={archive:'archived',unread:'unread',block:'blocked'}[action];
        set(field,Number(value));
        if(action==='block'&&value){
          for(const call of videoCalls.values())if(!call.group&&call.people.includes(me)&&call.people.includes(target))videoCalls.delete(call.id);
          for(const call of calls.values())if([call.caller,call.callee].includes(me)&&[call.caller,call.callee].includes(target))calls.delete(call.id);
        }
      }else if(action==='mute'){
        if(![0,3600,28800,172800,-1].includes(value))fail(400,'Выберите срок');
        set('muted',value===-1?Number.MAX_SAFE_INTEGER:value?Date.now()+value*1000:0);
      }else if(action==='folder'){
        if(typeof value!=='string'||value.trim().length>48||/[\u0000-\u001f]/.test(value))fail(400,'Название папки должно быть не длиннее 48 символов');
        set('folder',value.trim());
      }else if(action==='clear-all'){
        if(group&&!db.prepare('SELECT 1 FROM groups_chat WHERE id=? AND owner=?').get(Number(target.slice(1)),me))
          fail(403,'Только создатель может очистить историю у всех');
        db.exec('BEGIN');
        try{
          if(group){
            removeMessages('recipient=?',[target]);
            db.prepare('UPDATE chat_settings SET unread=0 WHERE peer=?').run(target);
          }else{
            removeMessages('(sender=? AND recipient=?) OR (sender=? AND recipient=?)',[me,target,target,me]);
            db.prepare('UPDATE chat_settings SET unread=0 WHERE (owner=? AND peer=?) OR (owner=? AND peer=?)').run(me,target,target,me);
            const keep=db.prepare('INSERT OR IGNORE INTO contacts VALUES(?,?)');
            if(!chatSetting(me,target)?.deleted)keep.run(me,target);
            if(!chatSetting(target,me)?.deleted)keep.run(target,me);
          }
          db.exec('COMMIT');
        }catch(error){db.exec('ROLLBACK');throw error;}
      }else if(action==='clear'||action==='delete'){
        const {id}=db.prepare('SELECT last AS id FROM message_id_sequence WHERE slot=1').get();
        db.prepare(`INSERT INTO chat_settings(owner,peer,cleared,deleted,unread) VALUES(?,?,?,?,0)
          ON CONFLICT(owner,peer) DO UPDATE SET cleared=excluded.cleared,deleted=excluded.deleted,unread=0`)
          .run(me,target,id,Number(action==='delete'));
        if(action==='delete')db.prepare('DELETE FROM contacts WHERE owner=? AND target=?').run(me,target);
      }else fail(400,'Неизвестное действие');
      return reply({settings:chatSetting(me,target)||setting||null});
    }
    if(!post&&p==='/api/people'){
      const now=Date.now();
      if(url.searchParams.get('active')!=='0')touchPresence.run(me,now);
      const people=db.prepare(`WITH visible(name) AS (
        SELECT target FROM contacts WHERE owner=? UNION
        SELECT recipient FROM messages WHERE sender=? UNION
        SELECT sender FROM messages WHERE recipient=?
      )
      SELECT i.account AS name,i.nickname,p.avatar IS NOT NULL AS avatar,EXISTS(SELECT 1 FROM global_owners o WHERE o.account=i.account) AS isOwner,COALESCE(ap.seen,0) AS lastSeen,COALESCE(ap.dnd,0) AS dnd,
        (SELECT MAX(m.id) FROM messages m WHERE (m.sender=i.account AND m.recipient=?) OR (m.sender=? AND m.recipient=i.account)) AS latest,
        (SELECT COUNT(*) FROM messages m WHERE m.sender=i.account AND m.recipient=? AND m.id>MAX(COALESCE(r.cursor,0),COALESCE(s.cleared,0))) AS unread
      FROM visible v JOIN identities i ON i.account=v.name LEFT JOIN profiles p ON p.name=i.account
      LEFT JOIN presence ap ON ap.account=i.account
      LEFT JOIN chat_reads r ON r.account=? AND r.peer=i.account LEFT JOIN chat_settings s ON s.owner=? AND s.peer=i.account WHERE i.account<>?`).all(me,me,me,me,me,me,me,me,me);
      const rooms=db.prepare(`SELECT gm.room AS name,g.title,g.owner,g.parent_room AS parent,1 AS isGroup,
        (SELECT MAX(m.id) FROM messages m WHERE m.recipient=gm.room) AS latest,
        (SELECT COUNT(*) FROM messages m WHERE m.recipient=gm.room AND m.sender<>? AND m.id>MAX(COALESCE(r.cursor,0),COALESCE(s.cleared,0))) AS unread
        FROM group_members gm JOIN groups_chat g ON gm.room='#'||g.id
        LEFT JOIN chat_reads r ON r.account=? AND r.peer=gm.room LEFT JOIN chat_settings s ON s.owner=gm.name AND s.peer=gm.room WHERE gm.name=?`).all(me,me,me);
      const mine=profile(me);
      return reply({me,self:{...publicProfile(me),...presenceFor(me),isOwner:isGlobalOwner(me),canModerate:moderation.rights(me).length>0},now,people:[...people,...rooms].map(person=>{
        if(!person.isGroup){
          if(moderation.isRemoved(person.name))return null;
          person.activity=activityFor(me,person.name);
          person.isBot=!!botApi.find(person.name);
        }
        const settings=chatSetting(me,person.name);
        if(!settings)return person;
        const {cleared,deleted,muted,archived,unread,folder,blocked}=settings;
        const latest=person.latest>cleared?person.latest:0;
        if(deleted&&!latest)return null;
        return {...person,latest,unread:latest?person.unread:0,archived,manualUnread:unread,muted,folder,blocked,cleared};
      }).filter(Boolean).sort((a,b)=>(b.latest||0)-(a.latest||0)||a.name.localeCompare(b.name)),avatar:!!mine?.avatar,factor:emailFactor(me)?'email':mine?.secret?'totp':'off',mailAvailable,deviceToken:device||null});
    }
    if(!post&&p==='/api/avatar'){
      const target=url.searchParams.get('name');
      const image=target&&!moderation.isRemoved(target)&&knows(me,target)&&db.prepare('SELECT avatar,mime FROM profiles WHERE name=?').get(target);
      if(!image?.avatar)fail(404,'Аватар отсутствует');
      res.writeHead(200,{'Content-Type':image.mime});return res.end(image.avatar);
    }
    if(post&&p==='/api/avatar'){
      moderation.check(me,'avatar');
      const file=await body(req,1024*1024), mime=file.length?avatarType(file):null;
      db.prepare(`INSERT INTO profiles(name,avatar,mime) VALUES(?,?,?) ON CONFLICT(name)
        DO UPDATE SET avatar=excluded.avatar,mime=excluded.mime`).run(me,file.length?file:null,mime);
      return reply({});
    }
    if(post&&p==='/api/security'){
      const {action,password,code,address,emailCode}=await json(req);
      const user=db.prepare('SELECT salt,hash FROM users WHERE name=?').get(me);
      if(!checkFactorAttempt(me,'password',()=>typeof password==='string'&&password.length<=128
        &&timingSafeEqual(scryptSync(password,user.salt,64),user.hash)))fail(403,'Неверный пароль');
      const settings=profile(me), email=emailFactor(me);
      if(action==='totp-send-email'&&email){
        await sendCode(me,'totp-migration',email);return reply({});
      }
      if(['totp-start','totp-enable','totp-disable','totp-recovery'].includes(action))
        return reply(authenticatorSettings(me,token,{action,code,emailCode},settings,email));
      if((action==='send-enable'||action==='enable')&&!email){
        const target=typeof address==='string'?address.trim().toLowerCase():'';
        if(target.length>254||!/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(target))fail(400,'Введите корректный email');
        if(action==='send-enable'){
          await sendCode(me,'enable',target);return reply({});
        }
        db.exec('BEGIN');
        try{
          if(!verifyEmailCode(me,'enable',target,settings?.secret?emailCode:emailCode||code,{consume:false})){
            db.exec('COMMIT');
            fail(400,'Код из письма неверный или истёк');
          }
          if(settings?.secret&&!checkFactorAttempt(me,'totp',()=>secondFactor(me,settings,code))){
            db.exec('COMMIT');
            fail(400,'Неверный или уже использованный код');
          }
          db.prepare('INSERT INTO email_factors VALUES(?,?)').run(me,target);
          db.prepare('UPDATE profiles SET secret=NULL,pending=NULL,last_step=NULL,recovery=NULL WHERE name=?').run(me);
          db.prepare('DELETE FROM authenticator_setup WHERE name=?').run(me);
          db.prepare('DELETE FROM email_codes WHERE name=?').run(me);
          revokeFactorSessions(me,token);
          db.exec('COMMIT');
        }catch(error){if(db.isTransaction)db.exec('ROLLBACK');throw error;}
        return reply({factor:'email'});
      }
      if(email&&(action==='send-disable'||action==='disable')){
        if(action==='send-disable'){await sendCode(me,'disable',email);return reply({});}
        db.exec('BEGIN');
        try{
          if(!verifyEmailCode(me,'disable',email,code)){
            db.exec('COMMIT');
            fail(400,'Код из письма неверный или истёк');
          }
          db.prepare('DELETE FROM email_factors WHERE name=?').run(me);
          db.prepare('DELETE FROM email_codes WHERE name=?').run(me);
          revokeFactorSessions(me,token);
          db.exec('COMMIT');
        }catch(error){if(db.isTransaction)db.exec('ROLLBACK');throw error;}
        return reply({factor:'off'});
      }
      fail(409,'Обновите настройки и попробуйте снова');
    }
    if(!post&&p==='/api/inbox'){
      const after=url.searchParams.get('after');
      const inbox=`m.sender<>? AND (m.recipient=? OR m.recipient IN (SELECT room FROM group_members WHERE name=?))
        AND NOT EXISTS(SELECT 1 FROM chat_settings s WHERE s.owner=?
          AND s.peer=CASE WHEN substr(m.recipient,1,1)='#' THEN m.recipient ELSE m.sender END
          AND s.cleared>=m.id)`;
      if(after===null)return reply({cursor:db.prepare('SELECT COALESCE(MAX(m.id),0) AS id FROM messages m WHERE '+inbox).get(me,me,me,me).id});
      const cursor=Number(after);
      if(!Number.isSafeInteger(cursor)||cursor<0)fail(400,'Некорректный курсор');
      return reply({messages:db.prepare(`SELECT m.id,m.sender,m.recipient,(SELECT nickname FROM identities WHERE account=m.sender) AS senderNick,
        CASE WHEN m.body LIKE 'uc2:%' THEN m.body ELSE substr(m.body,1,120) END AS body,m.filename,
        (SELECT kind FROM encrypted_attachments WHERE message=m.id) AS encryptedAttachment,
        EXISTS(SELECT 1 FROM sticker_messages WHERE message=m.id) AS sticker
        FROM messages m WHERE ${inbox} AND m.id>? ORDER BY m.id LIMIT 30`).all(me,me,me,me,cursor)});
    }
    if(post&&p==='/api/pack-import'){
      moderation.check(me,'pack_import');
      const input=await json(req,Math.ceil(stickerImportBytes/3)*4+12000);
      let title, files, converted=0, skipped=0;
      if(typeof input.link==='string'){
        const name=telegramPackName(input.link);
        if(!name)fail(400,'Вставьте ссылку t.me/addstickers/…');
        ({title,files,converted,skipped}=await telegramStickers(name,me,fail));
      }else{
        title=typeof input.title==='string'?input.title.trim():'';
        if(!title||title.length>48)fail(400,'Введите название до 48 символов');
        if(!Array.isArray(input.files)||!input.files.length||input.files.length>stickerImportLimit)fail(400,'Выберите от 1 до 120 стикеров');
        files=input.files.map(value=>{
          if(typeof value!=='string'||value.length>Math.ceil(stickerFileLimit/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))
            fail(400,'Допустимы PNG, JPEG, WebP, GIF и WebM до 512 КБ');
          return Buffer.from(value,'base64');
        });
      }
      if(!files.length)fail(400,'В паке нет изображений, которые можно импортировать');
      if(files.some(file=>!file.length||file.length>stickerFileLimit)||files.reduce((sum,file)=>sum+file.length,0)>stickerImportBytes)
        fail(413,'Пак превышает 20 МБ или содержит файл больше 512 КБ');
      const images=files.map(image=>({image,mime:stickerType(image)}));
      if(db.prepare('SELECT COUNT(*) AS n FROM sticker_packs WHERE owner=?').get(me).n>=10)fail(413,'Можно создать до 10 паков');
      const id=randomBytes(16).toString('hex');
      db.exec('BEGIN');
      try{
        db.prepare('INSERT INTO sticker_packs VALUES(?,?,?)').run(id,me,title);
        const insert=db.prepare('INSERT INTO stickers(owner,image,mime) VALUES(?,?,?)');
        const attach=db.prepare('INSERT INTO sticker_pack_items VALUES(?,?)');
        for(const {image,mime} of images.reverse())attach.run(id,insert.run(me,image,mime).lastInsertRowid);
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return reply({id,title,count:images.length,converted,skipped});
    }
    if(!post&&p==='/api/pack-preview'){
      const id=url.searchParams.get('id');
      const pack=packId(id)&&db.prepare('SELECT id,title,owner FROM sticker_packs WHERE id=?').get(id);
      if(!pack)fail(404,'Стикерпак не найден');
      const stickers=db.prepare('SELECT p.sticker AS id,s.mime FROM sticker_pack_items p JOIN stickers s ON s.id=p.sticker WHERE p.pack=? ORDER BY p.sticker DESC').all(id);
      return reply({id,title:pack.title,own:pack.owner===me,saved:!!accessiblePack(me,id),stickers});
    }
    if(!post&&p==='/api/pack-preview-image'){
      const pack=url.searchParams.get('pack'), id=Number(url.searchParams.get('id'));
      const image=packId(pack)&&Number.isSafeInteger(id)&&db.prepare(
        'SELECT s.image,s.mime FROM stickers s JOIN sticker_pack_items p ON p.sticker=s.id WHERE p.pack=? AND p.sticker=?'
      ).get(pack,id);
      if(!image)fail(404,'Стикер не найден');
      res.writeHead(200,{'Content-Type':image.mime});return res.end(image.image);
    }
    if(post&&p==='/api/pack-remove'){
      const {id}=await json(req);
      const pack=packId(id)&&accessiblePack(me,id);
      if(!pack)fail(404,'Стикерпак не найден');
      if(pack.own)moderation.check(me,'packs');
      if(!pack.own){
        db.prepare('DELETE FROM saved_sticker_packs WHERE account=? AND pack=?').run(me,id);
        return reply({});
      }
      db.exec('BEGIN');
      try{
        db.prepare('DELETE FROM stickers WHERE owner=? AND id IN (SELECT sticker FROM sticker_pack_items WHERE pack=?)').run(me,id);
        db.prepare('DELETE FROM sticker_pack_items WHERE pack=?').run(id);
        db.prepare('DELETE FROM saved_sticker_packs WHERE pack=?').run(id);
        db.prepare('DELETE FROM sticker_packs WHERE id=? AND owner=?').run(id,me);
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return reply({});
    }
    if(!post&&p==='/api/packs'){
      const packs=db.prepare(`SELECT p.id,p.title,p.owner=? AS own FROM sticker_packs p WHERE p.owner=?
        OR EXISTS(SELECT 1 FROM saved_sticker_packs s WHERE s.pack=p.id AND s.account=?)
        ORDER BY own DESC,p.title`).all(me,me,me);
      return reply({packs,telegramImportAvailable});
    }
    if(post&&p==='/api/packs'){
      moderation.check(me,'packs');
      const {title}=await json(req);
      const label=typeof title==='string'?title.trim():'';
      if(!label||label.length>48)fail(400,'Введите название до 48 символов');
      if(db.prepare('SELECT COUNT(*) AS n FROM sticker_packs WHERE owner=?').get(me).n>=10)fail(413,'Можно создать до 10 паков');
      const id=randomBytes(16).toString('hex');
      db.prepare('INSERT INTO sticker_packs VALUES(?,?,?)').run(id,me,label);
      return reply({id,title:label});
    }
    if(post&&p==='/api/pack-save'){
      moderation.check(me,'pack_save');
      const {code}=await json(req);
      const id=typeof code==='string'?code.trim().replace(/^stick:/,''):'';
      const pack=packId(id)&&db.prepare('SELECT id,title,owner FROM sticker_packs WHERE id=?').get(id);
      if(!pack)fail(404,'Стикерпак не найден');
      if(pack.owner!==me&&!accessiblePack(me,id)){
        if(db.prepare('SELECT COUNT(*) AS n FROM saved_sticker_packs WHERE account=?').get(me).n>=50)fail(413,'Можно сохранить до 50 паков');
        db.prepare('INSERT INTO saved_sticker_packs VALUES(?,?)').run(me,id);
      }
      return reply({title:pack.title,id});
    }
    if(!post&&p==='/api/stickers'){
      const pack=url.searchParams.get('pack');
      if(pack&&!accessiblePack(me,pack))fail(404,'Стикерпак не найден');
      const stickers=pack?db.prepare('SELECT p.sticker AS id,s.mime FROM sticker_pack_items p JOIN stickers s ON s.id=p.sticker WHERE p.pack=? ORDER BY p.sticker DESC').all(pack)
        :db.prepare('SELECT s.id,s.mime FROM stickers s WHERE s.owner=? AND NOT EXISTS(SELECT 1 FROM sticker_pack_items i WHERE i.sticker=s.id) ORDER BY s.id DESC').all(me);
      return reply({stickers});
    }
    if(post&&p==='/api/stickers'){
      moderation.check(me,'packs');
      const pack=url.searchParams.get('pack');
      if(!pack||!accessiblePack(me,pack)?.own)fail(403,'Создайте собственный пак в Stick');
      const file=await body(req,512*1024);
      if(db.prepare('SELECT COUNT(*) AS n FROM sticker_pack_items WHERE pack=?').get(pack).n>=32)fail(413,'В паке может быть до 32 стикеров');
      const mime=stickerType(file);
      db.exec('BEGIN');
      try{
        const result=db.prepare('INSERT INTO stickers(owner,image,mime) VALUES(?,?,?)').run(me,file,mime);
        db.prepare('INSERT INTO sticker_pack_items VALUES(?,?)').run(pack,result.lastInsertRowid);
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return reply({});
    }
    if(post&&p==='/api/sticker-remove'){
      moderation.check(me,'packs');
      const {id}=await json(req);
      if(!Number.isSafeInteger(id))fail(400,'Некорректный стикер');
      db.exec('BEGIN');
      try{
        db.prepare('DELETE FROM sticker_pack_items WHERE sticker IN (SELECT id FROM stickers WHERE id=? AND owner=?)').run(id,me);
        db.prepare('DELETE FROM stickers WHERE id=? AND owner=?').run(id,me);
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return reply({});
    }
    if(!post&&p==='/api/sticker-image'){
      const id=Number(url.searchParams.get('id'));
      const image=url.searchParams.has('message')
        ?db.prepare(`SELECT m.id,m.file AS image, s.mime,m.sender,m.recipient FROM messages m JOIN sticker_messages s ON s.message=m.id
          WHERE m.id=?`).get(id)
        :db.prepare(`SELECT s.image,s.mime FROM stickers s LEFT JOIN sticker_pack_items i ON i.sticker=s.id
          WHERE s.id=? AND (s.owner=? OR EXISTS(SELECT 1 FROM saved_sticker_packs p WHERE p.pack=i.pack AND p.account=?))`).get(id,me,me);
      if(!image||(url.searchParams.has('message')&&!canRead(image,me)))fail(404,'Стикер не найден');
      res.writeHead(200,{'Content-Type':image.mime});return res.end(image.image);
    }
    if(!post&&p.startsWith('/api/encrypted-file/')){
      const file=db.prepare(`SELECT m.id,m.file,m.sender,m.recipient FROM messages m
        JOIN encrypted_attachments e ON e.message=m.id WHERE m.id=?`).get(Number(p.split('/').pop()));
      if(!canRead(file,me))fail(404,'Файл не найден');
      res.writeHead(200,{'Content-Type':'application/octet-stream'});return res.end(file.file);
    }
    if(!post&&p.startsWith('/api/file/')){
      const file=db.prepare('SELECT id,filename,file,sender,recipient FROM messages WHERE id=? AND filename IS NOT NULL').get(Number(p.split('/').pop()));
      if(!canRead(file,me))fail(404,'Файл не найден');
      res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(file.filename)});
      return res.end(file.file);
    }
    if(!post&&p==='/api/message-link'){
      const id=Number(url.searchParams.get('id'));
      const message=Number.isSafeInteger(id)&&id>0&&db.prepare('SELECT id,sender,recipient FROM messages WHERE id=?').get(id);
      if(!canRead(message,me))fail(404,'Сообщение недоступно');
      return reply({peer:isGroup(message.recipient)||message.sender===me?message.recipient:message.sender});
    }
    const peer=url.searchParams.get('peer');
    pair(me,peer);
    const group=isGroup(peer);
    const chatKey=JSON.stringify(group?[peer]:[me,peer].sort());
    const inChat=group?'recipient=?':'((sender=? AND recipient=?) OR (sender=? AND recipient=?))';
    const chatArgs=group?[peer]:[me,peer,peer,me];
    const cutoff=chatSetting(me,peer)?.cleared||0;
    const bot=group?null:botApi.find(peer);
    if(p==='/api/group-bots'){
      if(!group)fail(404,'Группа не найдена');
      const room=db.prepare('SELECT parent_room FROM groups_chat WHERE id=?').get(Number(peer.slice(1)));
      if(!room)fail(404,'Группа не найдена');
      const canManage=isGroupOwner(me,room.parent_room||peer);
      if(post){
        if(!canManage)fail(403,'Только владелец группы может управлять ботами');
        const change=await json(req);
        if(!member(peer,me)||!isGroupOwner(me,room.parent_room||peer))fail(403,'Нет доступа к группе');
        botApi.manageGroup(peer,change);
      }
      return reply({bots:botApi.groupBots(peer),canManage});
    }
    if(post&&p==='/api/bot-send'){
      if(!bot)fail(400,'Выберите чат с ботом');
      moderation.check(me,'bot');
      const {text}=await json(req);
      touchPresence.run(me,Date.now());
      return reply(botApi.postUserMessage(me,peer,text));
    }
    if(bot&&(p==='/api/keys'||post&&['/api/send','/api/upload','/api/game','/api/edit-message'].includes(p)))
      fail(400,'В чате с ботом можно отправлять только текст');
    if(post&&!group&&['/api/send','/api/upload','/api/game','/api/react-message'].includes(p))requireUnblocked(me,peer);
    if(post&&!group&&['/api/send','/api/upload'].includes(p)&&!hasDirectContact(me,peer))moderation.check(me,'contacts');
    if(post&&(p==='/api/react-message'||p==='/api/pin-message')){
      moderation.check(me,p==='/api/react-message'?'reactions':'pins');
      const {id,emoji,pinned}=await json(req);
      if(!Number.isSafeInteger(id)||id<1)fail(400,'Некорректное сообщение');
      if(!db.prepare('SELECT 1 FROM messages WHERE id=? AND '+inChat).get(id,...chatArgs))
        fail(404,'Сообщение не найдено');
      if(p==='/api/react-message'){
        if(emoji===null)db.prepare('DELETE FROM message_reactions WHERE message=? AND account=?').run(id,me);
        else if(messageReactions.includes(emoji)){
          db.prepare(`INSERT INTO message_reactions VALUES(?,?,?) ON CONFLICT(message,account)
            DO UPDATE SET emoji=excluded.emoji`).run(id,me,emoji);
        }else fail(400,'Выберите реакцию');
      }else if(pinned===true){
        db.prepare(`INSERT INTO message_pins VALUES(?,?) ON CONFLICT(chat)
          DO UPDATE SET message=excluded.message`).run(chatKey,id);
      }else if(pinned===false){
        db.prepare('DELETE FROM message_pins WHERE chat=? AND message=?').run(chatKey,id);
      }else fail(400,'Укажите действие');
      return reply({});
    }
    if(post&&p==='/api/read'){
      touchPresence.run(me,Date.now());
      const {id}=await json(req);
      if(!Number.isSafeInteger(id)||id<1)fail(400,'Некорректное сообщение');
      const message=group?db.prepare('SELECT 1 FROM messages WHERE id=? AND recipient=?').get(id,peer)
        :db.prepare('SELECT 1 FROM messages WHERE id=? AND ((sender=? AND recipient=?) OR (sender=? AND recipient=?))')
          .get(id,me,peer,peer,me);
      if(!message)fail(404,'Сообщение не найдено');
      db.prepare(`INSERT INTO chat_reads VALUES(?,?,?) ON CONFLICT(account,peer)
        DO UPDATE SET cursor=MAX(chat_reads.cursor,excluded.cursor)`).run(me,peer,id);
      return reply({});
    }
    if(!post&&p==='/api/keys'){
      const users=group?db.prepare('SELECT name FROM group_members WHERE room=? ORDER BY name').all(peer).map(row=>row.name):[me,peer];
      const keys=db.prepare('SELECT id,name,public_key FROM device_keys WHERE name IN ('+users.map(()=>'?').join(',')+') ORDER BY id').all(...users);
      return reply({users,keys:keys.map(row=>({id:row.id,name:row.name,publicKey:JSON.parse(row.public_key)}))});
    }
    if(post&&p==='/api/group-topics'){
      moderation.check(me,'topics');
      const {parent,title}=await json(req);
      const label=typeof title==='string'?title.trim():'';
      const parentRoom=isGroup(parent)&&db.prepare('SELECT id FROM groups_chat WHERE id=?').get(Number(parent.slice(1)));
      if(!parentRoom||db.prepare('SELECT parent_room FROM groups_chat WHERE id=?').get(Number(parent.slice(1))).parent_room)
        fail(404,'Основная группа не найдена');
      if(!isGroupOwner(me,parent))fail(403,'Только владелец группы может управлять подчатами');
      if(!label||label.length>60)fail(400,'Введите название до 60 символов');
      const count=db.prepare('SELECT COUNT(*) AS n FROM groups_chat WHERE parent_room=?').get(parent).n;
      if(count>=25)fail(413,'В группе может быть до 25 подчатов');
      db.exec('BEGIN');
      let room;
      try{
        const result=db.prepare('INSERT INTO groups_chat(title,owner,parent_room) VALUES(?,?,?)')
          .run(label,db.prepare('SELECT owner FROM groups_chat WHERE id=?').get(Number(parent.slice(1))).owner,parent);
        room=roomFor(result.lastInsertRowid);
        db.prepare('INSERT INTO group_members(room,name) SELECT ?,name FROM group_members WHERE room=?').run(room,parent);
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return reply({room});
    }
    if(post&&p==='/api/group-topic-delete'){
      moderation.check(me,'topics');
      const topic=db.prepare('SELECT id,parent_room FROM groups_chat WHERE id=?').get(Number(peer.slice(1)));
      if(!topic?.parent_room||!isGroupOwner(me,topic.parent_room))fail(404,'Подчат не найден');
      const ids=db.prepare('SELECT id FROM messages WHERE recipient=?').all(peer).map(row=>row.id);
      db.exec('BEGIN');
      try{
        for(const id of ids){
          for(const table of ['group_key_shares','group_key_sets','message_edits','encrypted_attachments','sticker_messages','message_pins','message_reactions'])
            db.prepare('DELETE FROM '+table+' WHERE '+(table==='message_pins'?'message=?':'message=?')).run(id);
        }
        db.prepare('DELETE FROM messages WHERE recipient=?').run(peer);
        db.prepare('DELETE FROM chat_reads WHERE peer=?').run(peer);
        db.prepare('DELETE FROM group_members WHERE room=?').run(peer);
        db.prepare('DELETE FROM groups_chat WHERE id=?').run(topic.id);
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return reply({});
    }
    if(post&&p==='/api/group-share'&&group){
      const {id,source,boxes,revision=0}=await json(req,86000);
      if(!Number.isSafeInteger(id)||!keyId(source)||!Array.isArray(boxes)||boxes.length>248)fail(400,'Некорректные ключи');
      const original=db.prepare(`SELECT k.keys AS ids,COALESCE((SELECT edited FROM message_edits WHERE message=m.id),0) AS revision FROM group_key_sets k JOIN messages m ON m.id=k.message
        WHERE m.id=? AND m.recipient=?`).get(id,peer);
      if(original&&original.revision!==revision)fail(409,'Сообщение изменилось');
      const old=original&&JSON.parse(original.ids);
      if(!old?.includes(source)||!db.prepare('SELECT 1 FROM device_keys WHERE id=? AND name=?').get(source,me))fail(403,'Ключ сообщения недоступен');
      const eligible=new Set(db.prepare(`SELECT d.id FROM device_keys d JOIN group_members g ON g.name=d.name WHERE g.room=?`).all(peer).map(row=>row.id));
      for(const entry of boxes){
        if(!Array.isArray(entry)||entry.length!==3||!eligible.has(entry[0])||old.includes(entry[0])
          ||typeof entry[1]!=='string'||!/^[-_A-Za-z0-9]{16}$/.test(entry[1])
          ||typeof entry[2]!=='string'||!/^[-_A-Za-z0-9]{64}$/.test(entry[2]))fail(400,'Некорректный ключ устройства');
      }
      const insert=db.prepare('INSERT OR IGNORE INTO group_key_shares VALUES(?,?,?,?,?)');
      db.exec('BEGIN');
      try{
        for(const [target,nonce,box] of boxes)insert.run(id,target,source,nonce,box);
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return reply({});
    }
    if(!post&&(p==='/api/chat'||p==='/api/media')){
      const media=p==='/api/media';
      const fields='SELECT id,sender,body,filename,created,(SELECT nickname FROM identities WHERE account=messages.sender) AS senderNick,EXISTS(SELECT 1 FROM profiles p WHERE p.name=messages.sender AND p.avatar IS NOT NULL) AS senderAvatar,EXISTS(SELECT 1 FROM global_owners o WHERE o.account=messages.sender) AS senderOwner,(SELECT edited FROM message_edits WHERE message=messages.id) AS edited,(SELECT kind FROM encrypted_attachments WHERE message=messages.id) AS encryptedAttachment,EXISTS(SELECT 1 FROM sticker_messages WHERE message=messages.id) AS sticker FROM messages WHERE ';
      const order=' ORDER BY id DESC LIMIT 100';
      const before=Number(url.searchParams.get('before'))||Number.MAX_SAFE_INTEGER;
      const selection=" AND id<? AND (filename IS NOT NULL OR EXISTS(SELECT 1 FROM encrypted_attachments e WHERE e.message=messages.id AND e.kind<>'sticker')) ORDER BY id DESC LIMIT 25";
      const messages=media?db.prepare(fields+inChat+' AND id>?'+selection).all(...chatArgs,cutoff,before)
        :db.prepare(fields+inChat+' AND id>?'+order).all(...chatArgs,cutoff).reverse();
      const latest=messages.at(-1)?.id||0;
      const focus=Number(url.searchParams.get('message'));
      const pinned=db.prepare('SELECT message FROM message_pins WHERE chat=?').get(chatKey)?.message||null;
      for(const id of (media?[]:new Set([focus,pinned]))){
        if(!Number.isSafeInteger(id)||id<=cutoff||messages.some(message=>message.id===id))continue;
        const older=db.prepare(fields+'id=? AND '+inChat).get(id,...chatArgs);
        if(older)messages.push(older);
      }
      if(!media)messages.sort((a,b)=>a.id-b.id);
      if(!media&&messages.length){
        const byId=new Map(messages.map(message=>[message.id,message]));
        const rows=db.prepare(`SELECT message,emoji,COUNT(*) AS count,MAX(account=?) AS mine
          FROM message_reactions WHERE message IN (${messages.map(()=>'?').join(',')})
          GROUP BY message,emoji ORDER BY emoji`).all(me,...byId.keys());
        for(const {message,...reaction} of rows){
          const item=byId.get(message);
          (item.reactions??=[]).push(reaction);
        }
      }
      const readByPeer=group?0:(db.prepare('SELECT cursor FROM chat_reads WHERE account=? AND peer=?').get(peer,me)?.cursor||0);
      if(group){
        const device=url.searchParams.get('device');
        const own=keyId(device)&&db.prepare('SELECT 1 FROM device_keys WHERE id=? AND name=?').get(device,me);
        const initial=db.prepare('SELECT keys FROM group_key_sets WHERE message=?');
        const shares=db.prepare('SELECT recipient FROM group_key_shares WHERE message=?');
        const share=db.prepare(`SELECT s.recipient,s.nonce,s.box,d.public_key FROM group_key_shares s
          JOIN device_keys d ON d.id=s.source WHERE s.message=? AND s.recipient=?`);
        for(const message of messages){
          const stored=initial.get(message.id);
          if(!stored)continue;
          message.initialKeys=JSON.parse(stored.keys);
          message.sharedKeys=shares.all(message.id).map(row=>row.recipient);
          const found=own&&share.get(message.id,device);
          if(found)message.share={sender:JSON.parse(found.public_key),box:[found.recipient,found.nonce,found.box]};
        }
      }
      if(bot)for(const message of messages)message.botMessage=true;
      if(media)return reply({messages,next:messages.length===25?messages.at(-1).id:null});
      const game=group||bot?null:presentGame(currentGame(me,peer),me);
      return reply({messages,game,latest,pinned,readByPeer});
    }
    if(post&&p==='/api/send'){
      moderation.check(me,group?'group':'private');
      touchPresence.run(me,Date.now());
      const {text}=await json(req,86000);
      if(!validEnvelope(text,82000))fail(400,'Обновите клиент. Сообщения отправляются только с шифрованием');
      const ids=group?envelopeKeys(text):null;
      db.exec('BEGIN');
      try{
        const result=db.prepare('INSERT INTO messages(id,sender,recipient,body,created) VALUES((SELECT last+1 FROM message_id_sequence WHERE slot=1),?,?,?,?)').run(me,peer,text,Date.now());
        if(ids)db.prepare('INSERT INTO group_key_sets VALUES(?,?)').run(result.lastInsertRowid,JSON.stringify(ids));
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return reply({});
    }
    if(post&&p==='/api/upload'){
      touchPresence.run(me,Date.now());
      const kind=url.searchParams.get('kind');
      moderation.check(me,group?'group':'private');
      const uploadPermission={file:'files',pdf:'files',image:'photos',video:'videos',music:'music',voice:'voice',circle:'circles',sticker:'stickers'};
      if(Object.hasOwn(uploadPermission,kind))moderation.check(me,uploadPermission[kind]);
      if(!['file','sticker','voice','circle','image','music','pdf','video'].includes(kind))fail(400,'Обновите клиент. Вложения отправляются только с шифрованием');
      const file=await body(req,kind==='sticker'?1024*1024:kind==='voice'?7*1024*1024:['image','video'].includes(kind)?48*1024*1024:16*1024*1024);
      const encoded=file.toString('utf8');
      if(!validEnvelope(encoded,file.length))fail(400,'Некорректное зашифрованное вложение');
      const ids=group?envelopeKeys(encoded):null;
      const used=db.prepare('SELECT COALESCE(SUM(length(file)),0) AS size FROM messages WHERE sender=?').get(me).size;
      if(used+file.length>128*1024*1024)fail(413,'Хранилище аккаунта заполнено');
      db.exec('BEGIN');
      try{
        const result=db.prepare("INSERT INTO messages(id,sender,recipient,body,file,created) VALUES((SELECT last+1 FROM message_id_sequence WHERE slot=1),?,?,'',?,?)").run(me,peer,file,Date.now());
        db.prepare('INSERT INTO encrypted_attachments VALUES(?,?)').run(result.lastInsertRowid,kind);
        if(ids)db.prepare('INSERT INTO group_key_sets VALUES(?,?)').run(result.lastInsertRowid,JSON.stringify(ids));
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return reply({});
    }
    if(post&&p==='/api/game'){
      moderation.check(me,'games');
      if(group)fail(400,'Игра открывается в личном диалоге');
      const {action,kind,id,move}=await json(req);
      const game=currentGame(me,peer);
      if(action==='start'){
        if(!Object.hasOwn(gameKinds,kind))fail(400,'Выберите игру');
        if(game&&!game.result)fail(409,'Сначала завершите текущую игру');
        db.prepare('INSERT INTO minigames(a,b,kind,state,turn) VALUES(?,?,?,?,?)').run(me,peer,kind,JSON.stringify(initialGame(kind)),me);
      }else{
        if(!game||game.result||game.id!==id)fail(409,'Игра больше не активна');
        if(action==='end')db.prepare("UPDATE minigames SET result='!' WHERE id=?").run(game.id);
        else if(action==='move'){
          const updated=gameMove(game,JSON.parse(game.state),me,move);
          if(!updated)fail(400,'Этот ход недоступен');
          db.prepare('UPDATE minigames SET state=?,turn=?,result=? WHERE id=?').run(JSON.stringify(updated.state),updated.turn,updated.result,game.id);
        }else fail(400,'Выберите действие');
      }
      return reply({game:presentGame(currentGame(me,peer),me)});
    }
    if(post&&(p==='/api/edit-message'||p==='/api/delete-message')){
      moderation.check(me,p==='/api/edit-message'?'edit':'delete_messages');
      const {id,text,ids}=await json(req,86000);
      const edit=p==='/api/edit-message';
      const selected=edit||ids===undefined?[id]:ids;
      if(!Array.isArray(selected)||!selected.length||selected.length>102
        ||!selected.every(value=>Number.isSafeInteger(value)&&value>0))fail(400,'Сообщение не указано');
      const find=db.prepare('SELECT body,sender FROM messages WHERE id=? AND recipient=?');
      for(const value of new Set(selected)){
        const message=find.get(value,peer);
        if(!message||message.sender!==me&&!(group&&!edit&&isGlobalOwner(me)))
          fail(404,'Сообщение не найдено');
        if(edit&&(message.sender!==me||!message.body||!validEnvelope(text,82000)))
          fail(400,'Изменить можно только своё текстовое сообщение');
      }
      const keys=edit&&group?envelopeKeys(text):null;
      db.exec('BEGIN');
      try{
        if(!edit&&!group){
          // Keep the conversation reachable when its last direct message is deleted.
          const contact=db.prepare('INSERT OR IGNORE INTO contacts VALUES(?,?)');
          contact.run(me,peer);contact.run(peer,me);
        }
        for(const value of new Set(selected)){
          db.prepare('DELETE FROM group_key_shares WHERE message=?').run(value);
          db.prepare('DELETE FROM group_key_sets WHERE message=?').run(value);
          if(edit){
            db.prepare('UPDATE messages SET body=? WHERE id=?').run(text,value);
            const previous=db.prepare('SELECT edited FROM message_edits WHERE message=?').get(value)?.edited||0;
            db.prepare('INSERT OR REPLACE INTO message_edits VALUES(?,?)').run(value,Math.max(Date.now(),previous+1));
            if(keys)db.prepare('INSERT INTO group_key_sets VALUES(?,?)').run(value,JSON.stringify(keys));
          }else{
            for(const table of ['message_edits','encrypted_attachments','sticker_messages','message_pins','message_reactions'])
              db.prepare('DELETE FROM '+table+' WHERE message=?').run(value);
            db.prepare('DELETE FROM messages WHERE id=?').run(value);
          }
        }
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return reply({});
    }
    fail(404,'Страница не найдена');
  }catch(err){
    if(!err.status&&!(err instanceof SyntaxError))console.error(err.message);
    reply({error:err.status?err.message:err instanceof SyntaxError?'Некорректный запрос':'Ошибка сервера'},err.status||(err instanceof SyntaxError?400:500));
  }
}).listen(Number(process.env.PORT||3000),process.env.HOST||'127.0.0.1');

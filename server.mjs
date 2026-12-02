import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,randomInt,scryptSync,timingSafeEqual,createHmac,createHash} from 'node:crypto';
import {readFileSync,mkdirSync} from 'node:fs';

const dir=process.env.DATA_DIR||'data';
mkdirSync(dir,{recursive:true,mode:0o700});
const db=new DatabaseSync(dir+'/chat.sqlite');
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(name TEXT PRIMARY KEY, salt TEXT, hash BLOB);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,name TEXT,expires INTEGER);
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, sender TEXT, recipient TEXT, body TEXT, filename TEXT, file BLOB, created INTEGER);
CREATE TABLE IF NOT EXISTS games(id INTEGER PRIMARY KEY,a TEXT,b TEXT,board TEXT,turn TEXT,result TEXT);`);
db.exec(`CREATE TABLE IF NOT EXISTS profiles(name TEXT PRIMARY KEY, avatar BLOB, mime TEXT, secret TEXT, pending TEXT, last_step INTEGER, recovery TEXT);`);
db.exec(`CREATE TABLE IF NOT EXISTS email_factors(name TEXT PRIMARY KEY, address TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS email_codes(name TEXT, purpose TEXT, address TEXT, hash TEXT,
  expires INTEGER, sent INTEGER, attempts INTEGER, PRIMARY KEY(name,purpose));`);
const mailKey=process.env.RESEND_API_KEY;
const mailFrom=process.env.MAIL_FROM;
const mailAvailable=!!(mailKey&&mailFrom);
const codeKey=randomBytes(32);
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
function verifyEmailCode(name,purpose,address,code){
  const row=emailChallenge(name,purpose);
  if(!row||row.address!==address||row.expires<=Date.now()||row.attempts>=5)return false;
  db.prepare('UPDATE email_codes SET attempts=attempts+1 WHERE name=? AND purpose=?').run(name,purpose);
  if(typeof code!=='string'||!/^\d{6}$/.test(code)||!timingSafeEqual(Buffer.from(row.hash),Buffer.from(codeHash(name,purpose,address,code))))return false;
  db.prepare('DELETE FROM email_codes WHERE name=? AND purpose=?').run(name,purpose);
  return true;
}
function otpStep(secret,code){
  if(typeof code!=='string'||!/^\d{6}$/.test(code))return null;
  const now=Math.floor(Date.now()/30000);
  for(const step of [now,now-1,now+1]){
    const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(step));
    const hash=createHmac('sha1',Buffer.from(secret,'hex')).update(counter).digest();
    const expected=String((hash.readUInt32BE(hash.at(-1)&15)&0x7fffffff)%1000000).padStart(6,'0');
    if(timingSafeEqual(Buffer.from(expected),Buffer.from(code)))return step;
  }
  return null;
}
const digest=code=>createHash('sha256').update(code).digest('hex');
const profile=name=>db.prepare('SELECT * FROM profiles WHERE name=?').get(name);
function secondFactor(name,settings,code){
  if(typeof code!=='string')return false;
  code=code.trim().toLowerCase();
  const step=otpStep(settings.secret,code);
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
function avatarType(file){
  if(file.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return 'image/png';
  if(file.subarray(0,3).equals(Buffer.from('ffd8ff','hex')))return 'image/jpeg';
  if(file.toString('ascii',0,4)==='RIFF'&&file.toString('ascii',8,12)==='WEBP')return 'image/webp';
  fail(400,'Выберите PNG, JPEG или WebP');
}
const publicFiles=new Map([
  ['/', ['index.html','text/html; charset=utf-8']],
  ['/client.js', ['client.js','text/javascript; charset=utf-8']],
  ['/manifest.webmanifest', ['manifest.webmanifest','application/manifest+json']],
  ['/sw.js', ['sw.js','text/javascript; charset=utf-8']],
  ...[180,192,512].map(size=>['/app-icons/icon-'+size+'.png',['app-icons/icon-'+size+'.png','image/png']]),
].map(([route,[file,type]])=>[route,{content:readFileSync(new URL(file,import.meta.url)),type}]));
const maxFile=8*1024*1024;
const attempts=new Map();
const wins=[[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
function fail(status,message){throw Object.assign(new Error(message),{status});}
async function body(req,limit){
  const chunks=[]; let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>limit)fail(413,'Файл или сообщение слишком большое');chunks.push(chunk);}
  return Buffer.concat(chunks);
}
const json=async req=>JSON.parse(await body(req,16000));
function pair(db,me,peer){
  if(typeof peer!=='string'||peer===me||!db.prepare('SELECT 1 FROM users WHERE name=?').get(peer))fail(404,'Собеседник не найден');
}
http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
  const url=new URL(req.url,'http://localhost'), p=url.pathname, post=req.method==='POST';
  const reply=(value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
  try{
    if((req.method==='GET'||req.method==='HEAD')&&publicFiles.has(p)){
      const asset=publicFiles.get(p);
      res.writeHead(200,{'Content-Type':asset.type,'Content-Length':asset.content.length});
      return res.end(req.method==='HEAD'?undefined:asset.content);
    }
    if(post&&(p==='/api/register'||p==='/api/login')){
      const now=Date.now(), ip=req.socket.remoteAddress;
      for(const [key,value] of attempts)if(value.until<now)attempts.delete(key);
      const quota=attempts.get(ip)||{count:0,until:now+60000};
      if(++quota.count>40)fail(429,'Слишком много попыток. Попробуйте через минуту.');
      attempts.set(ip,quota);
      const {name,password,code}=await json(req);
      if(typeof name!=='string'||!/^[-_a-zA-Z0-9а-яА-ЯёЁ]{3,24}$/.test(name)||typeof password!=='string'||password.length<8||password.length>128)fail(400,'Имя: 3–24 символа. Пароль: 8–128 символов.');
      const user=db.prepare('SELECT salt,hash FROM users WHERE name=?').get(name);
      const salt=user?.salt||randomBytes(16).toString('hex');
      const hash=scryptSync(password,salt,64);
      if(p.endsWith('register')){
        if(user)fail(409,'Это имя уже занято');
        db.prepare('INSERT INTO users VALUES(?,?,?)').run(name,salt,hash);
      }else if(!user||!timingSafeEqual(hash,user.hash))fail(401,'Неверное имя или пароль');
      const email=emailFactor(name), settings=profile(name);
      if(email){
        if(!code){
          await sendCode(name,'login',email);
          return reply({error:'Введите шестизначный код из письма',secondFactor:'email'},401);
        }
        if(!verifyEmailCode(name,'login',email,code))
          return reply({error:'Код неверный или истёк. Запросите новый при необходимости.',secondFactor:'email'},401);
      }else if(settings?.secret&&!secondFactor(name,settings,code)){
        return reply({error:code?'Неверный или уже использованный код':'Введите код из приложения или резервный код',secondFactor:'legacy'},401);
      }
      const token=randomBytes(32).toString('hex');
      db.prepare('DELETE FROM sessions WHERE expires<?').run(now);
      db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(token,name,now+604800000);
      res.setHeader('Set-Cookie','session='+token+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800'+(process.env.SECURE_COOKIE==='1'?'; Secure':''));
      return reply({name});
    }
    const token=(req.headers.cookie||'').match(/(?:^|; )session=([a-f0-9]{64})/)?.[1];
    const me=token&&db.prepare('SELECT name FROM sessions WHERE token=? AND expires>?').get(token,Date.now())?.name;
    if(!me)fail(401,'Войдите в аккаунт');
    if(post&&p==='/api/logout'){
      db.prepare('DELETE FROM sessions WHERE token=?').run(token);
      res.setHeader('Set-Cookie','session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');return reply({});
    }
    if(!post&&p==='/api/people'){
      const people=db.prepare(`SELECT u.name, p.avatar IS NOT NULL AS avatar,
        (SELECT MAX(m.id) FROM messages m WHERE (m.sender=u.name AND m.recipient=?) OR (m.sender=? AND m.recipient=u.name)) AS latest
        FROM users u LEFT JOIN profiles p ON p.name=u.name WHERE u.name<>? ORDER BY latest DESC, u.name`).all(me,me,me);
      const mine=profile(me);
      return reply({me,people,avatar:!!mine?.avatar,factor:emailFactor(me)?'email':mine?.secret?'legacy':'off',mailAvailable});
    }
    if(!post&&p==='/api/avatar'){
      const image=db.prepare('SELECT avatar,mime FROM profiles WHERE name=?').get(url.searchParams.get('name'));
      if(!image?.avatar)fail(404,'Аватар отсутствует');
      res.writeHead(200,{'Content-Type':image.mime});return res.end(image.avatar);
    }
    if(post&&p==='/api/avatar'){
      const file=await body(req,1024*1024), mime=file.length?avatarType(file):null;
      db.prepare(`INSERT INTO profiles(name,avatar,mime) VALUES(?,?,?) ON CONFLICT(name)
        DO UPDATE SET avatar=excluded.avatar,mime=excluded.mime`).run(me,file.length?file:null,mime);
      return reply({});
    }
    if(post&&p==='/api/security'){
      const {action,password,code,legacyCode,address}=await json(req);
      const user=db.prepare('SELECT salt,hash FROM users WHERE name=?').get(me);
      if(typeof password!=='string'||password.length>128||!timingSafeEqual(scryptSync(password,user.salt,64),user.hash))fail(403,'Неверный пароль');
      const settings=profile(me), email=emailFactor(me);
      if((action==='send-enable'||action==='enable')&&!email){
        const target=typeof address==='string'?address.trim().toLowerCase():'';
        if(target.length>254||!/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(target))fail(400,'Введите корректный email');
        if(action==='send-enable'){
          await sendCode(me,'enable',target);return reply({});
        }
        db.exec('BEGIN');
        try{
          if(!verifyEmailCode(me,'enable',target,code)){
            db.exec('COMMIT');
            fail(400,'Код из письма неверный или истёк');
          }
          if(settings?.secret&&!secondFactor(me,settings,legacyCode))fail(400,'Введите действующий код прежней защиты');
          db.prepare('INSERT INTO email_factors VALUES(?,?)').run(me,target);
          db.prepare('UPDATE profiles SET secret=NULL,pending=NULL,last_step=NULL,recovery=NULL WHERE name=?').run(me);
          db.exec('COMMIT');
        }catch(error){if(db.isTransaction)db.exec('ROLLBACK');throw error;}
        return reply({});
      }
      if(email&&(action==='send-disable'||action==='disable')){
        if(action==='send-disable'){await sendCode(me,'disable',email);return reply({});}
        if(!verifyEmailCode(me,'disable',email,code))fail(400,'Код из письма неверный или истёк');
        db.prepare('DELETE FROM email_factors WHERE name=?').run(me);
        db.prepare('DELETE FROM email_codes WHERE name=?').run(me);
        return reply({});
      }
      fail(409,'Обновите настройки и попробуйте снова');
    }
    if(!post&&p.startsWith('/api/file/')){
      const file=db.prepare('SELECT filename,file FROM messages WHERE id=? AND (sender=? OR recipient=?) AND filename IS NOT NULL').get(Number(p.split('/').pop()),me,me);
      if(!file)fail(404,'Файл не найден');
      res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(file.filename)});
      return res.end(file.file);
    }
    const peer=url.searchParams.get('peer');
    pair(db,me,peer);
    if(!post&&p==='/api/chat'){
      const messages=db.prepare('SELECT id,sender,body,filename,created FROM messages WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?) ORDER BY id DESC LIMIT 100').all(me,peer,peer,me).reverse();
      const game=db.prepare('SELECT * FROM games WHERE (a=? AND b=?) OR (a=? AND b=?) ORDER BY id DESC LIMIT 1').get(me,peer,peer,me);
      return reply({messages,game});
    }
    if(post&&(p==='/api/send'||p==='/api/upload')){
      let filename=null,file=null,text='';
      if(p.endsWith('upload')){
        filename=(url.searchParams.get('name')||'файл').replace(/[\x00-\x1f\x7f]/g,'').slice(0,200).toWellFormed();
        file=await body(req,maxFile);
        if(!filename||!file.length)fail(400,'Выберите файл');
        const used=db.prepare('SELECT COALESCE(SUM(length(file)),0) AS size FROM messages WHERE sender=?').get(me).size;
        if(used+file.length>128*1024*1024)fail(413,'Хранилище аккаунта заполнено');
      }else{
        const data=await json(req);
        text=typeof data.text==='string'?data.text.trim():'';
        if(!text||text.length>3000)fail(400,'Введите до 3000 символов');
      }
      db.prepare('INSERT INTO messages(sender,recipient,body,filename,file,created) VALUES(?,?,?,?,?,?)').run(me,peer,text,filename,file,Date.now());
      return reply({});
    }
    if(post&&p==='/api/game'){
      const {cell}=await json(req);
      const game=db.prepare('SELECT * FROM games WHERE (a=? AND b=?) OR (a=? AND b=?) ORDER BY id DESC LIMIT 1').get(me,peer,peer,me);
      if(cell===null){
        if(game&&!game.result)fail(409,'Игра уже началась');
        db.prepare("INSERT INTO games(a,b,board,turn) VALUES(?,?,'.........',?)").run(me,peer,me);
      }else{
        if(!game||game.result||game.turn!==me||!Number.isInteger(cell)||game.board[cell]!=='.')fail(409,'Этот ход недоступен');
        const mark=game.a===me?'X':'O', board=game.board.slice(0,cell)+mark+game.board.slice(cell+1);
        const result=wins.some(line=>line.every(i=>board[i]===mark))?me:board.includes('.')?null:'=';
        db.prepare('UPDATE games SET board=?,turn=?,result=? WHERE id=?').run(board,peer,result,game.id);
      }
      return reply({});
    }
    fail(404,'Страница не найдена');
  }catch(err){
    if(!err.status&&!(err instanceof SyntaxError))console.error(err.message);
    reply({error:err.status?err.message:err instanceof SyntaxError?'Некорректный запрос':'Ошибка сервера'},err.status||(err instanceof SyntaxError?400:500));
  }
}).listen(Number(process.env.PORT||3000),process.env.HOST||'127.0.0.1');

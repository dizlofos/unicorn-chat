import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,scryptSync,timingSafeEqual} from 'node:crypto';
import {readFileSync,mkdirSync} from 'node:fs';

const dir=process.env.DATA_DIR||'data';
mkdirSync(dir,{recursive:true,mode:0o700});
const db=new DatabaseSync(dir+'/chat.sqlite');
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(name TEXT PRIMARY KEY, salt TEXT, hash BLOB);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,name TEXT,expires INTEGER);
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, sender TEXT, recipient TEXT, body TEXT, filename TEXT, file BLOB, created INTEGER);
CREATE TABLE IF NOT EXISTS games(id INTEGER PRIMARY KEY,a TEXT,b TEXT,board TEXT,turn TEXT,result TEXT);`);
const page=readFileSync(new URL('./index.html',import.meta.url));
const js=readFileSync(new URL('./client.js',import.meta.url));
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
    if(!post&&(p==='/'||p==='/client.js')){
      res.writeHead(200,{'Content-Type':p==='/'?'text/html; charset=utf-8':'text/javascript; charset=utf-8'});
      return res.end(p==='/'?page:js);
    }
    if(post&&(p==='/api/register'||p==='/api/login')){
      const now=Date.now(), ip=req.socket.remoteAddress;
      for(const [key,value] of attempts)if(value.until<now)attempts.delete(key);
      const quota=attempts.get(ip)||{count:0,until:now+60000};
      if(++quota.count>40)fail(429,'Слишком много попыток. Попробуйте через минуту.');
      attempts.set(ip,quota);
      const {name,password}=await json(req);
      if(typeof name!=='string'||!/^[-_a-zA-Z0-9а-яА-ЯёЁ]{3,24}$/.test(name)||typeof password!=='string'||password.length<8||password.length>128)fail(400,'Имя: 3–24 символа. Пароль: 8–128 символов.');
      const user=db.prepare('SELECT salt,hash FROM users WHERE name=?').get(name);
      const salt=user?.salt||randomBytes(16).toString('hex');
      const hash=scryptSync(password,salt,64);
      if(p.endsWith('register')){
        if(user)fail(409,'Это имя уже занято');
        db.prepare('INSERT INTO users VALUES(?,?,?)').run(name,salt,hash);
      }else if(!user||!timingSafeEqual(hash,user.hash))fail(401,'Неверное имя или пароль');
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
    if(!post&&p==='/api/people')return reply({me,people:db.prepare('SELECT name FROM users WHERE name<>? ORDER BY name').all(me).map(row=>row.name)});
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

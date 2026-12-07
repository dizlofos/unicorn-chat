const genders=new Set(['female','male','other']);
export function createDiscovery(db,{json,fail,blocked,isRemoved}){
 db.exec(`CREATE TABLE IF NOT EXISTS people_discovery(
  account TEXT PRIMARY KEY, age INTEGER NOT NULL, gender TEXT NOT NULL, looking TEXT NOT NULL,
  description TEXT NOT NULL, interests TEXT NOT NULL, preference TEXT NOT NULL, updated INTEGER NOT NULL
 )`);
 const mine=db.prepare('SELECT age,gender,looking,description,interests,preference FROM people_discovery WHERE account=?');
 function field(value,max){
  if(typeof value!=='string')return '';
  return value.trim().slice(0,max+1);
 }
 async function route(req,account,reply,checkPublish){
  if(req.method==='GET'){
   const own=mine.get(account);
   let people=[];
   if(own){
    people=db.prepare(`SELECT d.account AS name,i.username,i.nickname,d.age,d.gender,d.looking,d.description,d.interests,d.preference
     FROM people_discovery d JOIN identities i ON i.account=d.account
     WHERE d.account<>? AND (d.age>=18)=(?>=18)
       AND (d.preference='any' OR d.preference=?)
       AND (?='any' OR d.gender=?)
       AND NOT EXISTS(SELECT 1 FROM moderation_deleted k WHERE k.account=d.account)
     ORDER BY d.updated DESC LIMIT 100`).all(account,own.age,own.gender,own.preference,own.preference)
      .filter(person=>!isRemoved(person.name)&&!blocked(account,person.name)).slice(0,30);
   }
   return reply({own:own||null,people});
  }
  if(req.method!=='POST')fail(404,'Страница не найдена');
  const input=await json(req);
  if(input.action==='hide'){
   db.prepare('DELETE FROM people_discovery WHERE account=?').run(account);return reply({});
  }
  checkPublish();
  const age=Number(input.age);
  if(input.action!=='publish'||!Number.isInteger(age)||age<13||age>120)fail(400,'Укажите возраст от 13 до 120 лет');
  if(!genders.has(input.gender)||!genders.has(input.preference)&&input.preference!=='any')fail(400,'Выберите пол и кого ищете');
  const description=field(input.description,240), interests=field(input.interests,160), looking=field(input.looking,160);
  if(!description||description.length>240||!interests||interests.length>160||!looking||looking.length>160)
   fail(400,'Заполните описание, интересы и цель общения');
  db.prepare(`INSERT INTO people_discovery VALUES(?,?,?,?,?,?,?,?)
   ON CONFLICT(account) DO UPDATE SET age=excluded.age,gender=excluded.gender,looking=excluded.looking,
    description=excluded.description,interests=excluded.interests,preference=excluded.preference,updated=excluded.updated`)
   .run(account,age,input.gender,looking,description,interests,input.preference,Date.now());
  return reply({});
 }
 return {route};
}

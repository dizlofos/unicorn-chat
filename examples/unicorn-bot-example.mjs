import {readFile,rename,writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';

const token=process.env.UNICORN_BOT_TOKEN;
if(!/^ucbot_[a-f0-9]{64}$/.test(token||'')){
 console.error('Set UNICORN_BOT_TOKEN before starting the bot.');
 process.exit(1);
}
const base=new URL('/bot/v1/',process.env.UNICORN_BOT_URL||'https://chat.unicornchat.biz');
async function api(method,params,body){
 const url=new URL(method,base);
 if(params)url.search=new URLSearchParams(params);
 const headers={Authorization:'Bearer '+token};
 if(body)headers['Content-Type']='application/json';
 const response=await fetch(url,{headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(10000),redirect:'error'});
 const data=await response.json().catch(()=>({}));
 if(!response.ok||!data.ok)throw Object.assign(new Error(data.error||'Bot API HTTP '+response.status),{status:response.status});
 return data.result;
}
const bot=await api('getMe');
const cursorFile=process.env.UNICORN_BOT_CURSOR||'.unicorn-bot-offset-'+bot.username;
let offset=Number(await readFile(cursorFile,'utf8').catch(error=>{
 if(error.code==='ENOENT')return 0;
 throw error;
}));
if(!Number.isSafeInteger(offset)||offset<0)throw new Error('Invalid bot cursor file');

console.log('Listening as @'+bot.username);
while(true){
 try{
  const includeGroups=process.env.UNICORN_BOT_GROUPS==='1';
  const updates=await api('getUpdates',{offset,...(includeGroups?{include_groups:1}:{})});
  for(const {message,update_id} of updates){
   if(message.chat.type==='group'){
    console.log(JSON.stringify({update_id,chat_id:message.chat.id,from_id:message.from.id,date:message.date,kind:message.kind}));
   }else{
    const command=message.text.trim().split(/\s+/,1)[0];
    const text=command==='/start'?'Привет! Я бот Unicorn Chat. Попробуй /help.':
     command==='/help'?'Напиши сообщение, и я повторю его.':message.text;
    await api('sendMessage',null,{chat_id:message.chat.id,text,request_id:'echo:'+update_id});
   }
   offset=update_id+1;
   await writeFile(cursorFile+'.tmp',String(offset),{mode:0o600});
   await rename(cursorFile+'.tmp',cursorFile);
  }
  await delay(1500);
 }catch(error){
  if(error.status===401){console.error('Bot token expired or disabled.');process.exit(1);}
  console.error(error.message);
  await delay(error.status===429?60000:3000);
 }
}

const $=id=>document.getElementById(id);
const select=$('peer'), draft=document.querySelector('textarea');
let me='', generation=0, rendered='', idle=false;
function status(text=''){ $('error').textContent=text; $('error').hidden=!text; }
async function api(path, data){
 const opts=data===undefined?{}:data instanceof File?{method:'POST',body:data}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)};
 const response=await fetch('/api/'+path,opts);
 const result=await response.json();
 if(!response.ok)throw Object.assign(new Error(result.error),{status:response.status});
 return result;
}
const route=(path,peer=select.value)=>path+'?peer='+encodeURIComponent(peer);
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
  const {me:name,people}=await api('people');
  if(stamp!==generation)return;
  me=name;$('auth').hidden=true;$('workspace').hidden=false;$('logout').hidden=false;$('me').textContent='✦ '+name;
  if(JSON.stringify(people)!==JSON.stringify(Array.from(select.options).slice(1).map(o=>o.value))){
   const chosen=select.value;
   select.replaceChildren(new Option('Выберите друга',''),...people.map(p=>new Option(p,p)));
   select.value=chosen;
  }
  if(select.value){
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
select.onchange=()=>{
 generation++;rendered='';$('messages').replaceChildren();$('game').hidden=true;
 $('compose').hidden=!select.value;$('start').disabled=!select.value;
 $('title').textContent=select.value||'Переписка';draft.value='';refresh();
};
$('auth').onsubmit=event=>{
 event.preventDefault();
 const form=event.currentTarget;
 act(async()=>{await api(event.submitter?.value||'login',Object.fromEntries(new FormData(form)));form.reset();});
};
$('logout').onclick=()=>act(async()=>{await api('logout',{});select.value='';select.onchange();});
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
refresh();
setInterval(refresh,1500);

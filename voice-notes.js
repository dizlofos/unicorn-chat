'use strict';

window.createVoiceNotes=({identity,canRecord,send,status,onChange})=>{
 const el=id=>document.getElementById(id);
 const dialog=el('voiceNote'), preview=el('voiceNotePreview');
 const supported=()=>typeof MediaRecorder==='function'&&Boolean(navigator.mediaDevices?.getUserMedia);
 const limit=3*1024*1024,maxSeconds=120;
 let run=0,stream=null,recorder=null,file=null,url=null,ticker=null,started=0,duration=0,busy=false;
 const elapsed=()=>Math.min(maxSeconds,Math.floor((Date.now()-started)/1000));
 const clock=seconds=>Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
 function inputReleased(){
  if(!stream)return;
  for(const track of stream.getTracks())track.stop();
  stream=null;
  window.unicornNativeAudio?.(false);
 }
 function update(){
  el('voiceNoteButton').hidden=!supported();
  onChange();
 }
 function reset(){
  const capturePending=busy||stream!==null;
  run++;clearInterval(ticker);ticker=null;
  if(recorder&&recorder.state!=='inactive')recorder.stop();
  recorder=null;inputReleased();
  if(capturePending)window.unicornNativeAudio?.(false);
  if(url)URL.revokeObjectURL(url);
  preview.removeAttribute('src');preview.hidden=true;
  url=null;file=null;busy=false;
  el('stopVoiceNote').hidden=true;el('sendVoiceNote').hidden=true;
  el('sendVoiceNote').disabled=false;el('cancelVoiceNote').disabled=false;
  update();
 }
 async function start(){
  if(!supported()||busy||dialog.open)return;
  if(!canRecord()){status('Сначала завершите звонок.');return;}
  const {account,peer}=identity();
  if(!account||!peer)return;
  const stamp=++run;
  busy=true;update();dialog.showModal();
  el('voiceNoteStatus').textContent='Подключаем микрофон…';
  try{
   await window.unicornNativeAudio?.(true);
   if(stamp!==run)return;
   const media=await captureUnicornMicrophone(()=>stamp===run);
   if(stamp!==run){for(const track of media.getTracks())track.stop();return;}
   stream=media;
   const mime=['audio/webm;codecs=opus','audio/ogg;codecs=opus','audio/mp4']
    .find(type=>MediaRecorder.isTypeSupported(type));
   recorder=new MediaRecorder(media,mime?{mimeType:mime,audioBitsPerSecond:64000}:undefined);
   const chunks=[];let size=0;
   recorder.ondataavailable=event=>{
    if(stamp!==run||!event.data.size)return;
    size+=event.data.size;
    if(size<=limit)chunks.push(event.data);
    else if(recorder.state!=='inactive')recorder.stop();
   };
   recorder.onerror=()=>{
    if(stamp!==run)return;
    el('voiceNoteStatus').textContent='Не удалось записать голосовое сообщение.';
    clearInterval(ticker);inputReleased();busy=false;
    el('stopVoiceNote').hidden=true;update();
   };
   recorder.onstop=()=>{
    if(stamp!==run)return;
    clearInterval(ticker);inputReleased();
    busy=false;update();
    el('stopVoiceNote').hidden=true;
    if(!size||size>limit){
     el('voiceNoteStatus').textContent=size>limit?'Запись слишком большая. Попробуйте записать короче.':'Запись пустая.';
     return;
    }
    const type=recorder.mimeType||chunks[0]?.type||'audio/webm';
    const ext=type.includes('mp4')?'m4a':type.includes('ogg')?'ogg':'webm';
    duration=elapsed();
    file=new File(chunks,'Голосовое.'+ext,{type});
    url=URL.createObjectURL(file);preview.src=url;preview.hidden=false;
    el('voiceNoteStatus').textContent='Голосовое сообщение · '+clock(duration);
    el('sendVoiceNote').hidden=false;
   };
   recorder.start(250);started=Date.now();
   el('voiceNoteStatus').textContent='Запись · 0:00';
   el('stopVoiceNote').hidden=false;
   ticker=setInterval(()=>{
    el('voiceNoteStatus').textContent='Запись · '+clock(elapsed());
    if(elapsed()>=maxSeconds&&recorder?.state==='recording')recorder.stop();
   },250);
   el('sendVoiceNote').onclick=async()=>{
    if(!file||stamp!==run)return;
    if(identity().account!==account||identity().peer!==peer){dialog.close();return;}
    el('sendVoiceNote').disabled=el('cancelVoiceNote').disabled=true;
    try{await send(file,peer,account,{duration});dialog.close();}
    catch(error){el('voiceNoteStatus').textContent=error.message;}
    finally{el('sendVoiceNote').disabled=el('cancelVoiceNote').disabled=false;}
   };
  }catch(error){
   if(stamp!==run)return;
   inputReleased();window.unicornNativeAudio?.(false);
   busy=false;update();el('voiceNoteStatus').textContent=error.message;
  }
 }
 el('voiceNoteButton').onclick=start;
 el('stopVoiceNote').onclick=()=>{if(recorder?.state==='recording')recorder.stop();};
 el('cancelVoiceNote').onclick=()=>dialog.close();
 dialog.addEventListener('cancel',event=>{if(el('cancelVoiceNote').disabled)event.preventDefault();});
 dialog.onclose=reset;
 window.addEventListener('pagehide',()=>{if(dialog.open)dialog.close();});
 return {update,inUse:()=>busy,close:()=>{if(dialog.open)dialog.close();}};
};

window.createUnicornEmojiPicker=({draft})=>{
 const dialog=document.getElementById('emojiPicker'), grid=document.getElementById('emojiGrid');
 const values=['😀','😂','🥰','😍','🤩','😎','😊','🙃','😉','😅','😭','😢','😤','😴','🤔','😮','🤯','🤗','🫶','❤️','💜','💖','🔥','👏','👍','👎','🙏','✅','✨','🎉','🦄','🐱','🐶','🐸','🌈','🌙','🌸','🍕','☕','🎮'];
 let start=0,end=0;
 const choose=emoji=>{
  if(draft.value.length-(end-start)+emoji.length>draft.maxLength)return;
  draft.setRangeText(emoji,start,end,'end');
  dialog.close();draft.focus();
 };
 for(const emoji of values){
  const button=document.createElement('button');button.type='button';button.className='alt';button.textContent=emoji;
  button.setAttribute('aria-label','Вставить '+emoji);button.onclick=()=>choose(emoji);grid.append(button);
 }
 document.getElementById('emojiButton').onclick=()=>{
  start=draft.selectionStart??draft.value.length;end=draft.selectionEnd??start;dialog.showModal();
 };
 document.getElementById('closeEmoji').onclick=()=>dialog.close();
 return {close:()=>{if(dialog.open)dialog.close();}};
};

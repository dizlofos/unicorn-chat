'use strict';

window.createVoiceNotes=({identity,canRecord,send,status,onChange})=>{
 const el=id=>document.getElementById(id);
 const dialog=el('voiceNote'), audio=el('voiceNotePreview'), video=el('videoNotePreview');
 const supported=()=>typeof MediaRecorder==='function'&&Boolean(navigator.mediaDevices?.getUserMedia);
 let run=0,stream=null,recorder=null,file=null,url=null,ticker=null,started=0,duration=0,busy=false,circleMode=false,tapTimer=null;
 const elapsed=()=>Math.floor((Date.now()-started)/1000);
 const clock=seconds=>Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
 function inputReleased(){
  if(!stream)return;
  for(const track of stream.getTracks())track.stop();
  stream=null;
  window.unicornNativeAudio?.(false);
 }
 function update(){
  const button=el('voiceNoteButton');
  button.hidden=!supported();
  button.textContent=circleMode?'◉':'🎙';
  button.title=circleMode?t('Записать видеокружок'):t('Записать голосовое сообщение');
  button.setAttribute('aria-label',button.title);
  button.setAttribute('aria-pressed',String(circleMode));
  onChange();
 }
 function reset(){
  const capturePending=busy||stream!==null;
  run++;clearInterval(ticker);ticker=null;
  if(recorder&&recorder.state!=='inactive')recorder.stop();
  recorder=null;inputReleased();
  if(capturePending)window.unicornNativeAudio?.(false);
  if(url)URL.revokeObjectURL(url);
  for(const player of [audio,video]){player.pause();player.srcObject=null;player.removeAttribute('src');player.hidden=true;}
  url=null;file=null;busy=false;
  el('stopVoiceNote').hidden=true;el('sendVoiceNote').hidden=true;
  el('sendVoiceNote').disabled=false;el('cancelVoiceNote').disabled=false;
  update();
 }
 async function start(circular){
  if(!supported()||busy||dialog.open)return;
  if(!canRecord()){status(t('Сначала завершите звонок.'));return;}
  const maxSeconds=circular?30:120, limit=(circular?5:3)*1024*1024, preview=circular?video:audio;
  const {account,peer}=identity();
  if(!account||!peer)return;
  const stamp=++run;
  busy=true;update();dialog.showModal();
  el('voiceNoteTitle').textContent=circular?t('Видеокружок'):t('Голосовое сообщение');
  el('voiceNoteStatus').textContent=circular?t('Подключаем камеру и микрофон…'):t('Подключаем микрофон…');
  try{
   await window.unicornNativeAudio?.(true);
   if(stamp!==run)return;
   const media=circular?await navigator.mediaDevices.getUserMedia({audio:true,
    video:{facingMode:{ideal:'user'},width:{ideal:480},height:{ideal:480},frameRate:{ideal:24}}})
    :await captureUnicornMicrophone(()=>stamp===run);
   if(stamp!==run){for(const track of media.getTracks())track.stop();return;}
   stream=media;
   const options=circular?['video/webm;codecs=vp8,opus','video/mp4']:['audio/webm;codecs=opus','audio/ogg;codecs=opus','audio/mp4'];
   const mime=options.find(type=>MediaRecorder.isTypeSupported(type));
   recorder=new MediaRecorder(media,{...(mime?{mimeType:mime}:{}),audioBitsPerSecond:64000,...(circular?{videoBitsPerSecond:720000}:{})});
   if(circular){video.muted=true;video.controls=false;video.srcObject=media;video.hidden=false;video.play().catch(()=>{});}
   const chunks=[];let size=0;
   recorder.ondataavailable=event=>{
    if(stamp!==run||!event.data.size)return;
    size+=event.data.size;
    if(size<=limit)chunks.push(event.data);
    else if(recorder.state!=='inactive')recorder.stop();
   };
   recorder.onerror=()=>{
    if(stamp!==run)return;
    el('voiceNoteStatus').textContent=t('Не удалось записать голосовое сообщение.');
    clearInterval(ticker);inputReleased();busy=false;
    el('stopVoiceNote').hidden=true;update();
   };
   recorder.onstop=()=>{
    if(stamp!==run)return;
    clearInterval(ticker);inputReleased();
    if(circular){video.pause();video.srcObject=null;video.hidden=true;}
    busy=false;update();
    el('stopVoiceNote').hidden=true;
    if(!size||size>limit){
     el('voiceNoteStatus').textContent=size>limit?t('Запись слишком большая. Попробуйте записать короче.'):t('Запись пустая.');
     return;
    }
    const type=recorder.mimeType||chunks[0]?.type||(circular?'video/webm':'audio/webm');
    const ext=type.includes('mp4')?(circular?'mp4':'m4a'):type.includes('ogg')?'ogg':'webm';
    duration=Math.min(maxSeconds,elapsed());
    file=new File(chunks,(circular?t('Видеокружок.'):t('Голосовое.'))+ext,{type});
    url=URL.createObjectURL(file);preview.src=url;preview.muted=false;preview.controls=true;preview.hidden=false;
    el('voiceNoteStatus').textContent=(circular?t('Видеокружок · '):t('Голосовое сообщение · '))+clock(duration);
    el('sendVoiceNote').hidden=false;
   };
   recorder.start(250);started=Date.now();
   el('voiceNoteStatus').textContent=t('Запись · 0:00');
   el('stopVoiceNote').hidden=false;
   ticker=setInterval(()=>{
    el('voiceNoteStatus').textContent=t('Запись · ')+clock(elapsed());
    if(elapsed()>=maxSeconds&&recorder?.state==='recording')recorder.stop();
   },250);
   el('sendVoiceNote').onclick=async()=>{
    if(!file||stamp!==run)return;
    if(identity().account!==account||identity().peer!==peer){dialog.close();return;}
    el('sendVoiceNote').disabled=el('cancelVoiceNote').disabled=true;
    try{await send(file,peer,account,{duration},circular?'circle':'voice');dialog.close();}
    catch(error){el('voiceNoteStatus').textContent=error.message;}
    finally{el('sendVoiceNote').disabled=el('cancelVoiceNote').disabled=false;}
   };
  }catch(error){
   if(stamp!==run)return;
   inputReleased();window.unicornNativeAudio?.(false);
   busy=false;update();el('voiceNoteStatus').textContent=circular?t('Не удалось включить камеру или микрофон. Проверьте разрешения.'):error.message;
  }
 }
 const captureButton=el('voiceNoteButton');
 function toggleMode(){
  circleMode=!circleMode;update();
  status(circleMode?t('Режим видеокружка'):t('Режим голосового сообщения'));
 }
 captureButton.addEventListener('contextmenu',event=>{
  event.preventDefault();toggleMode();
 });
 captureButton.addEventListener('pointerup',event=>{
  if(event.pointerType!=='touch'){
   if(event.pointerType==='mouse'&&event.button===0)start(circleMode);
   return;
  }
  event.preventDefault();
  if(tapTimer){
   clearTimeout(tapTimer);tapTimer=null;toggleMode();return;
  }
  tapTimer=setTimeout(()=>{tapTimer=null;start(circleMode);},300);
 });
 captureButton.addEventListener('pointercancel',()=>{
  clearTimeout(tapTimer);tapTimer=null;
 });
 captureButton.onclick=event=>{
  if(event.detail===0)start(circleMode);
 };

 el('stopVoiceNote').onclick=()=>{if(recorder?.state==='recording')recorder.stop();};
 el('cancelVoiceNote').onclick=()=>dialog.close();
 dialog.addEventListener('cancel',event=>{if(el('cancelVoiceNote').disabled)event.preventDefault();});
 dialog.onclose=reset;
 window.addEventListener('pagehide',()=>{if(dialog.open)dialog.close();});
 return {update,inUse:()=>busy,close:()=>{clearTimeout(tapTimer);tapTimer=null;if(dialog.open)dialog.close();},mode:()=>circleMode};
};

window.createUnicornEmojiPicker=({draft})=>{
 const dialog=document.getElementById('stickerDialog'), grid=document.getElementById('emojiGrid');
 const values=['😀','😂','🥰','😍','🤩','😎','😊','🙃','😉','😅','😭','😢','😤','😴','🤔','😮','🤯','🤗','🫶','❤️','💜','💖','🔥','👏','👍','👎','🙏','✅','✨','🎉','🦄','🐱','🐶','🐸','🌈','🌙','🌸','🍕','☕','🎮'];
 let start=0,end=0;
 const choose=emoji=>{
  if(draft.value.length-(end-start)+emoji.length>draft.maxLength)return;
  draft.setRangeText(emoji,start,end,'end');
  dialog.close();draft.focus({preventScroll:true});
 };
 for(const emoji of values){
  const button=document.createElement('button');button.type='button';button.className='alt';button.textContent=emoji;
  button.setAttribute('aria-label',t('Вставить ')+emoji);button.onclick=()=>choose(emoji);grid.append(button);
 }
 return {
  remember:()=>{start=draft.selectionStart??draft.value.length;end=draft.selectionEnd??start;},
  close:()=>{if(dialog.open)dialog.close();},
 };
};

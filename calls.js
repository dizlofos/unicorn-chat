'use strict';

const retryableAudio=error=>['NotReadableError','AbortError'].includes(error?.name);
 window.captureUnicornMicrophone=async isCurrent=>{
  const media=navigator.mediaDevices;
  try{
   return await media.getUserMedia({audio:true});
  }catch(first){
   let error=first;
   if(retryableAudio(first)&&isCurrent()){
    await new Promise(resolve=>setTimeout(resolve,240));
    if(!isCurrent())throw new Error(t('Звонок отменён'));
    try{
     return await media.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}});
    }catch(second){error=second;}
   }
   let message=t('Не удалось включить микрофон. Проверьте настройки устройства и попробуйте снова.');
   if(['NotAllowedError','SecurityError','PermissionDeniedError'].includes(error?.name))
    message=t('Разрешите Unicorn Chat доступ к микрофону в настройках телефона или браузера.');
   else if(['NotFoundError','DevicesNotFoundError'].includes(error?.name))
    message=t('Микрофон не найден. Подключите микрофон и попробуйте снова.');
   else if(retryableAudio(error))
    message=t('Микрофон не запускается. Закройте другие звонки или диктофон, проверьте доступ к микрофону и попробуйте снова.');
   throw Object.assign(new Error(message),{microphone:true});
  }
 };
window.createUnicornCalls=({api,identity,encryptFor,getDevice,status})=>{
 const el=id=>document.getElementById(id);
 const audio=el('callAudio'), panel=el('callPanel');
 const supported=()=>typeof RTCPeerConnection==='function'&&Boolean(navigator.mediaDevices?.getUserMedia);
 let current=null, connection=null, stream=null, busy=false, polling=false, revision=0, owner='';

 function updateButton(){
  const {peer,group,recording}=identity();
  el('callButton').hidden=!peer||group||!supported();
  el('callButton').disabled=busy||!!current||recording;
 }
 function show(title,message,incoming=false){
  el('callTitle').textContent=title;
  el('callStatus').textContent=message;
  el('acceptCall').hidden=!incoming;
  el('acceptCall').disabled=busy;
  el('muteCall').hidden=!stream||incoming;
  el('muteCall').textContent=stream?.getAudioTracks()[0]?.enabled===false?t('Включить микрофон'):t('Выключить микрофон');
  el('endCall').textContent=incoming?t('Отклонить'):t('Завершить');
  panel.hidden=false;
  updateButton();
 }
 function reset(){
  revision++;
  current=null;busy=false;owner='';
  if(connection){connection.onconnectionstatechange=null;connection.close();connection=null;}
  if(stream){for(const track of stream.getTracks())track.stop();stream=null;}
  audio.srcObject=null;audio.controls=false;panel.hidden=true;updateButton();
  window.unicornNativeAudio?.(false);
 }
 async function end(silent=false){
  const id=current?.id, account=owner;
  reset();
  if(id&&account===identity().account){
   try{await api('calls',{action:'end',id});}
   catch(error){if(!silent&&error.status!==404)status(error.message);}
  }
 }
 function captureError(error){
  status(error.message);
  if(error.microphone&&window.unicornOpenBrowser)el('callBrowser').hidden=false;
 }
 async function prepare(stamp){
  await window.unicornNativeAudio?.(true);
  if(stamp!==revision)throw new Error(t('Звонок отменён'));
  const input=await captureUnicornMicrophone(()=>stamp===revision);
  if(stamp!==revision){for(const track of input.getTracks())track.stop();throw new Error(t('Звонок отменён'));}
  stream=input;
  const config=await api('call-config');
  if(stamp!==revision)throw new Error(t('Звонок отменён'));
  const rtc=new RTCPeerConnection(config);
  connection=rtc;
  for(const track of stream.getTracks())rtc.addTrack(track,stream);
  rtc.ontrack=event=>{
   audio.srcObject=event.streams[0]||new MediaStream([event.track]);
   audio.play().catch(()=>{audio.controls=true;});
  };
  rtc.onconnectionstatechange=()=>{
   if(stamp!==revision)return;
   if(rtc.connectionState==='connected')show(t('Звонок с ')+other(), t('Соединение установлено'));
   if(rtc.connectionState==='failed'){
    status(t('Не удалось установить звук. Для этой сети может понадобиться TURN.'));
    end(true);
   }
  };
  return rtc;
 }
 function other(){
  return current?.caller===owner?(current.calleeNick||current.callee):(current?.callerNick||current?.caller||'');
 }
 async function gather(rtc,description){
  await rtc.setLocalDescription(description);
  if(rtc.iceGatheringState!=='complete'){
   await new Promise(resolve=>{
    const finish=()=>{clearTimeout(timer);rtc.removeEventListener('icegatheringstatechange',changed);resolve();};
    const changed=()=>{if(rtc.iceGatheringState==='complete')finish();};
    const timer=setTimeout(finish,6000);
    rtc.addEventListener('icegatheringstatechange',changed);
   });
  }
  return JSON.stringify(rtc.localDescription);
 }
 async function unpack(signal,account,peer,sender){
  return JSON.parse(await secureChat.decrypt(signal,account,peer,sender,await getDevice()));
 }
 async function start(){
  if(!supported()||busy||current||identity().recording)return;
  const {account,peer,label,group}=identity();
  if(!account||!peer||group)return;
  busy=true;owner=account;
  const stamp=++revision;
  show(t('Звонок с ')+label,t('Подключаем микрофон…'));
  try{
   const rtc=await prepare(stamp);
   const payload=await gather(rtc,await rtc.createOffer());
   const signal=await encryptFor(payload,account,peer);
   if(stamp!==revision)return;
   const {call}=await api('calls',{action:'start',peer,signal});
   if(stamp!==revision){
    if(identity().account===account)await api('calls',{action:'end',id:call.id}).catch(()=>{});
    return;
   }
   current=call;busy=false;show(t('Звонок с ')+label,t('Ожидаем ответа…'));
  }catch(error){if(stamp===revision){reset();captureError(error);}}
 }
 async function accept(){
  if(!current||busy||current.callee!==owner)return;
  if(identity().recording){status(t('Завершите запись голосового сообщения.'));return;}
  const incoming=current, account=owner, stamp=revision;
  busy=true;show(t('Звонок от ')+(incoming.callerNick||incoming.caller),t('Подключаем микрофон…'));
  try{
   const rtc=await prepare(stamp);
   await rtc.setRemoteDescription(await unpack(incoming.offer,account,incoming.caller,incoming.caller));
   const payload=await gather(rtc,await rtc.createAnswer());
   const signal=await encryptFor(payload,account,incoming.caller);
   if(stamp!==revision)return;
   const {call}=await api('calls',{action:'accept',id:incoming.id,signal});
   if(stamp!==revision)return;
   current=call;busy=false;show(t('Звонок с ')+(incoming.callerNick||incoming.caller),rtc.connectionState==='connected'?t('Соединение установлено'):t('Соединяемся…'));
  }catch(error){
   if(stamp!==revision)return;
   captureError(error);
   if(error.microphone){
    window.unicornNativeAudio?.(false);
    busy=false;show(t('Звонок от ')+(incoming.callerNick||incoming.caller),t('Микрофон недоступен. Попробуйте принять снова.'),true);
   }else await end(true);
  }
 }
 async function poll(){
  const account=identity().account;
  if(!supported()||!account||busy||polling)return;
  const stamp=revision;
  polling=true;
  try{
   const path=current?'calls?id='+current.id:'calls';
   const result=await api(path).catch(()=>null);
   if(!result)return;
   const {call}=result;
   if(stamp!==revision||identity().account!==account)return;
   if(!call||call.phase==='ended'){
    if(current){reset();status(t('Звонок завершён'));}
    return;
   }
   if(!current){
    if(call.callee!==account||call.phase!=='ringing')return;
    current=call;owner=account;
    show(t('Звонок от ')+(call.callerNick||call.caller),t('Входящий аудиозвонок'),true);return;
   }
   if(call.phase==='active'&&current.phase==='ringing'&&call.caller===account&&connection){
    const rtc=connection;
    const answer=await unpack(call.answer,account,call.callee,call.callee);
    if(stamp!==revision)return;
    await rtc.setRemoteDescription(answer);
    if(stamp!==revision)return;
    current=call;show(t('Звонок с ')+(call.calleeNick||call.callee),rtc.connectionState==='connected'?t('Соединение установлено'):t('Соединяемся…'));
   }
  }catch(error){
   if(stamp===revision&&current&&error.status!==401&&connection?.signalingState==='have-local-offer'){
    status(error.message);await end(true);
   }
  }finally{polling=false;}
 }
 el('callButton').onclick=start;
 el('acceptCall').onclick=accept;
 el('endCall').onclick=()=>end();
 el('muteCall').onclick=()=>{
  const track=stream?.getAudioTracks()[0];
  if(track){track.enabled=!track.enabled;el('muteCall').textContent=track.enabled?t('Выключить микрофон'):t('Включить микрофон');}
 };
 window.addEventListener('pagehide',()=>{
  if(current?.id&&owner===identity().account){
   fetch('/api/calls',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'end',id:current.id}),keepalive:true}).catch(()=>{});
  }
  reset();
 });
 setInterval(poll,1300);
 return {reset,updateButton,end,inUse:()=>busy||!!current};
};

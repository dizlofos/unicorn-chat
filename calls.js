'use strict';

const retryableAudio=error=>['NotReadableError','AbortError'].includes(error?.name);
 window.captureUnicornMicrophone=async (isCurrent,noiseSuppression=true)=>{
  const media=navigator.mediaDevices;
  try{
   return await media.getUserMedia({audio:{echoCancellation:true,noiseSuppression,autoGainControl:true}});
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
window.createUnicornCalls=({api,identity,getDevice,keysFor,status})=>{
 const el=id=>document.getElementById(id);
 const dialog=el('videoCallDialog'), grid=el('videoCallGrid'), button=el('callButton');
 const mediaDevices=navigator.mediaDevices;
 const supported=()=>typeof RTCPeerConnection==='function'&&Boolean(mediaDevices?.getUserMedia);
 const links=new Map(), tiles=new Map();
 const kinds=['audio','video','video'];
 const names=['mic','camera','screen'];
 let state=null, incoming=null, available=null, pending=false, polling=false, revision=0, ack=0;
 let input=null, camera=null, screen=null, iceConfig=null, cameraHelp='';
 let noisePreference=localStorage.getItem('unicorn-call-noise')!=='0', changingNoise=false;
 const acquiring=new Set();

 function message(text=''){el('videoCallStatus').textContent=text;}
 function showCameraHelp(text=''){
  cameraHelp=text;
  el('videoCameraHelpText').textContent=text;
  el('videoCameraHelp').hidden=!text;
  el('videoCameraBrowser').hidden=!text||!window.unicornOpenBrowser;
 }
 function cameraFailure(error){
  if(['NotAllowedError','PermissionDeniedError','SecurityError'].includes(error?.name))
   return t(window.unicornOpenBrowser
    ?'Разрешите камеру в настройках Android: Приложения → Unicorn Chat → Разрешения → Камера. Затем снова нажмите «Камера».'
    :'Разрешите камеру для этого сайта в настройках браузера. Затем снова нажмите «Камера».');
  if(['NotFoundError','DevicesNotFoundError'].includes(error?.name))
   return t('Камера не найдена. Проверьте, доступна ли она на телефоне.');
  if(['NotReadableError','AbortError','TrackStartError'].includes(error?.name))
   return t('Камера не запускается. Закройте другие приложения, которые её используют, и попробуйте снова.');
  return t('Не удалось включить камеру');
 }
 function open(){
  if(!dialog.open)dialog.showModal();
 }
 function trackFor(index){
  return [input?.getAudioTracks()[0],camera?.getVideoTracks()[0],screen?.getVideoTracks()[0]][index]||null;
 }
 function updateButton(){
  const {peer,recording}=identity();
  const active=available?.chat===peer;
  button.hidden=!supported()||(!peer&&!state);
  button.disabled=recording||pending;
  button.dataset.active=String(active||Boolean(state));
  button.title=t(active?'Присоединиться к звонку':'Позвонить');
  button.setAttribute('aria-label',button.title);
 }
 function controls(){
  el('videoJoin').hidden=!!state||!incoming;
  el('videoJoin').disabled=pending;
  el('videoCallControls').hidden=!state;
  el('videoLeave').textContent=t(state?'Выйти из звонка':incoming?'Отклонить':'Закрыть');
  const mic=trackFor(0), noiseButton=el('videoNoise');
  const canSuppress=Boolean(mediaDevices?.getSupportedConstraints?.().noiseSuppression&&mic?.applyConstraints);
  noiseButton.disabled=changingNoise||!canSuppress;
  noiseButton.setAttribute('aria-pressed',String(canSuppress&&(mic.getSettings?.().noiseSuppression??noisePreference)));
  noiseButton.title=t(canSuppress?'Шумоподавление':'Шумоподавление недоступно в этом браузере');
  el('videoCamera').disabled=acquiring.has(1);
  el('videoScreen').disabled=!mediaDevices?.getDisplayMedia||acquiring.has(2);
  el('videoScreen').title=t(mediaDevices?.getDisplayMedia?'Показ экрана':'Показ экрана недоступен в этом браузере');
  for(const [id,on] of [['videoMic',trackFor(0)?.enabled],['videoCamera',camera],['videoScreen',screen]])
   el(id).setAttribute('aria-pressed',String(Boolean(on)));
  updateButton();
 }

 function makeTile(){
  const tile=document.createElement('figure');tile.className='video-call-tile';
  const fallback=document.createElement('span');fallback.className='video-call-avatar';fallback.setAttribute('aria-hidden','true');
  const label=document.createElement('figcaption');
  const video=document.createElement('video');video.autoplay=true;video.playsInline=true;video.muted=true;video.hidden=true;
  tile.append(fallback,video,label);grid.append(tile);
  return {tile,fallback,label,video};
 }
 function renderTile(key,label,track,screenTile=false){
  let entry=tiles.get(key);
  if(!entry){entry=makeTile();tiles.set(key,entry);}
  entry.label.textContent=label;
  entry.fallback.textContent=Array.from(label)[0]?.toUpperCase()||'✦';
  if(entry.track!==track){
   entry.track=track;
   entry.video.srcObject=track?new MediaStream([track]):null;
   if(track)entry.video.play().catch(()=>{});
  }
  entry.video.hidden=!track;
  entry.fallback.hidden=!!track;
  entry.tile.classList.toggle('screen-tile',screenTile);
 }
 function render(){
  const keep=new Set();
  for(const person of state?.participants||[]){
   const local=person.id===state.self, link=links.get(person.id);
   const label=person.label+(local?' · '+t('Вы'):'')+((local?trackFor(0)?.enabled:person.mic)?'':' · '+t('Микрофон выключен'));
   renderTile(person.id,label,local?trackFor(1):person.camera?link?.tracks[1]:null);
   keep.add(person.id);
   const shared=local?trackFor(2):person.screen&&link?.tracks[2];
   if(shared){
    const key=person.id+'-screen';keep.add(key);
    renderTile(key,person.label+' · '+t('Показ экрана'),shared,true);
   }
  }
  for(const [key,entry] of tiles)if(!keep.has(key)){entry.video.srcObject=null;entry.tile.remove();tiles.delete(key);}
  controls();
 }
 function stop(stream){stream?.getTracks().forEach(track=>track.stop());}
 function drop(id){
  const link=links.get(id);
  if(!link)return;
  links.delete(id);link.rtc.close();link.audio.srcObject=null;link.audio.remove();
 }
 function reset(){
  revision++;pending=false;ack=0;state=null;incoming=null;iceConfig=null;
  for(const id of links.keys())drop(id);
  stop(input);stop(camera);stop(screen);input=camera=screen=null;acquiring.clear();
  dialog.close();render();message();showCameraHelp();
  window.unicornNativeAudio?.(false);
 }
 function request(action,data={},call=state){
  return api('video-calls',{action,id:call.id,joinId:call.self,...data});
 }
 async function end(silent=false){
  const old=state, invitation=incoming;
  reset();
  try{
   if(old)await request('leave',{},old);
   else if(invitation)await request('decline',{},invitation);
  }catch(error){if(!silent&&error.status!==404)status(error.message);}
 }
 async function enter(invitation){
  const {account,peer,label,recording}=identity();
  const chat=invitation?.chat||peer;
  if(!account||!chat||pending||state||recording)return;
  pending=true;const stamp=++revision;
  el('videoCallTitle').textContent=invitation?.title||label||t('Звонок');
  open();message(t('Подключаем микрофон…'));controls();
  let captured;
  try{
   await window.unicornNativeAudio?.(true);
   if(stamp!==revision)return;
   captured=await captureUnicornMicrophone(()=>stamp===revision,noisePreference);
   if(stamp!==revision){stop(captured);return;}
   const own=await getDevice();
   const config=await api('call-config');
   if(stamp!==revision){stop(captured);return;}
   const {call}=await api('video-calls',{action:'join',id:invitation?.id,chat,key:own.id});
   if(stamp!==revision||identity().account!==account){
    stop(captured);
    if(identity().account===account)await request('leave',{},call).catch(()=>{});
    return;
   }
   input=captured;iceConfig=config;state=call;state.account=account;incoming=null;pending=false;
   el('videoCallTitle').textContent=call.title||t('Звонок');
   message();syncPeers();poll();
  }catch(error){
   stop(captured);
   if(stamp===revision){
    window.unicornNativeAudio?.(false);
    pending=false;message(error.message);controls();
    if(error.microphone&&window.unicornOpenBrowser)el('callBrowser').hidden=false;
   }
  }
 }
 function live(link){return state?.id===link.call.id&&links.get(link.person.id)===link;}
 async function queue(link,fn){
  link.work=link.work.then(async()=>{
   if(live(link))await fn();
  }).catch(error=>{
   if(live(link)&&error.status!==404)message(error.message);
  });
  return link.work;
 }
 function addLink(person){
  const rtc=new RTCPeerConnection(iceConfig);
  const audio=document.createElement('audio');audio.autoplay=true;grid.append(audio);
  const link={rtc,audio,person,call:state,tracks:[],work:Promise.resolve(),candidates:[],sendWork:Promise.resolve()};
  links.set(person.id,link);
  rtc.ontrack=event=>{
   if(!live(link))return;
   const slot=rtc.getTransceivers().indexOf(event.transceiver);
   link.tracks[slot]=event.track;
   if(slot===0){
    audio.srcObject=new MediaStream([event.track]);
    audio.play().catch(()=>{if(live(link))audio.controls=true;});
   }else render();
  };
  rtc.onicecandidate=event=>{
   if(!event.candidate||!live(link))return;
   link.candidates.push(event.candidate.toJSON());
   if(link.sentDescription)flushCandidates(link);
  };
  rtc.onconnectionstatechange=()=>{
   if(live(link)&&rtc.connectionState==='failed')
    message(person.label+' · '+t('Не удалось установить соединение. Для этой сети может понадобиться TURN.'));
  };
  if(state.self<person.id)queue(link,async()=>{
   kinds.forEach(kind=>rtc.addTransceiver(kind,{direction:'sendrecv'}));
   await replaceTracks(link);
   await rtc.setLocalDescription(await rtc.createOffer());
   await publishDescription(link);
  });
  return link;
 }
 async function replaceTracks(link){
  await Promise.all(link.rtc.getTransceivers().map((entry,index)=>entry.sender.replaceTrack(trackFor(index))));
 }
 async function sendSignal(link,data){
  if(!live(link))return;
  const call=link.call;
  const own=await getDevice();
  if(!link.key){
   const {keys}=await keysFor(call.chat);
   link.key=keys.find(key=>key.id===link.person.key&&key.name===link.person.account);
   if(!link.key)throw new Error(t('Ключ участника звонка недоступен'));
  }
  const signal=await secureChat.encrypt(JSON.stringify({id:call.id,from:call.self,to:link.person.id,...data}),
   call.account,call.chat,own,{users:[call.account,link.person.account],keys:[{id:own.id,publicKey:own.publicKey,name:call.account},link.key]});
  if(live(link))await request('signal',{to:link.person.id,signal},call);
 }
 function flushCandidates(link){
  if(link.flushTimer||!link.candidates.length)return;
  link.flushTimer=setTimeout(()=>{
   link.flushTimer=null;
   const candidates=link.candidates.splice(0,12);
   link.sendWork=link.sendWork.then(()=>sendSignal(link,{candidates})).catch(error=>{
    if(live(link)&&error.status!==404)message(error.message);
   });
   flushCandidates(link);
  },200);
 }
 async function publishDescription(link){
  await sendSignal(link,{description:link.rtc.localDescription.toJSON()});
  link.sentDescription=true;flushCandidates(link);
 }
 function receive(entry){
  const link=links.get(entry.from);
  if(!link)return;
  queue(link,async()=>{
   const call=link.call, rtc=link.rtc;
   const own=await getDevice();
   const data=JSON.parse(await secureChat.decrypt(entry.signal,call.account,call.chat,link.person.account,own));
   if(!live(link)||data.id!==call.id||data.to!==call.self||data.from!==link.person.id)return;
   const first=call.self<link.person.id;
   if(data.description?.type===(first?'answer':'offer')){
    if((first&&rtc.signalingState!=='have-local-offer')||(!first&&rtc.remoteDescription))return;
    await rtc.setRemoteDescription(data.description);
    if(!first){
     rtc.getTransceivers().forEach(entry=>{entry.direction='sendrecv';});
     await replaceTracks(link);
     await rtc.setLocalDescription(await rtc.createAnswer());
     await publishDescription(link);
    }
   }else if(Array.isArray(data.candidates)&&rtc.remoteDescription){
    for(const item of data.candidates.slice(0,12))await rtc.addIceCandidate(item);
   }
  });
 }
 function syncPeers(){
  const peers=state.participants.filter(person=>person.id!==state.self);
  for(const id of links.keys())if(!peers.some(person=>person.id===id))drop(id);
  for(const person of peers)if(!links.has(person.id))addLink(person);
  for(const entry of state.signals){
   if(entry.seq<=ack)continue;
   receive(entry);ack=entry.seq;
  }
  render();
 }
 async function poll(){
  const {account,peer}=identity();
  if(!supported()||!account||pending||polling)return;
  const stamp=revision;
  polling=true;
  try{
   const call=state;
   const query=call?'id='+call.id+'&join='+call.self+'&ack='+ack:'chat='+encodeURIComponent(peer);
   const result=await api('video-calls?'+query);
   if(stamp!==revision||account!==identity().account)return;
   if(call){
    if(!result.call){reset();status(t('Звонок завершён'));return;}
    state={...result.call,account};syncPeers();
   }else{
    available=result.available;
    if(result.incoming&&!incoming&&!identity().recording){
     incoming=result.incoming;
     el('videoCallTitle').textContent=incoming.title||t('Звонок');
     message(t('Входящий звонок'));open();
    }else if(!result.incoming&&incoming){incoming=null;dialog.close();message();}
    controls();
   }
  }catch(error){if(state&&stamp===revision)message(error.message);}
  finally{polling=false;}
 }

 let mediaUpdate=Promise.resolve();
 function syncMedia(){
  const call=state;
  if(!call)return;
  const values=Object.fromEntries(names.map((name,index)=>[name,Boolean(trackFor(index)?.enabled)]));
  mediaUpdate=mediaUpdate.catch(()=>{}).then(async()=>{
   if(state?.self!==call.self)return;
   await request('media',values,call);
  }).catch(error=>{if(state?.self===call.self)message(error.message);});
  for(const link of links.values())queue(link,()=>replaceTracks(link));
  render();
 }
 async function captureCamera(stamp){
  try{
   return await mediaDevices.getUserMedia({video:{facingMode:{ideal:'user'}},audio:false});
  }catch(error){
   if(stamp!==revision||!['NotReadableError','AbortError','OverconstrainedError'].includes(error?.name))throw error;
   await new Promise(resolve=>setTimeout(resolve,240));
   if(stamp!==revision)throw error;
   return mediaDevices.getUserMedia({video:true,audio:false});
  }
 }
 async function toggleVideo(index){
  if(!state||acquiring.has(index))return;
  const existing=index===1?camera:screen;
  if(existing){
   if(index===1)camera=null;else screen=null;
   stop(existing);syncMedia();return;
  }
  if(index===2&&!mediaDevices.getDisplayMedia)return;
  const stamp=revision;
  acquiring.add(index);controls();
  if(index===1)showCameraHelp();
  try{
   // Call getUserMedia directly from the camera tap so the host can prompt.
   const captured=await (index===1
    ?captureCamera(stamp)
    :mediaDevices.getDisplayMedia({video:true,audio:false}));
   if(stamp!==revision){stop(captured);return;}
   const track=captured.getVideoTracks()[0];
   if(!track){stop(captured);throw new Error(t('Видео недоступно'));}
   if(index===1)camera=captured;else screen=captured;
   track.addEventListener('ended',()=>{
    if((index===1?camera:screen)!==captured)return;
    if(index===1)camera=null;else screen=null;
    stop(captured);syncMedia();
   },{once:true});
   syncMedia();
  }catch(error){
   if(stamp===revision){
    if(index===1)showCameraHelp(cameraFailure(error));
    else if(error.name!=='AbortError')message(t('Не удалось начать показ экрана'));
   }
  }finally{if(stamp===revision){acquiring.delete(index);controls();}}
 }
 button.onclick=()=>{
  if(state||incoming){open();return;}
  enter(available?.chat===identity().peer?available:null);
 };
 el('videoJoin').onclick=()=>enter(incoming);
 el('videoLeave').onclick=()=>end();
 el('videoMinimize').onclick=()=>dialog.close();
 el('videoNoise').onclick=async()=>{
  const mic=trackFor(0),stamp=revision;
  if(!state||!mic||changingNoise)return;
  changingNoise=true;
  const enabled=!(mic.getSettings?.().noiseSuppression??noisePreference);
  controls();
  try{
   try{
    await mic.applyConstraints({...mic.getConstraints?.(),noiseSuppression:{exact:enabled}});
   }catch(error){
    if(error.name!=='OverconstrainedError')throw error;
   }
   if(stamp!==revision)return;
   if(mic.getSettings?.().noiseSuppression!==enabled){
    const replacement=await mediaDevices.getUserMedia({audio:{echoCancellation:true,autoGainControl:true,noiseSuppression:{exact:enabled}}});
    const next=replacement.getAudioTracks()[0];
    if(stamp!==revision){stop(replacement);return;}
    if(!next||(next.getSettings?.().noiseSuppression??enabled)!==enabled){
     stop(replacement);throw new Error('Noise suppression unavailable');
    }
    const previous=input;
    next.enabled=mic.enabled;
    input=replacement;
    syncMedia();
    stop(previous);
   }
   noisePreference=enabled;localStorage.setItem('unicorn-call-noise',enabled?'1':'0');
  }catch{if(stamp===revision)message(t('Не удалось изменить шумоподавление'));}
  finally{changingNoise=false;controls();}
 };
 el('videoMic').onclick=()=>{const track=trackFor(0);if(track){track.enabled=!track.enabled;syncMedia();}};
 el('videoCamera').onclick=()=>toggleVideo(1);
 el('videoCameraBrowser').onclick=async()=>{
  if(!window.unicornOpenBrowser)return;
  await end(true);
  window.unicornOpenBrowser();
 };
 window.addEventListener('unicorn-native-ready',()=>{if(cameraHelp)showCameraHelp(cameraHelp);});
 el('videoScreen').onclick=()=>toggleVideo(2);
 dialog.addEventListener('cancel',event=>{
  if(!state){event.preventDefault();end();}
 });
 window.addEventListener('pagehide',()=>{
  if(!state&&!pending)return;
  const call=state;
  if(call)fetch('/api/video-calls',{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({action:'leave',id:call.id,joinId:call.self}),keepalive:true}).catch(()=>{});
  reset();
 });
 setInterval(poll,1000);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)poll();});
 return {reset,end,updateButton,inUse:()=>pending||!!state};
};

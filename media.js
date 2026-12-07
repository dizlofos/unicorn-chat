'use strict';

window.unicornMediaKind=file=>{
 const type=(file.type||'').split(';')[0], name=(file.name||'').toLowerCase();
 if(type.startsWith('image/')||/\.(jpe?g|png|gif|webp|avif|heic|heif)$/.test(name))return 'image';
 if(type.startsWith('audio/')||/\.(mp3|wav|m4a|ogg|aac|flac)$/.test(name))return 'music';
 if(type.startsWith('video/')||/\.(mp4|webm|mov|m4v|3gp)$/.test(name))return 'video';
 if(type==='application/pdf'||name.endsWith('.pdf'))return 'pdf';
 return 'file';
};

window.createUnicornMedia=({identity,api,route,getDevice,openAttachment,downloadFile,attachmentAuthor,status})=>{
 const el=id=>document.getElementById(id);
 const library=el('mediaLibrary'),viewer=el('mediaViewer');
 const inlinePreviews=new Map(), previewQueue=[];
 const previewLimit=2;
 let previewsLoading=0;
 const previewObserver=new IntersectionObserver(entries=>{
  for(const entry of entries){
   if(!entry.isIntersecting)continue;
   const item=inlinePreviews.get(Number(entry.target.dataset.previewId));
   if(item?.node!==entry.target)continue;
   previewObserver.unobserve(item.node);
   previewQueue.push(item);
  }
  loadInlinePreviews();
 },{root:el('messages'),rootMargin:'220px 0px'});
 function cancelPreview(item){
  previewObserver.unobserve(item.node);
  item.controller.abort();
 }
 function retainPreviews(messages=[]){
  const keep=new Set(messages.map(message=>message.id));
  for(const [id,item] of inlinePreviews){
   if(keep.has(id))continue;
   cancelPreview(item);inlinePreviews.delete(id);
  }
 }
 function inline(message,account,peer){
  const share=JSON.stringify(message.share??null);
  const existing=inlinePreviews.get(message.id);
  if(existing&&existing.share===share)return existing.node;
  if(existing)cancelPreview(existing);
  const kind=classify(message);
  const node=document.createElement('div');node.className='inline-media';node.dataset.previewId=message.id;
  const label=t(kind==='image'?'Открыть изображение':'Открыть видео');
  const tile=button('',()=>show(message));tile.className='inline-media-frame';
  tile.setAttribute('aria-label',label);
  const hint=document.createElement('span');hint.className='inline-media-hint';hint.textContent=t('Загрузка…');
  tile.append(hint);
  if(kind==='video'){
   const play=document.createElement('span');play.className='inline-media-play';play.textContent='▶';play.setAttribute('aria-hidden','true');
   tile.append(play);
  }
  node.append(tile);
  const item={message,account,peer,kind,node,tile,hint,share,controller:new AbortController()};
  inlinePreviews.set(message.id,item);previewObserver.observe(node);
  return node;
 }
 function loadInlinePreviews(){
  while(previewsLoading<previewLimit&&previewQueue.length){
   const item=previewQueue.shift();
   if(item.controller.signal.aborted)continue;
   previewsLoading++;
   drawInline(item).finally(()=>{previewsLoading--;loadInlinePreviews();});
  }
 }
 async function imageFromBlob(blob,alt,signal){
  const image=document.createElement('img');image.alt=alt;
  const url=URL.createObjectURL(blob);
  try{
   image.src=url;
   await image.decode();
   signal.throwIfAborted();
   return image;
  }finally{URL.revokeObjectURL(url);}
 }
 function videoCover(file,signal){
  return new Promise((resolve,reject)=>{
   signal.throwIfAborted();
   const video=document.createElement('video');video.muted=true;video.playsInline=true;video.preload='auto';
   const url=URL.createObjectURL(file);
   let finished=false;
   const finish=(error,blob)=>{
    if(finished)return;
    finished=true;
    clearTimeout(timeout);signal.removeEventListener('abort',abort);
    video.onloadeddata=video.onerror=null;video.removeAttribute('src');video.load();
    URL.revokeObjectURL(url);
    if(error)reject(error);else resolve(blob);
   };
   const abort=()=>finish(signal.reason);
   const unavailable=()=>finish(new Error(t('Предпросмотр недоступен')));
   const timeout=setTimeout(unavailable,9000);
   signal.addEventListener('abort',abort,{once:true});
   video.onerror=()=>finish(new Error(video.error?.message||t('Предпросмотр недоступен')));
   video.onloadeddata=()=>{
    if(!video.videoWidth||!video.videoHeight){unavailable();return;}
    const canvas=document.createElement('canvas'), scale=Math.min(1,640/Math.max(video.videoWidth,video.videoHeight));
    canvas.width=Math.max(1,Math.round(video.videoWidth*scale));
    canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
    try{
     canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
     canvas.toBlob(blob=>{if(blob)finish(null,blob);else unavailable();},'image/jpeg',.82);
    }catch{unavailable();}
   };
   video.src=url;
   video.play().catch(()=>{});
  });
 }
 async function drawInline(item){
  const {message,account,peer,kind,tile,hint,node,controller:{signal}}=item;
  try{
   const opened=await fileOf(message,account,peer,signal);
   signal.throwIfAborted();
   attachmentAuthor(node,opened);
   if(!opened.type.startsWith(kind+'/')||opened.type==='image/svg+xml')throw new Error(t('Предпросмотр недоступен'));
   const blob=kind==='image'?opened:await videoCover(opened,signal);
   const image=await imageFromBlob(blob,kind==='image'?opened.name:'',signal);
   hint.remove();
   tile.prepend(image);
  }catch(error){
   if(!signal.aborted){hint.textContent=t('Предпросмотр недоступен');hint.title=error.message;}
  }
 }
 const sections={image:t('Изображения'),video:t('Видео'),music:t('Музыка'),voice:t('Голосовые'),pdf:'PDF',file:t('Другое')};
 let current='image',results=[],cursor=null,loading=false,sequence=0,viewerSequence=0,file=null,viewerURL=null;
 const thumbnails=new Set();
 let observer;
 const classify=message=>message.encryptedAttachment==='circle'?'video':message.encryptedAttachment||
  (message.filename?unicornMediaKind({name:message.filename,type:''}):'file');
 function button(label,fn){
  const node=document.createElement('button');node.type='button';node.className='alt';node.textContent=label;node.onclick=fn;
  return node;
 }
 function info(id,text=''){el(id).textContent=text;el(id).hidden=!text;}
 function revokeThumbnails(){
  observer?.disconnect();
  for(const url of thumbnails)URL.revokeObjectURL(url);
  thumbnails.clear();
 }
 function resetViewer(){
  viewerSequence++;
  for(const player of el('viewerContent').querySelectorAll('audio,video'))player.pause();
  el('viewerContent').replaceChildren();file=null;
  el('sendSelectedMedia').hidden=true;el('sendSelectedMedia').disabled=false;
  if(viewerURL)URL.revokeObjectURL(viewerURL);viewerURL=null;
 }
 async function fileOf(message,account,peer,signal){
  let body;
  if(message.encryptedAttachment)body=await openAttachment(message,account,peer,signal);
  else{
   const response=await fetch('/api/file/'+message.id,{signal});
   if(!response.ok)throw new Error(t('Вложение недоступно'));
   body=await response.blob();
  }
  const name=body.name||message.filename;
  if(body.name&&body.type!=='application/octet-stream')return body;
  // Some devices provide no MIME type for selected files.
  const ext=name.split('.').at(-1).toLowerCase();
  const formats={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp',avif:'image/avif',
   mp3:'audio/mpeg',wav:'audio/wav',m4a:'audio/mp4',ogg:'audio/ogg',aac:'audio/aac',flac:'audio/flac',
   mp4:'video/mp4',webm:'video/webm',mov:'video/quicktime',m4v:'video/x-m4v','3gp':'video/3gpp',
   heic:'image/heic',heif:'image/heif',pdf:'application/pdf'};
  return Object.assign(new File([body],name,{type:formats[ext]||body.type}),{forwarded:body.forwarded,duration:body.duration});
 }
 function drawPreview(opened,circular=false){
  const kind=unicornMediaKind(opened), mime=opened.type;
  if(['image','music','video'].includes(kind)&&/^(image|audio|video)\//.test(mime)&&mime!=='image/svg+xml'){
   const player=document.createElement(kind==='image'?'img':kind==='music'?'audio':'video');
   if(kind==='image')player.alt=opened.name;
   else{player.controls=true;player.preload='metadata';player.playsInline=true;}
   if(circular)player.className='circle-video';
   viewerURL=URL.createObjectURL(opened);player.src=viewerURL;
   player.onerror=()=>{if(player.isConnected)info('viewerStatus',t('Предпросмотр недоступен'));};
   el('viewerContent').append(player);info('viewerStatus');
   return true;
  }
  return false;
 }
 function previewSend(opened,send){
  resetViewer();
  const stamp=viewerSequence, button=el('sendSelectedMedia');
  el('viewerTitle').textContent=opened.name;el('downloadMedia').hidden=true;button.hidden=false;
  if(!drawPreview(opened))info('viewerStatus',t('Файл готов к отправке.'));
  viewer.showModal();
  button.onclick=async()=>{
   button.disabled=true;
   try{await send();if(stamp===viewerSequence)viewer.close();}
   catch(error){if(stamp===viewerSequence)info('viewerStatus',error.message);}
   finally{button.disabled=false;}
  };
 }
 async function show(message){
  const {account,peer}=identity();
  resetViewer();const stamp=viewerSequence;
  el('viewerTitle').textContent=t('Медиа');el('downloadMedia').hidden=true;
  info('viewerStatus',t('Открываем вложение…'));
  if(!viewer.open)viewer.showModal();
  try{
   const opened=await fileOf(message,account,peer);
   if(stamp!==viewerSequence||!viewer.open||account!==identity().account)return;
   file=opened;el('viewerTitle').textContent=opened.name;el('downloadMedia').hidden=false;
   if(!drawPreview(opened,message.encryptedAttachment==='circle'))
    info('viewerStatus',unicornMediaKind(opened)==='pdf'?t('PDF можно открыть после скачивания.'):t('Скачайте файл, чтобы открыть его.'));
  }catch(error){if(stamp===viewerSequence)info('viewerStatus',error.message);}
 }
 function render(){
  const stamp=sequence, {account,peer}=identity();
  const displayed=results.filter(item=>classify(item)===current);
  revokeThumbnails();
  const imageMessages=new Map(displayed.map(item=>[String(item.id),item]));
  if(current==='image'){
   observer=new IntersectionObserver(entries=>{
    for(const entry of entries){
     if(!entry.isIntersecting)continue;
     const tile=entry.target,message=imageMessages.get(tile.dataset.id);
     observer.unobserve(tile);
     fileOf(message,account,peer).then(opened=>{
      if(!tile.isConnected||stamp!==sequence||!library.open||!opened.type.startsWith('image/'))return;
      const image=document.createElement('img');image.className='media-thumb';image.alt=opened.name;
      const url=URL.createObjectURL(opened);thumbnails.add(url);
      image.onload=image.onerror=()=>{URL.revokeObjectURL(url);thumbnails.delete(url);};
      image.src=url;tile.querySelector('span').textContent=opened.name;tile.prepend(image);
     }).catch(()=>{});
    }
   },{root:library,rootMargin:'90px'});
  }
  el('mediaItems').replaceChildren(...displayed.map(message=>{
   const tile=button('',()=>show(message));tile.classList.add('media-item');tile.dataset.id=message.id;
   const label=document.createElement('span');
   label.textContent=message.filename||sections[current];tile.append(label);
   if(current==='image')observer.observe(tile);
   return tile;
  }));
  el('moreMedia').hidden=!cursor;
  info('mediaStatus',displayed.length?'':cursor?t('В этой порции файлов нет. Можно загрузить ещё.'):t('В этом разделе пока пусто.'));
 }
 async function load(){
  const {account,peer}=identity(), stamp=sequence;
  if(loading||!peer)return;
  loading=true;el('moreMedia').disabled=true;info('mediaStatus',t('Загрузка…'));
  try{
   const key=peer.startsWith('#')?await getDevice().catch(()=>null):null;
   const data=await api(route('media',peer)+(key?'&device='+key.id:'')+(cursor?'&before='+cursor:''));
   if(stamp!==sequence||account!==identity().account)return;
   results.push(...data.messages);cursor=data.next;render();
  }catch(error){if(stamp===sequence)info('mediaStatus',error.message);}
  finally{if(stamp===sequence){loading=false;el('moreMedia').disabled=false;}}
 }
 const tabButtons=[];
 for(const [key,title] of Object.entries(sections)){
  const tab=button(title,()=>{
   current=key;
   for(const node of tabButtons)node.setAttribute('aria-pressed',String(node===tab));
   render();
  });
  tab.dataset.section=key;tab.setAttribute('aria-pressed',String(key===current));el('mediaTabs').append(tab);tabButtons.push(tab);
 }
 el('openMedia').onclick=()=>{
  sequence++;current='image';cursor=null;results=[];loading=false;revokeThumbnails();
  for(const tab of tabButtons)tab.setAttribute('aria-pressed',String(tab.dataset.section==='image'));
  el('mediaItems').replaceChildren();el('moreMedia').hidden=true;
  library.showModal();load();
 };
 el('moreMedia').onclick=load;
 el('closeMedia').onclick=()=>library.close();
 el('closeViewer').onclick=()=>viewer.close();
 el('downloadMedia').onclick=()=>{if(file)Promise.resolve(downloadFile(file)).catch(error=>status(error.message));};
 viewer.onclose=resetViewer;
 library.onclose=()=>{sequence++;loading=false;revokeThumbnails();};
 return {show,inline,retainPreviews,previewSend,close:()=>{retainPreviews();if(viewer.open)viewer.close();if(library.open)library.close();}};
};

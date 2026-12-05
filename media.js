'use strict';

window.unicornMediaKind=file=>{
 const type=file.type.split(';')[0], name=file.name.toLowerCase();
 if(type.startsWith('image/')||/\.(jpe?g|png|gif|webp|avif|heic|heif)$/.test(name))return 'image';
 if(type.startsWith('audio/')||/\.(mp3|wav|m4a|ogg|aac|flac)$/.test(name))return 'music';
 if(type.startsWith('video/')||/\.(mp4|webm|mov|m4v|3gp)$/.test(name))return 'video';
 if(type==='application/pdf'||name.endsWith('.pdf'))return 'pdf';
 return 'file';
};

window.createUnicornMedia=({identity,api,route,getDevice,openAttachment,downloadFile,status})=>{
 const el=id=>document.getElementById(id);
 const library=el('mediaLibrary'),viewer=el('mediaViewer');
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
 async function fileOf(message,account,peer){
  if(message.encryptedAttachment)return openAttachment(message,account,peer);
  const response=await fetch('/api/file/'+message.id);
  if(!response.ok)throw new Error(t('Вложение недоступно'));
  const body=await response.blob();
  // Old file messages have no recorded MIME type.
  const ext=message.filename.split('.').at(-1).toLowerCase();
  const formats={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp',avif:'image/avif',
   mp3:'audio/mpeg',wav:'audio/wav',m4a:'audio/mp4',ogg:'audio/ogg',aac:'audio/aac',flac:'audio/flac',
   mp4:'video/mp4',webm:'video/webm',mov:'video/quicktime',pdf:'application/pdf'};
  return new File([body],message.filename,{type:formats[ext]||body.type});
 }
 function drawPreview(opened,circular=false){
  const kind=unicornMediaKind(opened), mime=opened.type;
  if(['image','music','video'].includes(kind)&&/^(image|audio|video)\//.test(mime)&&mime!=='image/svg+xml'){
   const player=document.createElement(kind==='image'?'img':kind==='music'?'audio':'video');
   if(kind==='image')player.alt=opened.name;
   else{player.controls=true;player.preload='metadata';player.playsInline=true;}
   if(circular)player.className='circle-video';
   viewerURL=URL.createObjectURL(opened);player.src=viewerURL;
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
 return {show,previewSend,close:()=>{if(viewer.open)viewer.close();if(library.open)library.close();}};
};

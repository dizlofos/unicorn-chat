'use strict';

window.secureChat=(()=>{
 const encode=new TextEncoder(), decode=new TextDecoder();
 function b64(buffer){
  const view=new Uint8Array(buffer);
  let binary='';
  for(let offset=0;offset<view.length;offset+=8192)binary+=String.fromCharCode(...view.subarray(offset,offset+8192));
  return btoa(binary).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
 }
 function bytes(value){
  const binary=atob(value.replaceAll('-','+').replaceAll('_','/'));
  const output=new Uint8Array(binary.length);
  for(let i=0;i<binary.length;i++)output[i]=binary.charCodeAt(i);
  return output;
 }
 const algorithm={name:'ECDH',namedCurve:'P-256'};
 const random=length=>crypto.getRandomValues(new Uint8Array(length));
 const context=(me,peer)=>JSON.stringify(peer.startsWith('#')?[peer]:[me,peer].sort());

 function keyStore(){
  return new Promise((resolve,reject)=>{
   const request=indexedDB.open('UnicornChatKeys',1);
   request.onupgradeneeded=()=>request.result.createObjectStore('devices');
   request.onsuccess=()=>resolve(request.result);
   request.onerror=()=>reject(request.error);
  });
 }
 async function dbKey(account,entry){
  const database=await keyStore();
  try{
   return await new Promise((resolve,reject)=>{
    const tx=database.transaction('devices',entry?'readwrite':'readonly');
    const store=tx.objectStore('devices');
    const request=entry?store.add(entry,account):store.get(account);
    tx.oncomplete=()=>resolve(request.result);
    tx.onerror=()=>reject(tx.error);
   });
  }finally{database.close();}
 }
 async function device(account,request){
  if(!crypto.subtle)throw new Error(t('Для шифрования откройте чат по HTTPS'));
  let keys=await dbKey(account);
  if(!keys){
   const generated=await crypto.subtle.generateKey(algorithm,false,['deriveBits']);
   keys={privateKey:generated.privateKey,publicKey:await crypto.subtle.exportKey('jwk',generated.publicKey)};
   try{await dbKey(account,keys);}catch(error){
    if(error.name!=='ConstraintError')throw error;
    keys=await dbKey(account);
   }
  }
  const {id}=await request('device-key',keys.publicKey);
  return {...keys,id};
 }
 async function wrappingKey(privateKey,publicKey,salt,info){
  const peer=await crypto.subtle.importKey('jwk',publicKey,algorithm,false,[]);
  const shared=await crypto.subtle.deriveBits({name:'ECDH',public:peer},privateKey,256);
  const material=await crypto.subtle.importKey('raw',shared,'HKDF',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt,info},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
 }
 async function encrypt(payload,me,peer,own,participants){
  const {users,keys}=participants;
  if(!peer.startsWith('#')&&users.some(name=>!keys.some(key=>key.name===name)))
   throw new Error(t('Каждому участнику нужно открыть обновлённый чат хотя бы один раз'));
  if(!keys.some(key=>key.id===own.id))throw new Error(t('Ключ этого устройства ещё не зарегистрирован'));
  const messageKey=random(32), iv=random(12);
  const aad=encode.encode('UnicornChat v2'+context(me,peer)+JSON.stringify(me));
  const contentKey=await crypto.subtle.importKey('raw',messageKey,'AES-GCM',false,['encrypt']);
  const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},contentKey,typeof payload==='string'?encode.encode(payload):payload);
  const boxes=await Promise.all(keys.map(async receiver=>{
   const wrapIV=random(12), info=encode.encode('UnicornChat key v2:'+receiver.id);
   const wrap=await wrappingKey(own.privateKey,receiver.publicKey,iv,info);
   const wrapped=await crypto.subtle.encrypt({name:'AES-GCM',iv:wrapIV,additionalData:aad},wrap,messageKey);
   return [receiver.id,b64(wrapIV),b64(wrapped)];
  }));
  const {x,y}=own.publicKey;
  return 'uc2:'+b64(encode.encode(JSON.stringify({iv:b64(iv),data:b64(data),sender:{kty:'EC',crv:'P-256',x,y},boxes})));
 }
 async function unpackKey(parsed,me,peer,sender,own,share){
  const original=parsed.boxes.find(entry=>entry[0]===own.id);
  const box=original||share?.box;
  if(!box||box[0]!==own.id)throw new Error(t('Нет ключа для этого устройства'));
  const [id,nonce,wrapped]=box, iv=bytes(parsed.iv);
  const aad=encode.encode('UnicornChat v2'+context(me,peer)+JSON.stringify(sender));
  const wrap=await wrappingKey(own.privateKey,original?parsed.sender:share.sender,iv,encode.encode('UnicornChat key v2:'+id));
  const raw=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(nonce),additionalData:aad},wrap,bytes(wrapped));
  return {raw,iv,aad};
 }
 const parse=envelope=>JSON.parse(decode.decode(bytes(envelope.slice(4))));
 async function decryptBytes(envelope,me,peer,sender,own,share){
  const parsed=parse(envelope);
  const {raw,iv,aad}=await unpackKey(parsed,me,peer,sender,own,share);
  const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt']);
  return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:aad},key,bytes(parsed.data)));
 }
 async function shareKeys(envelope,me,peer,sender,own,receivers){
  const {raw,iv,aad}=await unpackKey(parse(envelope),me,peer,sender,own);
  return Promise.all(receivers.map(async receiver=>{
   const nonce=random(12);
   const wrap=await wrappingKey(own.privateKey,receiver.publicKey,iv,encode.encode('UnicornChat key v2:'+receiver.id));
   return [receiver.id,b64(nonce),b64(await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:aad},wrap,raw))];
  }));
 }
 async function decrypt(...args){return decode.decode(await decryptBytes(...args));}
 async function packFile(file,metadata={}){
  const header=encode.encode(JSON.stringify({name:file.name,type:file.type,forwarded:metadata.forwarded,duration:metadata.duration,pack:metadata.pack})+'\n');
  let data;
  try{data=new Uint8Array(await file.arrayBuffer());}
  catch{throw new Error(t('Не удалось прочитать файл. Сохраните его на телефоне и выберите снова.'));}
  const packed=new Uint8Array(header.length+data.length);
  packed.set(header);packed.set(data,header.length);return packed;
 }
 async function unpackFile(...args){
  const data=await decryptBytes(...args), split=data.indexOf(10);
  if(split<0||split>4096)throw new Error(t('Вложение повреждено'));
  const {name,type,forwarded,duration,pack}=JSON.parse(decode.decode(data.subarray(0,split)));
  const baseType=typeof type==='string'?type.split(';')[0]:'';
  const safeType=['image/jpeg','image/webp','image/png','audio/webm','audio/ogg','audio/mp4','audio/mpeg','audio/wav','audio/aac','audio/flac','audio/x-m4a','video/webm','video/mp4','video/quicktime','image/gif','image/avif','image/heic','image/heif','video/3gpp','video/x-m4v','application/pdf'].includes(baseType)
   ?baseType:'application/octet-stream';
  const file=new File([data.subarray(split+1)],typeof name==='string'&&name?name:'UnicornChat',{type:safeType});
  return Object.assign(file,{pack:typeof pack==='string'&&/^[a-f0-9]{32}$/.test(pack)?pack:null,forwarded:typeof forwarded==='string'?forwarded.slice(0,60):null,
   duration:Number.isFinite(duration)&&duration>=0&&duration<=180?duration:null});
 }
 return {device,encrypt,decrypt,packFile,unpackFile,shareKeys};
})();

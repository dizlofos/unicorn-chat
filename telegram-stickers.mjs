import { Buffer } from 'node:buffer';

export const telegramImportAvailable=Boolean(process.env.TELEGRAM_BOT_TOKEN);
export const stickerImportLimit=120;
export const stickerImportBytes=20*1024*1024;
export const stickerFileLimit=512*1024;
let activeImports=0;
const accountsImporting=new Set();

export function telegramPackName(value){
 if(typeof value!=='string')return null;
 const match=value.trim().match(/^(?:(?:https:\/\/)?(?:t\.me|telegram\.me)\/addstickers\/)?([a-z][a-z0-9_]{0,63})\/?(?:\?[^#]*)?$/i);
 return match?.[1]||null;
}
export function stickerMime(file){
 if(file.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return 'image/png';
 if(file.subarray(0,3).equals(Buffer.from('ffd8ff','hex')))return 'image/jpeg';
 if(file.toString('ascii',0,4)==='RIFF'&&file.toString('ascii',8,12)==='WEBP')return 'image/webp';
 if(['GIF87a','GIF89a'].includes(file.toString('ascii',0,6)))return 'image/gif';
 if(file.subarray(0,4).equals(Buffer.from('1a45dfa3','hex'))&&file.subarray(0,128).includes(Buffer.from('4282847765626d','hex')))return 'video/webm';
 return null;
}
async function boundedResponse(response,max){
 if(!response.ok||!response.body)throw new Error('Telegram response failed');
 const chunks=[];
 let total=0;
 for await(const chunk of response.body){
  total+=chunk.length;
  if(total>max)throw new Error('Telegram response too large');
  chunks.push(chunk);
 }
 return Buffer.concat(chunks,total);
}
export async function telegramStickers(name,account,fail){
 if(!telegramImportAvailable)fail(503,'Импорт по ссылке требует настройки бота Telegram');
 if(accountsImporting.has(account)||activeImports>=2)fail(429,'Импорт уже идёт. Попробуйте чуть позже.');
 const root='https://api.telegram.org', token=process.env.TELEGRAM_BOT_TOKEN;
 const deadline=AbortSignal.timeout(45000);
 const get=async(url,max)=>boundedResponse(await fetch(url,{redirect:'error',signal:AbortSignal.any([deadline,AbortSignal.timeout(8000)])}),max);
 const call=async(method,params)=>{
  const result=JSON.parse(await get(root+'/bot'+token+'/'+method+'?'+new URLSearchParams(params),512*1024));
  return result.ok?result.result:null;
 };
 const download=async(id)=>{
  if(!id)return null;
  const file=await call('getFile',{file_id:id});
  if(!file?.file_path||file.file_size>stickerFileLimit||!/^[a-zA-Z0-9_/-]+\.(?:webp|png|jpe?g|gif|webm)$/i.test(file.file_path))return null;
  return get(root+'/file/bot'+token+'/'+file.file_path,stickerFileLimit);
 };
 accountsImporting.add(account);activeImports++;
 try{
  const set=await call('getStickerSet',{name});
  if(!Array.isArray(set?.stickers))fail(404,'Пак Telegram не найден');
  if(set.stickers.length>stickerImportLimit)fail(413,'В паке Telegram больше 120 стикеров');
  let converted=0,skipped=0,total=0;
  const results=new Array(set.stickers.length);
  for(let offset=0;offset<set.stickers.length;offset+=6){
   await Promise.all(set.stickers.slice(offset,offset+6).map(async(sticker,index)=>{
    let media=sticker.is_animated?null:await download(sticker.file_id);
    if(!media||!stickerMime(media)){
     media=await download(sticker.thumbnail?.file_id);
     if(!media||!stickerMime(media)?.startsWith('image/')){skipped++;return;}
     converted++;
    }
    total+=media.length;
    if(total>stickerImportBytes)fail(413,'Пак превышает 20 МБ');
    results[offset+index]=media;
   }));
  }
  return {title:String(set.title||name).trim().slice(0,48)||name.slice(0,48),files:results.filter(Boolean),converted,skipped};
 }catch(error){
  if(error.status)throw error;
  fail(502,'Не удалось загрузить пак из Telegram');
 }finally{
  activeImports--;accountsImporting.delete(account);
 }
}

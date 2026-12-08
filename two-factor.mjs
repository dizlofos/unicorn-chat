import {createCipheriv,createDecipheriv,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';

const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function authenticatorKey(bytes){
 let bits=0, value=0, result='';
 for(const byte of bytes){
  value=(value<<8)|byte;
  bits+=8;
  while(bits>=5){
   bits-=5;
   result+=alphabet[(value>>>bits)&31];
  }
 }
 if(bits)result+=alphabet[(value<<(5-bits))&31];
 return result;
}

export function codeStep(secret,code,time=Date.now()){
 if(typeof code!=='string'||!/^\d{6}$/.test(code))return null;
 const current=Math.floor(time/30000);
 for(const step of [current,current-1,current+1]){
  const counter=Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash=createHmac('sha1',secret).update(counter).digest();
  const expected=String((hash.readUInt32BE(hash.at(-1)&15)&0x7fffffff)%1000000).padStart(6,'0');
  if(timingSafeEqual(Buffer.from(expected),Buffer.from(code)))return step;
 }
 return null;
}

export function authenticatorVault(path){
 let key;
 function load(create){
  if(key)return key;
  try{key=readFileSync(path);}
  catch(error){
   if(error.code!=='ENOENT'||!create)throw error;
   try{writeFileSync(path,randomBytes(32),{flag:'wx',mode:0o600});}
   catch(writeError){if(writeError.code!=='EEXIST')throw writeError;}
   key=readFileSync(path);
  }
  if(key.length!==32){key=undefined;throw new Error('Invalid authenticator encryption key');}
  return key;
 }
 return {
  seal(account,secret){
   const nonce=randomBytes(12);
   const cipher=createCipheriv('aes-256-gcm',load(true),nonce);
   cipher.setAAD(Buffer.from(account));
   const encrypted=Buffer.concat([cipher.update(secret),cipher.final()]);
   return 'v1.'+Buffer.concat([nonce,cipher.getAuthTag(),encrypted]).toString('base64url');
  },
  open(account,stored){
   // Older versions stored the authenticator seed as hexadecimal.
   if(/^(?:[\da-f]{2})+$/i.test(stored))return Buffer.from(stored,'hex');
   if(!stored.startsWith('v1.'))throw new Error('Unknown authenticator seed format');
   const data=Buffer.from(stored.slice(3),'base64url');
   const decipher=createDecipheriv('aes-256-gcm',load(false),data.subarray(0,12));
   decipher.setAAD(Buffer.from(account));
   decipher.setAuthTag(data.subarray(12,28));
   return Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]);
  }
 };
}

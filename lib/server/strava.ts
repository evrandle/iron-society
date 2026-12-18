import { createCipheriv,createDecipheriv,randomBytes } from "node:crypto";
import { z } from "zod";
import { Problem } from "./db";

export const stravaActivity=z.object({
  id:z.number().int().positive().safe(),name:z.string().trim().min(1).max(1000),sport_type:z.string().min(1).max(100),
  start_date:z.iso.datetime({offset:true}),moving_time:z.number().int().min(0).max(86400),distance:z.number().min(0).max(1_000_000),
});
const stravaToken=z.object({access_token:z.string().min(1).max(1024),refresh_token:z.string().min(1).max(1024),
  expires_at:z.number().int().positive(),athlete:z.object({id:z.number().int().positive().safe()}).optional()});
export const stravaEvent=z.object({subscription_id:z.number().int().positive(),owner_id:z.number().int().positive().safe(),
  object_id:z.number().int().positive().safe(),object_type:z.enum(["athlete","activity"]),aspect_type:z.enum(["create","update","delete"]),
  event_time:z.number().int().positive(),updates:z.record(z.string(),z.unknown()).default({})});
export type StravaEvent=z.infer<typeof stravaEvent>;
type TokenPair={access:string;refresh:string};
const key=()=>{
  const value=process.env.IRON_CONNECTION_KEY;
  return value&&/^[a-f0-9]{64}$/i.test(value)?Buffer.from(value,"hex"):null;
};
export function stravaConfig(){
  const id=process.env.IRON_STRAVA_CLIENT_ID,secret=process.env.IRON_STRAVA_CLIENT_SECRET,callback=process.env.IRON_STRAVA_CALLBACK;
  if(!id||!secret||!callback||!key())return null;
  try{
    const url=new URL(callback),demo=process.env.IRON_DEMO==="1";
    const test=demo&&process.env.IRON_STRAVA_TEST_ORIGIN?new URL(process.env.IRON_STRAVA_TEST_ORIGIN):null;
    if((url.protocol!=="https:"&&!(demo&&url.hostname==="127.0.0.1"&&url.protocol==="http:"))||
      url.pathname!=="/api/strava-callback"||url.search||url.hash||url.username||url.password||
      (test&&(!["127.0.0.1","::1","[::1]"].includes(test.hostname)||test.protocol!=="http:"||test.username||test.password)))return null;
    return {id,secret,callback:url.href,origin:test?.origin??"https://www.strava.com"};
  }catch{return null;}
}
export function seal(tokens:TokenPair,scope:string){
  const secret=key();
  if(!secret)throw new Problem(503,"Connection encryption is unavailable.");
  const nonce=randomBytes(12),cipher=createCipheriv("aes-256-gcm",secret,nonce);
  cipher.setAAD(Buffer.from(scope));
  const ciphertext=Buffer.concat([cipher.update(JSON.stringify(tokens)),cipher.final()]);
  return Buffer.concat([nonce,cipher.getAuthTag(),ciphertext]).toString("base64url");
}
export function unseal(payload:string,scope:string):TokenPair{
  try{
    const secret=key();
    if(!secret)throw new Error();
    const buffer=Buffer.from(payload,"base64url"),cipher=createDecipheriv("aes-256-gcm",secret,buffer.subarray(0,12));
    cipher.setAAD(Buffer.from(scope));cipher.setAuthTag(buffer.subarray(12,28));
    return z.object({access:z.string(),refresh:z.string()}).parse(JSON.parse(Buffer.concat([cipher.update(buffer.subarray(28)),cipher.final()]).toString()));
  }catch{throw new Problem(503,"Connection credentials could not be opened.");}
}
export class ProviderError extends Error {
  constructor(public status:number,public retry:number){super("Strava returned an unsuccessful response.");}
}
export const config=()=>stravaConfig()??(()=>{throw new Problem(503,"Strava is not configured.");})();
export function authorizeStrava(state:string){
  const c=config();
  const query=new URLSearchParams({client_id:c.id,redirect_uri:c.callback,response_type:"code",approval_prompt:"auto",scope:"read,activity:read",state});
  return new URL(`/oauth/authorize?${query}`,c.origin).href;
}
async function request(path:string,init:RequestInit={}){
  const response=await fetch(new URL(path,config().origin),{...init,redirect:"error",signal:AbortSignal.timeout(6000),cache:"no-store"});
  if(!response.ok){
    const retry=Number(response.headers.get("retry-after"));
    throw new ProviderError(response.status,Number.isFinite(retry)&&retry>0?Math.min(retry,86400):900);
  }
  return response;
}
export async function exchangeStrava(value:{code:string}|{refresh_token:string}){
  const c=config();
  return stravaToken.parse(await (await request("/oauth/token",{method:"POST",body:new URLSearchParams({
    client_id:c.id,client_secret:c.secret,grant_type:"code" in value?"authorization_code":"refresh_token",...value,
  })})).json());
}
export async function stravaAPI(path:string,token:string,method="GET"){
  const r=await request(path,{method,headers:{Authorization:`Bearer ${token}`}});
  return r.status===204?null:r.json();
}

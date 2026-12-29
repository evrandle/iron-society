import { timingSafeEqual } from "node:crypto";
import { z } from "zod";

const privateChat=z.object({id:z.number().int().positive().safe(),type:z.literal("private")});
const sender=z.object({id:z.number().int().positive().safe(),is_bot:z.boolean().optional()});
const message=z.object({chat:privateChat,from:sender,text:z.string().optional(),caption:z.string().optional(),
  contact:z.object({phone_number:z.string().max(64),user_id:z.number().int().positive().safe().optional()}).optional(),
  photo:z.array(z.object({file_id:z.string().regex(/^[\w-]{1,256}$/),file_size:z.number().int().positive().optional(),
    width:z.number().int().positive(),height:z.number().int().positive()})).max(10).optional()});
const update=z.object({update_id:z.number().int().nonnegative().safe(),message:message.optional(),
  callback_query:z.object({id:z.string().max(128),from:sender,message:z.object({chat:privateChat}),data:z.string().max(64)}).optional()});
export type TelegramUpdate=NonNullable<ReturnType<typeof parseTelegramUpdate>>;

export function parseTelegramUpdate(body:unknown){
  const result=update.safeParse(body);
  if(!result.success)return;
  const {update_id,message:m,callback_query:q}=result.data;
  const chat=q?.message.chat??m?.chat,from=q?.from??m?.from;
  if(!chat||!from||from.is_bot||chat.id!==from.id)return;
  return {id:update_id,chat:chat.id,text:m?.text,caption:m?.caption,photo:m?.photo,
    contact:m?.contact,ownContact:m?.contact?.user_id===from.id,callback:q};
}

export function telegramPhone(value:string){
  const compact=value.trim().replace(/[\s().-]/g,"");
  const normalized=compact.startsWith("+")?compact:"+"+compact;
  return /^\+[1-9]\d{7,14}$/.test(normalized)?normalized:undefined;
}

export function telegramConfig(env=process.env){
  const token=env.IRON_TELEGRAM_BOT_TOKEN,secret=env.IRON_TELEGRAM_WEBHOOK_SECRET;
  if(!token||!/^\d+:[\w-]+$/.test(token)||!secret||!/^[\w-]{32,256}$/.test(secret))return;
  const origin=URL.parse(env.IRON_PUBLIC_URL||env.RENDER_EXTERNAL_URL||"");
  if(!origin||origin.username||origin.password||origin.pathname!=="/"||origin.search||origin.hash||
    (origin.protocol!=="https:"&&!(env.IRON_DEMO==="1"&&origin.protocol==="http:"&&origin.hostname==="127.0.0.1")))return;
  const test=env.IRON_DEMO==="1"&&env.IRON_DEPLOYMENT!=="production"&&env.IRON_TELEGRAM_TEST_ORIGIN;
  const api=test?URL.parse(test):new URL("https://api.telegram.org");
  if(!api||(test&&(api.hostname!=="127.0.0.1"||api.protocol!=="http:"||api.username||api.password)))return;
  return {token,secret,origin,api};
}
export type TelegramConfig=NonNullable<ReturnType<typeof telegramConfig>>;

export function telegramSecretMatches(expected:string,value:string|null){
  const a=Buffer.from(expected),b=Buffer.from(value??"");
  return a.length===b.length&&timingSafeEqual(a,b);
}

export async function readTelegramBody(request:Pick<Body,"body">,limit:number){
  const reader=request.body?.getReader();
  if(!reader)return null;
  const chunks:Uint8Array[]=[];
  let size=0;
  while(true){
    const {value,done}=await reader.read();
    if(done)return Buffer.concat(chunks,size);
    size+=value.length;
    if(size>limit){await reader.cancel();return null;}
    chunks.push(value);
  }
}

export type TelegramButton={text:string;callback_data:string};
export type TelegramReply={text:string;buttons?:TelegramButton[][];contactKeyboard?:"request"|"remove"};
export async function telegramRequest(config:TelegramConfig,method:string,body:object|FormData){
  const multipart=body instanceof FormData;
  const response=await fetch(new URL("/bot"+config.token+"/"+method,config.api),{
    method:"POST",redirect:"error",signal:AbortSignal.timeout(8000),
    headers:multipart?undefined:{"Content-Type":"application/json"},body:multipart?body:JSON.stringify(body)
  });
  if(!response.ok)throw new Error("Telegram request failed.");
  const data=await response.json();
  if(!data.ok)throw new Error("Telegram request failed.");
  return data.result as unknown;
}

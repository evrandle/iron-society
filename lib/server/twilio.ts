import { createHmac,timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { isProductionDeployment } from "../../scripts/production-config.mjs";

export const phoneNumber=z.string().trim().regex(/^\+[1-9][0-9]{7,14}$/,"Enter a phone number with its country code, like +12025550123.");

export function smsConfig(env=process.env){
  const production=isProductionDeployment(env);
  const fake=!production&&(env.IRON_SMS_MODE==="fake"||(!env.IRON_SMS_MODE&&env.IRON_DEMO==="1"));
  const rawUrl=env.IRON_PUBLIC_URL||env.RENDER_EXTERNAL_URL||(fake?"http://localhost:3100":"");
  let origin:URL;
  try{origin=new URL(rawUrl);}catch{return;}
  if(origin.username||origin.password||origin.pathname!=="/"||origin.search||origin.hash||
    (origin.protocol!=="https:"&&!(fake&&origin.protocol==="http:")))return;
  const authToken=env.TWILIO_AUTH_TOKEN?.trim()||(fake?"iron-demo-sms":undefined);
  const from=phoneNumber.safeParse(env.TWILIO_FROM_NUMBER||(fake?"+12025550100":undefined));
  if(!authToken||!from.success)return;
  if(fake)return {mode:"fake" as const,origin,authToken,from:from.data};
  const account=env.TWILIO_ACCOUNT_SID?.trim(),key=env.TWILIO_API_KEY_SID?.trim(),secret=env.TWILIO_API_KEY_SECRET?.trim();
  if((env.IRON_SMS_MODE&&env.IRON_SMS_MODE!=="twilio")||!account||!/^AC[\da-f]{32}$/i.test(account)||!key||!secret)return;
  return {mode:"twilio" as const,origin,authToken,from:from.data,account,key,secret};
}
export type SmsConfig=NonNullable<ReturnType<typeof smsConfig>>;

export function validTwilioSignature(url:string,params:URLSearchParams,signature:string,token:string){
  let signed=url;
  for(const name of [...new Set(params.keys())].sort()){
    for(const value of [...new Set(params.getAll(name))].sort())signed+=name+value;
  }
  const expected=Buffer.from(createHmac("sha1",token).update(signed).digest("base64"));
  const supplied=Buffer.from(signature);
  return expected.length===supplied.length&&timingSafeEqual(expected,supplied);
}

export async function sendSmsCode(config:SmsConfig,phone:string,code:string){
  if(config.mode==="fake"){
    console.info(`[iron sms sandbox] Verification code: ${code}`);
    return true;
  }
  try{
    const response=await fetch(`https://api.twilio.com/2010-04-01/Accounts/${config.account}/Messages.json`,{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(8000),
      headers:{"Authorization":`Basic ${Buffer.from(`${config.key}:${config.secret}`).toString("base64")}`,
        "Content-Type":"application/x-www-form-urlencoded"},
      body:new URLSearchParams({To:phone,From:config.from,Body:`Iron Society verification code: ${code}. Expires in 10 minutes.`})
    });
    return response.ok;
  }catch{return false;}
}

import { createHmac,randomInt,randomUUID,timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import { throttle } from "./auth";
import { db,now,Problem,transaction } from "./db";
import { sendSmsCode,type SmsConfig } from "./twilio";

const codeDigest=(key:string,id:string,code:string)=>createHmac("sha256",key).update(`${id}:${code}`).digest();
const mask=(phone:string)=>`•••• ${phone.slice(-4)}`;

export async function clearSmsPhone(client:PoolClient,athlete:string){
  await client.query("delete from sms_challenges where athlete=$1",[athlete]);
  await client.query("delete from sms_phones where athlete=$1",[athlete]);
}

async function requireSmsMembership(client:PoolClient,athlete:string){
  await client.query("select id from athletes where id=$1 for update",[athlete]);
  if(!(await client.query("select 1 from memberships where athlete=$1 and status='active'",[athlete])).rowCount)
    throw new Problem(403,"Join a club before linking a phone.");
}

export async function smsPhone(athlete:string){
  const {rows:[row]}=await db.query<{phone:string}>("select phone from sms_phones where athlete=$1",[athlete]);
  return row?mask(row.phone):null;
}

export async function requestSmsCode(athlete:string,phone:string,config:SmsConfig){
  await throttle(`sms-send:${athlete}`,5,3600000);
  await throttle(`sms-recipient:${phone}`,5,3600000);
  const id=randomUUID(),code=String(randomInt(1000000)).padStart(6,"0");
  await transaction(async client=>{
    await requireSmsMembership(client,athlete);
    if((await client.query("select 1 from sms_phones where athlete=$1",[athlete])).rowCount)
      throw new Problem(409,"Remove your current number before adding another.");
    await client.query(`insert into sms_challenges(athlete,id,phone,digest,expires_at) values($1,$2,$3,$4,$5)
      on conflict(athlete) do update set id=excluded.id,phone=excluded.phone,digest=excluded.digest,expires_at=excluded.expires_at,attempts=0`,
      [athlete,id,phone,codeDigest(config.authToken,id,code).toString("hex"),new Date(+now()+600000)]);
  });
  if(!await sendSmsCode(config,phone,code)){
    await db.query("delete from sms_challenges where athlete=$1 and id=$2",[athlete,id]);
    throw new Problem(502,"Couldn't send a verification text. Try again.");
  }
  return {challenge:id};
}

export async function verifySmsCode(athlete:string,id:string,code:string,config:SmsConfig){
  await throttle(`sms-verify:${athlete}`,12,3600000);
  const result=await transaction(async client=>{
    await requireSmsMembership(client,athlete);
    const {rows:[row]}=await client.query<{phone:string;digest:string;expires_at:Date;attempts:number}>(`select phone,digest,expires_at,attempts
      from sms_challenges where athlete=$1 and id=$2 for update`,[athlete,id]);
    if(!row||row.attempts>=5||+row.expires_at<=+now())return null;
    if(!timingSafeEqual(codeDigest(config.authToken,id,code),Buffer.from(row.digest,"hex"))){
      await client.query("update sms_challenges set attempts=attempts+1 where athlete=$1",[athlete]);
      return null;
    }
    const saved=await client.query("insert into sms_phones(athlete,phone) values($1,$2) on conflict do nothing",[athlete,row.phone]);
    await client.query("delete from sms_challenges where athlete=$1",[athlete]);
    return saved.rowCount?mask(row.phone):false;
  });
  if(result===null)throw new Problem(403,"The code is incorrect or expired. Request a new code if needed.");
  if(result===false)throw new Problem(409,"This number couldn't be linked. Use a different number or contact support.");
  return {phone:result};
}

export async function removeSmsPhone(athlete:string){
  await transaction(async client=>{
    await client.query("select id from athletes where id=$1 for update",[athlete]);
    await clearSmsPhone(client,athlete);
  });
  return {phone:null};
}

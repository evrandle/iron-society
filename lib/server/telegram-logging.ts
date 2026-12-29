import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import type { PoolClient } from "pg";
import type { Draft } from "../training";
import { uuid } from "../training";
import { clarificationReplyLimit,workoutTextLimit,type TextResult } from "../workout-text";
import { digest,throttle,token } from "./auth";
import { db,now,Problem,transaction } from "./db";
import { clubsFor,type ClubContext } from "./membership";
import { smsClub } from "./sms-inbound";
import { telegramConfig,telegramPhone,type TelegramConfig,type TelegramReply,type TelegramUpdate } from "./telegram";
import { placeTelegramWorkout,planCommand,telegramPlanDate,telegramSchedule,telegramTemplate } from "./telegram-planning";
import { parseWorkoutText,prescribedMovements,workoutTextAvailable } from "./workout-text";
import { finishTextWorkout,saveTextWorkout,smsWorkoutTarget,startWorkout,type TextWorkoutTarget } from "./workouts";

type Actor={id:string;units:Draft["units"];sharing:"club"|"private"};
type Pending={key:string;club:string;received:string;expires:number;text:string;result:TextResult;replies:string[]}&(
  {due:string;target?:never}|{due?:never;target:TextWorkoutTarget});
type Linked=Actor&{clarification:Pending|null};
type Reply=TelegramReply&{completed?:{club:ClubContext;id:string;version:number}};
const connected="Telegram is connected. Send workout results such as bench 185x5x3, or send a workout photo.";

export async function telegramStatus(athlete:string){
  const result=await db.query("select 1 from telegram_links where athlete=$1",[athlete]);
  return {configured:!!telegramConfig(),linked:!!result.rowCount};
}

export async function createTelegramLink(athlete:string){
  if(!telegramConfig())throw new Problem(503,"Telegram is not configured.");
  await throttle(`telegram-link:${athlete}`,10,3600000);
  const code=token();
  await db.query(`insert into telegram_link_codes(athlete,digest,expires_at) values($1,$2,$3)
    on conflict(athlete) do update set digest=excluded.digest,expires_at=excluded.expires_at`,
    [athlete,digest(code),new Date(+now()+10*60_000)]);
  return {url:"https://t.me/IronSocietyBot?start="+code};
}

export async function unlinkTelegram(athlete:string){
  await transaction(async client=>{
    await client.query("select id from athletes where id=$1 for update",[athlete]);
    await client.query("delete from telegram_link_codes where athlete=$1",[athlete]);
    await client.query("delete from telegram_links where athlete=$1",[athlete]);
  });
  return {linked:false};
}

async function redeem(client:PoolClient,chat:number,code:string){
  const hash=digest(code);
  const {rows:[candidate]}=await client.query<{athlete:string}>(`select c.athlete from telegram_link_codes c
    join athletes a on a.id=c.athlete and a.onboarded where c.digest=$1 and c.expires_at>$2`,[hash,now()]);
  if(!candidate)return false;
  await client.query("select id from athletes where id=$1 for update",[candidate.athlete]);
  const consumed=await client.query("delete from telegram_link_codes where digest=$1 and expires_at>$2 returning athlete",[hash,now()]);
  if(!consumed.rowCount)return false;
  const existing=await client.query("select 1 from telegram_links where chat_id=$1 and athlete<>$2",[chat,candidate.athlete]);
  if(existing.rowCount)return false;
  await client.query(`insert into telegram_links(athlete,chat_id) values($1,$2)
    on conflict(athlete) do update set chat_id=excluded.chat_id,clarification=null`,[candidate.athlete,chat]);
  return true;
}

async function linkByPhone(client:PoolClient,chat:number,phone:string){
  const {rows:[candidate]}=await client.query<{athlete:string}>("select athlete from sms_phones where phone=$1",[phone]);
  if(!candidate)return false;
  await client.query("select id from athletes where id=$1 for update",[candidate.athlete]);
  const linked=await client.query(`insert into telegram_links(athlete,chat_id)
    select p.athlete,$3 from sms_phones p join athletes a on a.id=p.athlete
    where p.athlete=$1 and p.phone=$2 and a.onboarded
      and exists(select 1 from memberships m where m.athlete=p.athlete and m.status='active')
    on conflict do nothing`,[candidate.athlete,phone,chat]);
  return !!linked.rowCount;
}

function prompt(pending:Pending):Reply{
  const issues=pending.result.issues.slice(0,6).join("\n");
  const understood=pending.result.exercises.length>0;
  return {text:`Nothing ${pending.due?"planned":"logged"} yet. Please clarify:\n${issues}\n\nReply with the missing details (for example, “run took 18 min”).${understood?(pending.due?" Or plan only the exercises I understood.":" Or log only the results I understood."):""}`,
    buttons:[...(understood?[[{text:pending.due?"Plan understood exercises":"Log understood results",callback_data:(pending.due?"plan:":"log:")+pending.key}]]:[]),
      [{text:"Cancel",callback_data:"cancel:"+pending.key}]]};
}

export async function handleTelegram(update:TelegramUpdate,config:TelegramConfig,
  attach?:(client:PoolClient,club:ClubContext,update:TelegramUpdate)=>Promise<Reply>):Promise<Reply|undefined>{
  const received=now();
  return transaction(async client=>{
    await client.query("select pg_advisory_xact_lock($1::bigint)",[update.chat]);
    const receipt=await client.query("insert into telegram_receipts(update_id) values($1) on conflict do nothing",[update.id]);
    if(!receipt.rowCount)return;
    await client.query("delete from telegram_receipts where received_at<now()-interval '7 days'");
    const settings=new URL("/connections",config.origin);
    const start=update.text?.trim().match(/^\/start(?:@IronSocietyBot)? ([\w-]{43})$/i);
    if(start)return {contactKeyboard:"remove",text:await redeem(client,update.chat,start[1])?connected:
      `This link is expired, used, or unavailable. Get a new link in Iron Society Connections: ${settings}`};
    const {rows:[member]}=await client.query<Linked>(`select a.id,a.units,a.sharing,l.clarification from telegram_links l
      join athletes a on a.id=l.athlete where l.chat_id=$1 and a.onboarded`,[update.chat]);
    if(update.contact){
      if(member)return {text:"Telegram is already connected.",contactKeyboard:"remove"};
      const phone=update.ownContact?telegramPhone(update.contact.phone_number):undefined;
      return {contactKeyboard:"remove",text:phone&&await linkByPhone(client,update.chat,phone)?connected:
        `No match was found for your verified phone number. In Iron Society, go to Connections → Connect Telegram: ${settings}`};
    }
    if(!member)return {text:`Share your phone number to link it if it’s already verified, or use Connections → Connect Telegram: ${settings}`,
      contactKeyboard:"request"};
    const text=update.text?.trim();
    const planning=text&&planCommand.test(text);
    const club=smsClub(await clubsFor(member.id,client));
    if(!club)return {text:"Join a club in Iron Society before logging a workout."};
    if(planning&&/\swith\s/i.test(text!))await client.query("select id from clubs where id=$1 for update",[club.id]);
    await client.query("select id from athletes where id=$1 for update",[member.id]);
    const linked=await client.query<Pick<Linked,"clarification">>("select clarification from telegram_links where athlete=$1 and chat_id=$2",[member.id,update.chat]);
    if(!linked.rowCount)return {text:`Connect Telegram from Iron Society first: ${settings}`};
    if(!(await client.query("select 1 from memberships where athlete=$1 and club=$2 and status='active' for share",[member.id,club.id])).rowCount)
      return {text:"Your club membership changed. Open Iron Society before trying again."};
    const setPending=(pending:Pending|null)=>client.query("update telegram_links set clarification=$2 where athlete=$1",[member.id,pending&&JSON.stringify(pending)]);
    const pending=linked.rows[0].clarification;
    const active=pending&&pending.club===club.id&&pending.expires>+received?pending:null;
    const today=DateTime.fromJSDate(received,{zone:club.timezone});
    if(update.photo?.length&&attach){
      try{return await attach(client,club,update);}
      catch(error){if(error instanceof Problem)return {text:error.message};throw error;}
    }
    if(text==="/cancel"||update.callback?.data==="cancel:"+active?.key){
      await setPending(null);
      return {text:active?.due?"Cancelled. Nothing was planned.":"Cancelled. Nothing was logged."};
    }
    if(text==="/today"||text==="/week")return telegramSchedule(client,club,config,today,text==="/week");
    if(update.callback?.data.startsWith("start-workout:")){
      if(active)return prompt(active);
      const occurrence=uuid.safeParse(update.callback.data.slice("start-workout:".length));
      if(!occurrence.success)return {text:"Planned workout not found."};
      await client.query("savepoint telegram_start");
      try{
        const started=await startWorkout(club,{operation:randomUUID(),occurrence:occurrence.data,title:"Planned workout",
          deferStart:false,units:member.units,partners:[]},client);
        return {text:`Workout started. Send your results here or open: ${new URL(`/train/session/${started.id}`,config.origin)}`};
      }catch(error){
        await client.query("rollback to savepoint telegram_start");
        if(error instanceof Problem)return {text:error.message};
        throw error;
      }
    }
    if(text==="/finish"){
      if(active)return prompt(active);
      const target=await smsWorkoutTarget(club,member.units,received,client);
      await client.query("savepoint telegram_finish");
      try{
        const saved=await finishTextWorkout(client,club,target,member.sharing,received);
        return {text:`Finished workout: ${new URL(`/train/session/${saved.id}`,config.origin)}`,
          completed:{club,id:saved.id,version:saved.version}};
      }catch(error){
        await client.query("rollback to savepoint telegram_finish");
        if(error instanceof Problem)return {text:error.message};
        throw error;
      }
    }
    if(planning||active?.due&&(!text?.startsWith("/")&&(!update.callback||update.callback.data==="plan:"+active.key))){
      const command=planning?text!.replace(planCommand,"").match(/^\s+([^:\n]+):\s*([\s\S]+)$/):null;
      const draft=planning?null:active;
      const due=command?telegramPlanDate(command[1],today):draft?.due;
      const source=command?.[2].trim()??draft?.text;
      if(!due||!source||source.length>workoutTextLimit)
        return {text:`Use plan <day>: <notes or template name>. Try today, tomorrow, Thu, or YYYY-MM-DD (today or later), with up to ${workoutTextLimit} characters of notes.`};
      if(draft&&text&&text.length>clarificationReplyLimit)return {text:`Reply with up to ${clarificationReplyLimit} characters.`};
      const accept=!!update.callback;
      const replies=draft?[...draft.replies,...(!accept&&text?[text]:[])]:[];
      if(!accept&&draft&&!text)return prompt(draft);
      if(replies.length>8)return {text:"Too many clarification replies. Use /cancel and send your plan again."};
      await client.query("savepoint telegram_plan");
      try{
        const template=command?await telegramTemplate(client,club,source):undefined;
        if(!template&&!accept){
          if(!workoutTextAvailable())return {text:"Workout text conversion is temporarily unavailable. Use a template or plan in Train."};
          await throttle(`workout-text:${member.id}`,20,3600000,client);
        }
        const result=template?null:accept?draft!.result:await parseWorkoutText({mode:"plan",text:source,
          clarification:draft?{previous:draft.result,replies}:undefined},member.units);
        if(!accept&&result?.issues.length){
          const next={key:token(),club:club.id,due,received:received.toISOString(),expires:+received+15*60_000,text:source,result,replies};
          await setPending(next);
          return prompt(next);
        }
        if(!template&&!result?.exercises.length)return {text:"No workout planned. Try plan Thu: bench 3x5."};
        const name=template?.template.name??result!.exercises[0].name;
        const reply=await placeTelegramWorkout(client,club,member.units,config,due,name,
          template?{template:template.template.id}:{name,exercises:result!.exercises},template?.partners);
        await setPending(null);
        return reply;
      }catch(error){
        await client.query("rollback to savepoint telegram_plan");
        if(error instanceof Problem)return {text:`No workout planned. ${error.message}`};
        throw error;
      }
    }
    if(text?.startsWith("/"))return {text:"Send results like bench 185x5x3, or plan Thu: bench 3x5. Use /today or /week to see plans, /cancel to discard unresolved notes, or /finish to finish a workout."};
    const accept=active&&update.callback?.data==="log:"+active.key;
    if(update.callback&&!accept)return {text:"This clarification is no longer available. Send your notes again."};
    if(!accept&&(!text||text.length>(active?clarificationReplyLimit:workoutTextLimit)))
      return {text:active?`Reply with up to ${clarificationReplyLimit} characters.`:`Send 1–${workoutTextLimit} characters of workout results, or a photo.`};
    if(!accept&&!workoutTextAvailable())return {text:"Workout text conversion is temporarily unavailable. Log your results in Train."};
    try{
      const target=active?.target??await smsWorkoutTarget(club,member.units,received,client);
      const source=active?.text??text!;
      const replies=active?[...active.replies,...(accept?[]:[text!])]:[];
      if(!accept&&replies.length>8)return {text:"Too many clarification replies. Use /cancel and send your notes again."};
      if(!accept)await throttle(`workout-text:${member.id}`,20,3600000,client);
      const result=accept?active.result:await parseWorkoutText({mode:"log",text:source,
        clarification:active?{previous:active.result,replies}:undefined},member.units,prescribedMovements(target.draft.rows));
      const when=active?new Date(active.received):received;
      if(!accept&&result.issues.length){
        const next={key:token(),club:club.id,target,received:when.toISOString(),expires:+received+15*60_000,text:source,result,replies};
        await setPending(next);
        return prompt(next);
      }
      if(!result.exercises.length)return {text:"No results logged. Try bench 185x5x3 or 2 mi run in 18 min."};
      await client.query("savepoint telegram_workout");
      const saved=await saveTextWorkout(client,club,target,member.units,result.exercises,member.sharing,when).catch(async error=>{
        await client.query("rollback to savepoint telegram_workout");
        throw error;
      });
      await setPending(null);
      return {text:`${saved.completed?"Logged":"Added to unfinished workout:"} ${saved.added} set(s) or segment(s). Review or edit: ${new URL(`/train/session/${saved.id}`,config.origin)}`,
        completed:saved.version===undefined?undefined:{club,id:saved.id,version:saved.version}};
    }catch(error){
      if(error instanceof Problem){
        if(error.status===409)await setPending(null);
        return {text:`No results logged. ${error.message}`};
      }
      throw error;
    }
  });
}

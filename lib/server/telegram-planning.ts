import { DateTime } from "luxon";
import type { PoolClient } from "pg";
import type { Draft } from "../training";
import { date } from "../training";
import { Problem } from "./db";
import type { ClubContext } from "./membership";
import { placeWorkout,placementInput } from "./plans";
import type { TelegramConfig } from "./telegram";
import { scheduledWorkouts } from "./workouts";

export const planCommand=/^\/?plan(?:@IronSocietyBot)?(?=\s|$)/i;

export function telegramPlanDate(day:string,today:DateTime){
  const value=day.trim().toLowerCase();
  if(value==="today")return today.toISODate()!;
  if(value==="tomorrow")return today.plus({days:1}).toISODate()!;
  if(date.safeParse(value).success)return value>=today.toISODate()!?value:undefined;
  const match=value.replace(/^next\s+/,"");
  const weekdays=["monday","tuesday","wednesday","thursday","friday","saturday","sunday"];
  const weekday=weekdays.findIndex(name=>match===name||match===name.slice(0,3))+1;
  if(weekday)return today.plus({days:(weekday-today.weekday+7)%7||7}).toISODate()!;
}

const nameKey=(name:string)=>name.trim().replace(/\s+/g," ").toLowerCase();

export async function telegramTemplate(client:PoolClient,club:ClubContext,text:string){
  const {rows:templates}=await client.query<{id:string;name:string}>(`select t.id,t.name from templates t
    left join memberships m on (m.club,m.athlete)=(t.club,t.athlete) and m.status='active'
    where t.club=$1 and (t.library_key is not null or m.athlete is not null and (t.athlete=$2 or t.visibility='club'))`,[club.id,club.athlete]);
  const exact=templates.filter(t=>nameKey(t.name)===nameKey(text));
  const prefix=(name:string)=>nameKey(name)+" with ";
  const key=nameKey(text);
  const tagged=exact.length?[]:templates.filter(t=>key.startsWith(prefix(t.name)));
  const longest=Math.max(0,...tagged.map(t=>prefix(t.name).length));
  const matches=exact.length?exact:tagged.filter(t=>prefix(t.name).length===longest);
  if(matches.length>1)throw new Problem(400,"More than one template has that name. Choose a unique name in Train.");
  if(!matches.length)return;
  const [template]=matches;
  if(exact.length)return {template,partners:[]};
  const {rows:members}=await client.query<{id:string;name:string}>(`select a.id,a.name from memberships m join athletes a on a.id=m.athlete
    where m.club=$1 and m.status='active' and a.id<>$2`,[club.id,club.athlete]);
  const suffix=key.slice(longest);
  const names=members.some(m=>nameKey(m.name)===suffix)?[suffix]:suffix.split(/\s+with\s+|\s+and\s+|\s*,\s*/);
  const partners=names.map(name=>{
    const exact=members.filter(m=>nameKey(m.name)===name);
    const matches=exact.length?exact:members.filter(m=>nameKey(m.name).split(" ")[0]===name);
    if(matches.length!==1)throw new Problem(400,`Could not uniquely match “${name}”. Send the plan again with each partner’s full club name.`);
    return matches[0].id;
  });
  return {template,partners:[...new Set(partners)]};
}

export async function placeTelegramWorkout(client:PoolClient,club:ClubContext,units:Draft["units"],
  config:TelegramConfig,due:string,name:string,source:unknown,partners:string[]=[]){
  const input=placementInput.safeParse({due,source,partners});
  if(!input.success)throw new Problem(400,"This plan is outside the supported workout limits. Try fewer exercises or partners.");
  const placed=await placeWorkout(club,input.data,units,client);
  return {text:`Planned ${name} for ${due}${partners.length?" with your lifting partners":""}: ${new URL(`/calendar/${club.id}/${due}/${placed.id}`,config.origin)}`};
}

export async function telegramSchedule(client:PoolClient,club:ClubContext,config:TelegramConfig,today:DateTime,week:boolean){
  const start=week?today.startOf("week"):today;
  const end=week?start.plus({days:6}):today;
  const heading=week?"Planned workouts this week":"Planned workouts today";
  const workouts=await scheduledWorkouts(client,club,start.toISODate()!,end.toISODate()!,26);
  if(!workouts.length)return {text:`${heading}: none.`};
  const shown=workouts.slice(0,25);
  return {
    text:[heading,...shown.map((w,i)=>`${i+1}. ${w.due} · ${w.title}`),
      ...(workouts.length>shown.length?[`More in Iron Society: ${new URL("/calendar",config.origin)}`]:[])].join("\n"),
    buttons:shown.map((w,i)=>[{text:`Start ${i+1}: ${[...w.title].slice(0,45).join("")}`,callback_data:"start-workout:"+w.id}])
  };
}

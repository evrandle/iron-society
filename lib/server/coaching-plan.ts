import { DateTime } from "luxon";
import { z } from "zod";
import { date,exercises,units,uuid } from "../training";
import { db,now,Problem,transaction } from "./db";
import type { ClubContext } from "./membership";
import { todayFor } from "./plans";

const days=z.array(z.number().int().min(1).max(7)).min(2).max(4).refine(v=>new Set(v).size===v.length,"Choose distinct days.");
const equipment=z.enum(["bodyweight","dumbbells","gym"]);
export const builderInput=z.object({
  goal:z.enum(["hybrid","ski","strength","endurance"]),days,minutes:z.number().int().min(20).max(90),equipment,
  cardio:z.enum(["walk","bike","row"]),limitations:z.string().trim().max(300),start:date,
});
const session=z.object({title:z.string().trim().min(1).max(100),due:date,minutes:z.number().int().min(20).max(90),exercises});
const sessions=z.array(session).min(2).max(4);
export const approvalInput=z.object({id:uuid,confirmed:z.literal(true),sessions});
type Session=z.infer<typeof session>;
const distanceDays=(a:string,b:string)=>DateTime.fromISO(b,{zone:"UTC"}).diff(DateTime.fromISO(a,{zone:"UTC"}),"days").days;
function checkSchedule(c:ClubContext,rows:Session[]){
  const dates=rows.map(s=>s.due).sort();
  const tomorrowLimit=DateTime.fromISO(todayFor(c),{zone:"UTC"}).plus({days:60}).toISODate()!;
  if(dates[0]<todayFor(c)||dates.at(-1)!>tomorrowLimit||new Set(dates).size!==dates.length||distanceDays(dates[0],dates.at(-1)!)>6)
    throw new Problem(400,"Choose distinct available days within one week and within the next 60 days.");
  const lifting=rows.filter(s=>s.exercises.some(e=>e.kind==="strength")).map(s=>s.due).sort();
  if(lifting.some((due,i)=>i>0&&distanceDays(lifting[i-1],due)<2))throw new Problem(400,"Leave at least one recovery day between strength sessions.");
  if(rows.some(s=>s.exercises.reduce((sum,e)=>sum+e.sets*(e.kind==="cardio"?(e.seconds??0)+e.rest:45+e.rest),0)>s.minutes*60))
    throw new Problem(400,"Exercises do not fit the selected session length, including rest.");
}
export async function previewCoachingPlan(c:ClubContext,input:z.infer<typeof builderInput>,mode:z.infer<typeof units>){
  const {rows:[history]}=await db.query<{sessions:number}>(`select count(*)::int sessions from workouts
    where club=$1 and athlete=$2 and status='completed' and performed_at >= $3`,[c.id,c.athlete,new Date(+now()-28*86400000)]);
  const start=DateTime.fromISO(input.start,{zone:"UTC"});
  const dates=Array.from({length:7},(_,n)=>start.plus({days:n})).filter(d=>input.days.includes(d.weekday)).map(d=>d.toISODate()!);
  const target=input.goal==="endurance"?1:Math.min(2,input.goal==="strength"?dates.length:dates.length-1);
  const liftDays:string[]=[];
  for(const due of dates)if(liftDays.length<target&&(!liftDays.length||distanceDays(liftDays.at(-1)!,due)>=2))liftDays.push(due);
  if(liftDays.length<target)throw new Problem(400,"Choose days that leave recovery time between strength sessions.");
  const reps=history.sessions>=8&&!input.limitations?8:6;
  const lift=(name:string,substitutions:string)=>({name,kind:"strength" as const,sets:input.minutes>=35&&!input.limitations?3:2,reps,rest:60,
    effort:input.limitations?4:6,substitutions,instructions:"Use a comfortable load and range of motion. Stop if a movement causes pain."});
  const body=input.equipment==="bodyweight",gym=input.equipment==="gym";
  const strength=[
    lift(input.goal==="ski"?"Supported step-up":body?"Chair squat":gym?"Leg press":"Goblet squat","Supported sit-to-stand"),
    lift(body?"Wall push-up":gym?"Machine chest press":"Dumbbell floor press","Wall push-up"),
    ...(input.minutes>=30?[lift(input.goal==="ski"?"Supported lateral step":body?"Glute bridge":gym?"Cable row":"Dumbbell row","Supported bodyweight hinge")]:[]),
  ];
  const cardioName={walk:"Brisk walk",bike:"Easy bike",row:"Easy row"}[input.cardio];
  const rows:Session[]=dates.map(due=>liftDays.includes(due)?{due,minutes:input.minutes,title:input.goal==="ski"?"Ski prep · strength and balance":"Strength practice",exercises:strength}:
    {due,minutes:input.minutes,title:input.goal==="ski"?"Ski prep · aerobic base":"Aerobic base",exercises:[{name:cardioName,kind:"cardio",sets:1,reps:1,rest:0,
      seconds:(input.minutes-5)*60,effort:input.limitations?3:4,substitutions:"Easy walk or another comfortable low-impact option",
      instructions:"Keep a conversational pace; include an easy warm-up and cool-down."}]});
  checkSchedule(c,rows);
  const preview={sessions:rows,units:mode,minutes:input.minutes,available:dates,history:history.sessions,limited:!!input.limitations};
  const {rows:[saved]}=await db.query<{id:string}>(`insert into coaching_proposals(club,athlete,preview,created_at) values($1,$2,$3,$4) returning id`,
    [c.id,c.athlete,JSON.stringify(preview),now()]);
  return {...saved,...preview};
}
export async function approveCoachingPlan(c:ClubContext,input:z.infer<typeof approvalInput>){
  return transaction(async client=>{
    await client.query("select id from athletes where id=$1 for update",[c.athlete]);
    const {rows:[proposal]}=await client.query<{preview:{units:string;minutes:number;available:string[]};approved:{id:string;due:string}[]|null}>(`
      select preview,approved from coaching_proposals where club=$1 and athlete=$2 and id=$3 and created_at >= $4 for update`,
      [c.id,c.athlete,input.id,new Date(+now()-7*86400000)]);
    if(!proposal)throw new Problem(404,"Plan preview expired or is not available.");
    if(proposal.approved)return {sessions:proposal.approved};
    checkSchedule(c,input.sessions);
    if(input.sessions.some(s=>s.minutes>proposal.preview.minutes||!proposal.preview.available.includes(s.due)))
      throw new Problem(400,"Choose a day and session length from the preview availability.");
    if((await client.query("select 1 from occurrences where club=$1 and athlete=$2 and due=any($3::date[]) and status='scheduled' limit 1",
      [c.id,c.athlete,input.sessions.map(s=>s.due)])).rowCount)throw new Problem(409,"One of these days already has a scheduled workout.");
    const scheduled=[];
    for(const s of input.sessions){
      const {rows:[row]}=await client.query<{id:string;due:string}>(`insert into occurrences(club,athlete,title,original_due,due,prescription,committed_at)
        values($1,$2,$3,$4,$4,$5,$6) returning id,due::text`,[c.id,c.athlete,s.title,s.due,
        JSON.stringify({units:proposal.preview.units,exercises:s.exercises}),now()]);
      scheduled.push(row);
    }
    await client.query("update coaching_proposals set approved=$2 where id=$1",[input.id,JSON.stringify(scheduled)]);
    return {sessions:scheduled};
  });
}
export type CoachingPlan=Awaited<ReturnType<typeof previewCoachingPlan>>;

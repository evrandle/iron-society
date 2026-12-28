import { z } from "zod";
import { formatTime,fromGrams,fromMillimeters } from "../domain";
import { draft,liftMetric,standards,strengthMovements,type Draft,type Metric,type SetRow } from "../training";
import type { CompletedExercise,RecapView,WorkoutRecap } from "../view";
import { summarize } from "../workout-math";
import { throttle } from "./auth";
import { db,Problem } from "./db";
import type { ClubContext } from "./membership";
import { workoutAI,workoutAIProvider } from "./workout-ai";

const output=z.strictObject({
  analysis:z.string().trim().min(1).max(300),
  quips:z.array(z.string().trim().min(1).max(100)).min(1).max(2)
});
const outputSchema=z.toJSONSchema(output);
const movements=new Map([...strengthMovements,"Run","Walk","Bike","Row","Swim",...Object.values(standards).filter(s=>s.type==="time").map(s=>s.name)].map(name=>[liftMetric(name),name]));
export const recapNumber=(n:number)=>n.toLocaleString("en-US",{maximumFractionDigits:2});
const round=(n:number)=>Math.round(n*100)/100;
export function recapStats(input:Draft){
  const {volume,distance,moving}=summarize(input);
  return {volume:round(fromGrams(volume,input.units)),distance:round(fromMillimeters(distance,input.units)),movingSeconds:moving,
    completed:input.rows.filter(row=>row.done).length};
}
export function recapFacts(input:Draft){
  const groups=new Map<string,{movement:string;kind:"strength"|"cardio";sets:number;reps:number;peakLoad:number}>();
  for(const row of input.rows.filter(row=>row.done&&row.type!=="warmup")){
    const key=liftMetric(row.exercise),movement=movements.has(key)?key:`other ${row.kind}`;
    const facts=groups.get(movement)??{movement,kind:row.kind,sets:0,reps:0,peakLoad:0};
    facts.sets++;
    if(row.kind==="strength"){facts.reps+=row.reps??0;facts.peakLoad=Math.max(facts.peakLoad,row.load??0);}
    groups.set(movement,facts);
  }
  return {...recapStats(input),movements:[...groups.values()].slice(0,24)};
}
export function completedExercises(input:Draft):CompletedExercise[]{
  const metric=input.units==="metric",loadUnit=metric?"kg":"lb",distanceUnit=metric?"km":"mi";
  const groups=new Map<string,{name:string;rows:SetRow[]}>();
  const custom={strength:0,cardio:0};
  for(const row of input.rows){
    if(!row.done)continue;
    const name=movements.get(liftMetric(row.exercise));
    const key=JSON.stringify([row.kind,name??row.exercise.toLowerCase()]);
    let group=groups.get(key);
    if(!group){
      group={name:name??`Custom ${row.kind==="cardio"?"cardio":"lift"} ${++custom[row.kind]}`,rows:[]};
      groups.set(key,group);
    }
    group.rows.push(row);
  }
  return [...groups.values()].map(({name,rows})=>{
    const [first]=rows;
    const warmup=(row:SetRow)=>row.type==="warmup"?" (warm-up)":"";
    if(first.kind==="strength"&&rows.every(row=>row.load===first.load&&row.reps===first.reps&&warmup(row)===warmup(first))){
      return {name,details:[`${rows.length}×${first.reps??0}${first.load?` @ ${recapNumber(first.load)} ${loadUnit}`:""}${warmup(first)}`]};
    }
    return {name,details:rows.map(row=>{
      if(row.kind==="strength")return `${row.load?`${recapNumber(row.load)} ${loadUnit} × ${row.reps??0}`:`${row.reps??0} reps`}${warmup(row)}`;
      const measures=[row.distance?`${recapNumber(row.distance)} ${distanceUnit}`:"",row.seconds?formatTime(row.seconds):""].filter(Boolean);
      return `${measures.join(" · ")||"Segment logged"}${warmup(row)}`;
    })};
  });
}
export function recapExercises(saved:unknown){
  const result=draft.safeParse(saved);
  return result.success?completedExercises(result.data):[];
}
type Facts={
  workout:ReturnType<typeof recapFacts>;units:{load:string;distance:string};
  recent:{volume:number;distance:number}[];records:{movement:string;protocol:string}[];partners:number
};
export async function generateWorkoutRecap(facts:Facts,fetcher=fetch):Promise<WorkoutRecap|null>{
  const provider=workoutAIProvider();
  if(!provider)return null;
  if(provider==="fake"){
    const {workout,units,recent,records,partners}=facts;
    const main=workout.movements[0]?.movement.replaceAll("-"," ")??"training";
    const result=workout.volume?` with ${recapNumber(workout.volume)} ${units.load} of work volume`:workout.movingSeconds?` with ${recapNumber(workout.movingSeconds)} seconds of movement`:"";
    const detail=records[0]?` New best on ${records[0].movement.replaceAll("-"," ")}.`:recent[0]&&recent[0].volume&&workout.volume?
      ` The previous session logged ${recapNumber(recent[0].volume)} ${units.load}.`:partners?` ${partners} training partner${partners===1?"":"s"} logged a session too.`:"";
    return {analysis:`Logged ${workout.completed} sets or segments${result}.${detail}`,quips:[`The ${main} made it onto the clubhouse ledger. No paperwork required.`]};
  }
  try{
    return output.parse(await workoutAI({
      name:"workout_recap",schema:outputSchema,maxTokens:1200,input:facts,
      instructions:`Write a friendly vintage athletic club workout recap in second person. Give one or two short sentences of analysis (at most 300 characters total) and one or two contextual, good-natured one-liners (at most 100 characters each).
Ground it in the logged facts: what stood out, and where meaningful, a comparison with recent sessions, a record, or training with partners. Do not call different workouts equivalent. Partners is the number of visible partners who logged a group session, not evidence they trained side by side. Omit facts that aren't useful or are absent. Work volume refers to lifted training load, not body weight. Never mock or comment on people's bodies or weight; joke about the workout, equipment or athletic-club rituals. No medical or training advice, no invented details, no Markdown.`
    },fetcher));
  }catch{return null;}
}

type Dependency={id:string;version:number};
type RecapWorkout={id:string;athlete:string;status:"active"|"completed";visibility:"club"|"private";private_provider:string|null;
  title:string;local_date:string;draft:unknown;recap:WorkoutRecap|null;pending:boolean};
export const visibleRecap=`case when not exists (
  select 1 from jsonb_to_recordset(w.recap_dependencies) d(id uuid,version int)
  where not exists(select 1 from workouts b
    join memberships bm on (bm.club,bm.athlete)=(b.club,b.athlete) and bm.status='active'
    where b.id=d.id and b.club=w.club and b.version=d.version and b.status='completed' and b.private_provider is null
      and (b.visibility='club' or (w.visibility='private' and b.athlete=w.athlete)))
) then w.recap end`;

async function visibleWorkout(c:ClubContext,id:string,card=false){
  const {rows:[w]}=await db.query<RecapWorkout&{name:string;partners:string[]|null;records:string[]|null}>(`select w.id,w.athlete,w.visibility,w.status,w.private_provider,w.title,w.local_date::text,w.draft,
    a.name,
    case when $4 then array(select pa.name from occurrences own_occurrence
      join occurrences po on po.group_workout=own_occurrence.group_workout and po.club=w.club
      join workouts pw on pw.occurrence=po.id
      join memberships pm on (pm.club,pm.athlete)=(pw.club,pw.athlete) and pm.status='active'
      join athletes pa on pa.id=pw.athlete
      where own_occurrence.id=w.occurrence and pw.athlete<>w.athlete and pw.status='completed'
        and pw.visibility='club' and pw.private_provider is null order by pa.name,pa.id limit 3) end partners,
    case when $4 then array(select distinct o.metric from observations o
      cross join lateral (
        select p.value from observations p left join workouts b on b.id=p.workout
        where (p.club,p.athlete,p.metric,p.protocol)=(o.club,o.athlete,o.metric,o.protocol)
          and p.performed_at<o.performed_at and (p.workout is null or (b.status='completed' and b.private_provider is null))
          and (w.visibility='private' or (p.visibility='club' and (p.workout is null or b.visibility='club')))
        order by p.value desc limit 1
      ) previous where o.workout=w.id and o.value>previous.value and o.protocol in ('estimated-v1','tested-v1','strict-v1')
        and (w.visibility='private' or o.visibility='club') and o.metric=any($5::text[])
      order by o.metric limit 4) end records,
    ${visibleRecap} recap,coalesce(w.recap_requested_at>clock_timestamp()-interval '1 minute',false) pending
    from workouts w join athletes a on a.id=w.athlete
    join memberships owner on (owner.club,owner.athlete)=(w.club,w.athlete) and owner.status='active'
    join memberships viewer on (viewer.club,viewer.athlete)=(w.club,$2) and viewer.status='active'
    where w.id=$1 and w.club=$3 and w.status='completed' and (w.athlete=$2 or w.visibility='club')`,[id,c.athlete,c.id,card,[...movements.keys()]]);
  if(!w)throw new Problem(404,"Workout not found.");
  return w;
}
export async function workoutRecap(c:ClubContext,id:string):Promise<RecapView>{
  const w=await visibleWorkout(c,id);
  const owner=w.athlete===c.athlete;
  return {recap:w.recap,exercises:w.private_provider?[]:recapExercises(w.draft),pending:owner&&w.pending,canRegenerate:owner&&!w.private_provider&&!!workoutAIProvider()};
}
export async function workoutRecapCard(c:ClubContext,id:string){
  const w=await visibleWorkout(c,id,true);
  if(w.private_provider)throw new Problem(404,"Workout not found.");
  const input=draft.parse(w.draft);
  return {title:w.title,date:w.local_date,name:w.name,partners:w.partners??[],records:(w.records??[]).flatMap(metric=>{
    const label=movements.get(metric);
    return label?[label]:[];
  }),exercises:completedExercises(input),stats:recapStats(input),units:input.units,recap:w.recap};
}
export async function requestWorkoutRecap(c:ClubContext,id:string){
  const w=await visibleWorkout(c,id);
  if(w.athlete!==c.athlete||w.private_provider)throw new Problem(404,"Workout not found.");
  if(!workoutAIProvider())throw new Problem(503,"Workout recaps are unavailable.");
  await throttle(`workout-recap:${c.athlete}`,5,3600000);
  const {rows:[job]}=await db.query<{version:number;recap_job:string}>(`update workouts set recap_job=gen_random_uuid(),recap_requested_at=clock_timestamp()
    where id=$1 and status='completed' returning version,recap_job`,[id]);
  if(!job)throw new Problem(404,"Workout not found.");
  return job;
}
export async function writeWorkoutRecap(c:ClubContext,id:string,version:number,requestedJob?:string){
  if(!workoutAIProvider())return;
  let job=requestedJob;
  try{
    if(!job){
      const claim=await db.query<{recap_job:string}>(`update workouts set recap_job=gen_random_uuid()
        where id=$1 and club=$2 and athlete=$3 and version=$4 and status='completed' and recap_job is null
          and recap_requested_at>clock_timestamp()-interval '1 minute' returning recap_job`,[id,c.id,c.athlete,version]);
      job=claim.rows[0]?.recap_job;
    }
    if(!job)return;
    const {rows:[current]}=await db.query<{draft:unknown;visibility:"club"|"private";performed_at:Date;occurrence:string|null}>(
      `select w.draft,w.visibility,w.performed_at,w.occurrence from workouts w
      join memberships m on (m.club,m.athlete)=(w.club,w.athlete) and m.status='active'
      where w.id=$1 and w.version=$2 and w.recap_job=$3 and w.status='completed' and w.private_provider is null`,[id,version,job]);
    if(!current)return;
    const input=draft.parse(current.draft),metric=input.units==="metric";
    const [past,prs,partners]=await Promise.all([
      db.query<Dependency&{volume:number;distance:number}>(`select id,version,volume_g::float8 volume,distance_mm::float8 distance from workouts
        where club=$1 and athlete=$2 and status='completed' and private_provider is null and (performed_at,id)<($3,$4)
          and (visibility='club' or $5='private')
        order by performed_at desc,id desc limit 3`,[c.id,c.athlete,current.performed_at,id,current.visibility]),
      db.query<{id:string|null;version:number|null;metric:string;protocol:string;better:boolean}>(`select o.metric,o.protocol,p.id,p.version,o.value>p.value better
        from observations o cross join lateral (
          select b.id,b.version,p.value from observations p left join workouts b on b.id=p.workout
          where (p.club,p.athlete,p.metric,p.protocol)=(o.club,o.athlete,o.metric,o.protocol) and p.performed_at<o.performed_at
            and (p.workout is null or (b.status='completed' and b.private_provider is null))
            and ($2='private' or (p.visibility='club' and (p.workout is null or b.visibility='club')))
          order by p.value desc,p.performed_at desc limit 1
        ) p where o.workout=$1
          and o.protocol in ('strict-v1','tested-v1','estimated-v1')`,[id,current.visibility]),
      current.occurrence?db.query<Dependency>(`select w.id,w.version from occurrences o
        join occurrences member on member.group_workout=o.group_workout and member.club=o.club
        join workouts w on w.occurrence=member.id join memberships m on (m.club,m.athlete)=(w.club,w.athlete) and m.status='active'
        where o.id=$1 and w.athlete<>$2 and w.status='completed' and w.visibility='club' and w.private_provider is null`,[current.occurrence,c.athlete]):{rows:[]}
    ]);
    const records=prs.rows.filter(row=>row.better&&Object.hasOwn(standards,row.metric)&&["load","reps"].includes(standards[row.metric as Metric].type));
    const recordWorkouts=records.flatMap(({id,version})=>id!==null&&version!==null?[{id,version}]:[]);
    const dependencies=[...new Map([...past.rows,...recordWorkouts,...partners.rows].map(({id,version})=>[id,{id,version}])).values()];
    const recap=await generateWorkoutRecap({workout:recapFacts(input),units:{load:metric?"kg":"lb",distance:metric?"km":"mi"},
      recent:past.rows.map(row=>({volume:round(fromGrams(row.volume,input.units)),distance:round(fromMillimeters(row.distance,input.units))})),
      records:records.map(row=>({movement:row.metric,protocol:row.protocol})),partners:partners.rows.length});
    if(recap)await db.query(`update workouts set recap=$4,recap_dependencies=$5 where id=$1 and version=$2 and recap_job=$3 and status='completed'`,
      [id,version,job,JSON.stringify(recap),JSON.stringify(dependencies)]);
  }catch{
    // The completed workout and its stats are still available.
  }finally{
    if(job)await db.query("update workouts set recap_requested_at=null where id=$1 and version=$2 and recap_job=$3",[id,version,job]).catch(()=>undefined);
  }
}

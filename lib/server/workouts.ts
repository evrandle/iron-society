import { DateTime } from "luxon";
import { z } from "zod";
import type { PoolClient } from "pg";
import { date,draft,exercises,prepare,sharing,units,uuid,type Draft,type Exercise } from "../training";
import { summarize } from "../workout-math";
import { applyTextResults } from "../workout-text";
import { detachCandidate } from "./connections";
import { db,now,Problem,transaction } from "./db";
import type { ClubContext } from "./membership";
import { insertPlacement,partnersInput,resolveDesign,todayFor,workoutDesignInput } from "./plans";
import { workoutAIProvider } from "./workout-ai";

export const startInput=z.object({operation:uuid,occurrence:uuid.optional(), date:date.optional(),title:z.string().trim().min(1).max(100),exercises:exercises.optional(),design:workoutDesignInput.optional(),partners:partnersInput,deferStart:z.boolean().optional(),units});
export const draftInput=z.object({id:uuid,version:z.number().int().positive(),draft,startedAt:z.iso.datetime().optional()});
const completionInput=draftInput.extend({operation:uuid,visibility:sharing});
export const finishInput=completionInput.extend({finishedAt:z.iso.datetime().optional()});
export const editInput=completionInput.extend({date:date.optional(),title:z.string().trim().min(1).max(100)});
const historySelect="id,club,athlete,title,status,performed_at,local_date::text,started_at,finished_at,visibility,version,draft,note,volume_g,distance_mm,occurrence,private_provider";
async function serialize(client:PoolClient,c:ClubContext) {
  await client.query("select id from athletes where id=$1 for update",[c.athlete]);
}
async function receipt(client:PoolClient,c:ClubContext,operation:string,kind:string) {
  const {rows:[row]}=await client.query("select club,kind,result from operation_receipts where athlete=$1 and operation=$2",[c.athlete,operation]);
  if(row&&(row.kind!==kind||row.club!==c.id)) throw new Problem(409,"Operation ID was already used.");
  return row?.result;
}
async function remember(client:PoolClient,c:ClubContext,operation:string,kind:string,result:unknown) {
  await client.query("insert into operation_receipts(athlete,operation,club,kind,result) values($1,$2,$3,$4,$5)",[c.athlete,operation,c.id,kind,JSON.stringify(result)]);
}
async function loadOwn(client:PoolClient,c:ClubContext,id:string) {
  const {rows:[row]}=await client.query(`select ${historySelect},timezone,log_date::text from workouts where id=$1 and club=$2 and athlete=$3 for update`,[id,c.id,c.athlete]);
  if(!row || row.status==="discarded") throw new Problem(404,"Workout not found.");
  return row;
}
function requireVersion(row:{version:number},v:number) {
  if(row.version!==v) throw new Problem(409,"The server draft changed on another device.",{workout:row});
}
export async function ownWorkout(c:ClubContext,id:string) {
  const {rows:[row]}=await db.query(`select ${historySelect} from workouts where id=$1 and club=$2 and athlete=$3 and status<>'discarded'`,[id,c.id,c.athlete]);
  if(!row) throw new Problem(404,"Workout not found.");
  const group=row.occurrence?(await db.query(`select g.title,
    coalesce((select jsonb_agg(jsonb_build_object('name',a.name,'volume',w.volume_g::text,'distance',w.distance_mm::text) order by a.name,a.id)
      from occurrences o join memberships m on (m.club,m.athlete)=(o.club,o.athlete) and m.status='active'
      join athletes a on a.id=o.athlete join workouts w on w.occurrence=o.id and w.status='completed'
      where o.group_workout=g.id and (w.athlete=$2 or w.visibility='club')),'[]') results
    from occurrences o join group_workouts g on g.id=o.group_workout where o.id=$1 and g.partner_session`,[row.occurrence,c.athlete])).rows[0]:null;
  return {...row,group,milestones:row.status==="completed"?await milestones(db,row.id):[]};
}
async function milestones(client:Pick<PoolClient,"query">,id:string) {
  const better=`b.club=o.club and b.athlete=o.athlete and b.metric=o.metric and b.protocol=o.protocol and b.performed_at<o.performed_at`;
  const {rows}=await client.query(`select distinct o.metric from observations o where o.workout=$1
    and exists(select 1 from observations b where ${better})
    and not exists(select 1 from observations b where ${better} and b.value>=o.value) order by o.metric`,[id]);
  return rows.map(row=>row.metric as string);
}
export async function workoutClub(athlete:string,id:string) {
  const {rows:[row]}=await db.query<{club:string;own:boolean}>(`select w.club,w.athlete=$2 own from workouts w
    where w.id=$1 and (w.athlete=$2 or (w.status='completed' and w.visibility='club'
      and exists(select 1 from memberships m where m.club=w.club and m.athlete=w.athlete and m.status='active')
      and exists(select 1 from memberships m where m.club=w.club and m.athlete=$2 and m.status='active')))`,[id,athlete]);
  if(!row)throw new Problem(404,"Workout not found.");
  return row;
}
const availableOccurrence=`o.status='scheduled'
    and (o.group_workout is null or exists(select 1 from group_workouts g join group_rsvps r on r.group_workout=g.id
      join memberships m on (m.club,m.athlete)=(g.club,g.host) and m.status='active'
      where g.id=o.group_workout and g.workout is not null and r.athlete=o.athlete and r.attending))`;
async function scheduledOccurrence(client:PoolClient,c:ClubContext,id:string){
  const {rows:[plan]}=await client.query(`select o.* from occurrences o where o.id=$1 and o.club=$2 and o.athlete=$3 and ${availableOccurrence}`,[id,c.id,c.athlete]);
  return plan;
}
export async function scheduledWorkouts(client:PoolClient,c:ClubContext,from:string,to:string,limit:number){
  const {rows}=await client.query<{id:string;title:string;due:string}>(`select o.id,o.title,o.due::text from occurrences o
    where o.club=$1 and o.athlete=$2 and o.due between $3 and $4 and ${availableOccurrence}
    and not exists(select 1 from workouts w where w.occurrence=o.id and
      (w.status='completed' or (w.status='active' and w.started_at is not null)))
    order by o.due,o.title,o.id limit $5`,[c.id,c.athlete,from,to,limit]);
  return rows;
}
async function startTime(client:PoolClient,c:ClubContext,row:{id:string;started_at:Date|null;occurrence:string|null},requested?:string){
  if(row.started_at||!requested)return row.started_at;
  await requireNoRunningWorkout(client,c);
  if(row.occurrence&&!(await scheduledOccurrence(client,c,row.occurrence))){
    await client.query("update workouts set occurrence=null where id=$1",[row.id]);
  }
  return new Date(Math.min(+now(),Date.parse(requested)));
}
async function requireNoRunningWorkout(client:PoolClient,c:ClubContext){
  const {rows:[running]}=await client.query("select id from workouts where athlete=$1 and status='active' and started_at is not null",[c.athlete]);
  if(running)throw new Problem(409,"Finish or resume your active workout first.",{activeWorkout:running.id});
}
export async function startWorkout(c:ClubContext,input:z.infer<typeof startInput>,client?:PoolClient) {
  const start=async(client:PoolClient)=>{
    if(input.partners.length)await client.query("select id from clubs where id=$1 for update",[c.id]);
    await serialize(client,c);
    const old=await receipt(client,c,input.operation,"start");
    if(old) return old;
    const {rows:[running]}=await client.query("select id,club,version,occurrence from workouts where athlete=$1 and status='active' and started_at is not null",[c.athlete]);
    if(running){
      if(running.club===c.id&&input.occurrence&&running.occurrence===input.occurrence)return running;
      throw new Problem(409,"Finish or resume your active workout first.",{activeWorkout:running.id});
    }
    let rows=input.exercises??[];
    let mode=input.units;
    let name=input.title;
    let occurrence=input.occurrence;
    if(input.partners.length&&(!input.design||occurrence||input.date))throw new Problem(400,"Choose lifting partners for a new workout design.");
    if(input.occurrence) {
      const plan=await scheduledOccurrence(client,c,input.occurrence);
      if(!plan)throw new Problem(404,"Planned workout not found.");
      const {rows:[preview]}=await client.query("select id,club,version from workouts where occurrence=$1 and status='active' and started_at is null",[input.occurrence]);
      if(preview){
        if(input.deferStart===false){
          await client.query(`update workouts set started_at=$2,
            performed_at=case when log_date is null then $2 else performed_at end,
            local_date=case when log_date is null then $3 else local_date end,version=version+1 where id=$1`,
            [preview.id,now(),todayFor(c)]);
          preview.version++;
        }
        await remember(client,c,input.operation,"start",preview);
        return preview;
      }
      if((await client.query("select 1 from workouts where occurrence=$1 and status<>'discarded'",[input.occurrence])).rowCount) throw new Problem(409,"This occurrence already has a workout.");
      rows=plan.prescription.exercises;
      mode=plan.prescription.units;
      name=plan.title;
    }else if(input.design){
      const design=await resolveDesign(client,c,input.design,mode);
      rows=design.exercises;
      name=design.name;
      if(input.partners.length)occurrence=(await insertPlacement(client,c,todayFor(c),design.source,rows,mode,input.partners)).id;
    }
    const current=DateTime.fromJSDate(now(),{zone:c.timezone});
    if(input.date && input.date>current.toISODate()!) throw new Problem(400,"Workout date cannot be in the future.");
    const stamp=input.date&&input.date!==current.toISODate()?DateTime.fromISO(input.date,{zone:c.timezone}).set({hour:12}):current;
    const {rows:[row]}=await client.query(`insert into workouts(club,athlete,occurrence,title,performed_at,local_date,timezone,draft,started_at,log_date)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id,club,version`,[c.id,c.athlete,occurrence??null,name,stamp.toJSDate(),stamp.toISODate(),c.timezone,JSON.stringify(prepare(rows,mode)),input.deferStart?null:current.toJSDate(),input.deferStart&&!occurrence&&input.date!==current.toISODate()?input.date??null:null]);
    await remember(client,c,input.operation,"start",row);
    return row;
  };
  return client?start(client):transaction(start);
}
export async function saveDraft(c:ClubContext,input:z.infer<typeof draftInput>) {
  return transaction(async(client)=>{
    if(input.startedAt)await serialize(client,c);
    const row=await loadOwn(client,c,input.id);
    if(row.status!=="active") throw new Problem(409,"This workout is no longer active.",{workout:row});
    requireVersion(row,input.version);
    const startedAt=await startTime(client,c,row,input.startedAt);
    const when=!row.started_at&&startedAt&&!row.log_date?startedAt:row.performed_at;
    const day=!row.started_at&&startedAt&&!row.log_date?DateTime.fromJSDate(startedAt,{zone:row.timezone}).toISODate():row.local_date;
    const {rows:[saved]}=await client.query(`update workouts set draft=$2,started_at=$3,performed_at=$4,local_date=$5,version=version+1
      where id=$1 returning version,started_at,local_date::text,occurrence`,[row.id,JSON.stringify(input.draft),startedAt,when,day]);
    return saved;
  });
}
async function rebuild(client:PoolClient,c:ClubContext,input:z.infer<typeof finishInput>,volume:ReturnType<typeof summarize>,when:Date) {
  await client.query(`delete from observations o where o.workout=$1 and not exists (
    select 1 from jsonb_to_recordset($2::jsonb) as n(metric text,protocol text,attempt text,value numeric(25,8))
    where (o.metric,o.protocol,o.attempt,o.value,o.performed_at)=(n.metric,n.protocol,n.attempt,n.value,$3)
  )`,[input.id,JSON.stringify(volume.observations),when]);
  for(const item of volume.observations) await client.query(
    `insert into observations(club,athlete,workout,metric,protocol,attempt,value,performed_at,visibility,source)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,'workout')
     on conflict(workout,metric,protocol,attempt) do update set visibility=excluded.visibility`,[c.id,c.athlete,input.id,item.metric,item.protocol,item.attempt,item.value,when,input.visibility]);
  if(input.visibility==="club") await client.query("insert into feed_events(workout,club,athlete) values($1,$2,$3) on conflict do nothing",[input.id,c.id,c.athlete]);
  else await client.query("delete from feed_events where workout=$1",[input.id]);
}
export async function saveFinished(c:ClubContext,input:z.infer<typeof finishInput>|z.infer<typeof editInput>,edit=false) {
  const received=now();
  return transaction(async(client)=>{
    await serialize(client,c);
    return finishInTransaction(client,c,input,edit,received);
  });
}
export async function finishTextWorkout(client:PoolClient,c:ClubContext,target:TextWorkoutTarget,visibility:"club"|"private",received:Date){
  if(target.kind!=="workout")throw new Problem(404,"There’s no unfinished workout to finish.");
  return finishInTransaction(client,c,{id:target.id,version:target.version,draft:target.draft,visibility,
    operation:crypto.randomUUID(),startedAt:received.toISOString()},false,received) as Promise<{id:string;version:number}>;
}
async function finishInTransaction(client:PoolClient,c:ClubContext,input:z.infer<typeof finishInput>|z.infer<typeof editInput>,edit:boolean,received:Date,instant=false) {
    const kind=edit?"edit":"finish";
    const old=await receipt(client,c,input.operation,kind);
    if(old) return old;
    const row=await loadOwn(client,c,input.id);
    if(row.status!==(edit?"completed":"active")) throw new Problem(409,"Workout status changed.",{workout:row});
    if(row.private_provider&&input.visibility!=="private")throw new Problem(403,"Connected workouts must stay private.");
    requireVersion(row,input.version);
    const volume=summarize(input.draft);
    if(!input.draft.rows.some(set=>set.done && (set.kind==="strength"?(set.reps??0)>0:(set.seconds??0)>0))) throw new Problem(400,"Complete at least one set or cardio segment first.");
    const dateInput="date" in input?input.date:undefined;
    if(dateInput&&dateInput>DateTime.fromJSDate(now(),{zone:row.timezone}).toISODate()!) throw new Problem(400,"Workout date cannot be in the future.");
    const confirmed="finishedAt" in input&&input.finishedAt?Date.parse(input.finishedAt):+received;
    const startedAt=instant?received:await startTime(client,c,row,edit?undefined:input.startedAt);
    if(!startedAt)throw new Problem(400,"Start the workout before finishing it.");
    const when=!row.started_at&&!row.log_date?startedAt:dateInput&&dateInput!==row.local_date?DateTime.fromISO(dateInput,{zone:row.timezone}).set({hour:12}).toJSDate():row.performed_at;
    const day=dateInput??(!row.started_at&&!row.log_date?DateTime.fromJSDate(startedAt,{zone:row.timezone}).toISODate():row.local_date);
    const finished=new Date(Math.min(+received,Math.max(+startedAt,confirmed)));
    const {rows:[saved]}=await client.query(`update workouts set status='completed', finished_at=coalesce(finished_at,$2),
      visibility=$3,draft=$4,note=$5,volume_g=$6,distance_mm=$7,version=version+1,title=$8,performed_at=$9,local_date=$10,started_at=$11,
      recap=null,recap_dependencies='[]',recap_job=null,recap_requested_at=case when $12 then clock_timestamp() end where id=$1
      returning id,version,visibility,volume_g,distance_mm,started_at,finished_at,local_date::text,occurrence`,
      [row.id,finished,input.visibility,JSON.stringify(input.draft),input.draft.note,volume.volume,volume.distance,"title" in input?input.title:row.title,when,day,startedAt,
        !row.private_provider&&!!workoutAIProvider()]);
    await rebuild(client,c,input,volume,when);
    await client.query("insert into outbox(club,source,kind,dedupe_key) values($1,$2,$3,$4)",[c.id,row.id,kind,`${row.id}:${saved.version}`]);
    const result={...saved,milestones:await milestones(client,row.id)};
    await remember(client,c,input.operation,kind,result);
    return result;
}

export type TextWorkoutTarget =
  | {kind:"workout";id:string;version:number;draft:Draft}
  | {kind:"planned";id:string;version:number;title:string;draft:Draft}
  | {kind:"new";draft:Draft};

export async function smsWorkoutTarget(c:ClubContext,units:Draft["units"],received:Date,client:Pick<PoolClient,"query">=db):Promise<TextWorkoutTarget>{
  const {rows:[workout]}=await client.query<{id:string;version:number;draft:Draft}>(
    `select id,version,draft from workouts where club=$1 and athlete=$2 and status='active'
      order by started_at desc nulls last, performed_at desc, id limit 1`,[c.id,c.athlete]);
  if(workout)return {kind:"workout",...workout};
  const {rows:[plan]}=await client.query<{id:string;version:number;title:string;prescription:{units:Draft["units"];exercises:Exercise[]}}>(
    `select o.id,o.title,o.version,o.prescription from occurrences o
      where o.club=$1 and o.athlete=$2 and o.due=$3 and ${availableOccurrence}
      and not exists(select 1 from workouts w where w.occurrence=o.id and w.status<>'discarded')
      order by o.id limit 1`,[c.id,c.athlete,DateTime.fromJSDate(received,{zone:c.timezone}).toISODate()]);
  return plan?{kind:"planned",id:plan.id,title:plan.title,version:plan.version,draft:prepare(plan.prescription.exercises,plan.prescription.units)}
    :{kind:"new",draft:prepare([],units)};
}

export async function saveSmsWorkout(c:ClubContext,phone:string,sid:string,target:TextWorkoutTarget,units:Draft["units"],entries:Exercise[],visibility:"club"|"private",received:Date){
  return transaction(async client=>{
    await serialize(client,c);
    const {rowCount}=await client.query(`select 1 from sms_phones p join memberships m on m.athlete=p.athlete
      where p.athlete=$1 and p.phone=$2 and m.club=$3 and m.status='active' for share of m`,[c.athlete,phone,c.id]);
    if(!rowCount)throw new Problem(409,"Your phone or club changed. Check Settings before texting again.");
    const recorded=await client.query("insert into sms_receipts(sid,athlete) values($1,$2) on conflict do nothing",[sid,c.athlete]);
    if(!recorded.rowCount)return null;
    return saveTextWorkout(client,c,target,units,entries,visibility,received);
  });
}

export async function saveTextWorkout(client:PoolClient,c:ClubContext,target:TextWorkoutTarget,units:Draft["units"],entries:Exercise[],visibility:"club"|"private",received:Date){
    const current=await smsWorkoutTarget(c,units,received,client);
    if(current.kind!==target.kind||(current.kind!=="new"&&target.kind!=="new"&&(current.id!==target.id||current.version!==target.version)))
      throw new Problem(409,"Your workout changed. Review it in Train before texting again.");
    const day=DateTime.fromJSDate(received,{zone:c.timezone}).toISODate();
    let rows:Draft["rows"];
    try{rows=applyTextResults(current.draft.rows,entries,units,current.draft.units);}
    catch{throw new Problem(400,"These results didn't fit the workout. Try fewer sets or review it in Train.");}
    const updated=draft.parse({...current.draft,rows});
    const added=rows.filter(row=>row.done).length-current.draft.rows.filter(row=>row.done).length;
    if(current.kind==="workout"){
      const row=await loadOwn(client,c,current.id);
      if(row.status!=="active"||row.version!==current.version)throw new Problem(409,"Your workout changed. Review it in Train before texting again.");
      if(row.occurrence&&!row.started_at&&!row.log_date){
        await client.query("update workouts set draft=$2,performed_at=$3,local_date=$4,log_date=$4,version=version+1 where id=$1",
          [row.id,JSON.stringify(updated),received,day]);
      }else await client.query("update workouts set draft=$2,version=version+1 where id=$1",[row.id,JSON.stringify(updated)]);
      return {id:row.id as string,added,completed:false};
    }
    if(current.kind==="planned"){
      const {rows:[plan]}=await client.query(`select o.id from occurrences o where o.id=$1 and o.version=$2 and o.due=$3 and ${availableOccurrence} for update`,
        [current.id,current.version,day]);
      if(!plan)throw new Problem(409,"Your workout changed. Review it in Train before texting again.");
    }
    const {rows:[row]}=await client.query<{id:string;version:number}>(`insert into workouts(club,athlete,occurrence,title,performed_at,local_date,timezone,draft,log_date,started_at)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,null) returning id,version`,[c.id,c.athlete,current.kind==="planned"?current.id:null,
      current.kind==="planned"?current.title:"Texted workout",received,day,c.timezone,JSON.stringify(updated),day]);
    if(current.kind==="new"){
      const completed=await finishInTransaction(client,c,{...row,draft:updated,visibility,operation:crypto.randomUUID()},false,received,true);
      return {id:row.id,added,completed:true,version:completed.version as number};
    }
    return {id:row.id,added,completed:false};
}
export async function discardWorkout(c:ClubContext,id:string) {
  return transaction(async(client)=>{
    await serialize(client,c);
    const row=await loadOwn(client,c,id);
    if(row.private_provider)await client.query("update connected_activities set state='dismissed' where workout=$1",[id]);
    else await detachCandidate(client,id);
    await client.query("delete from observations where workout=$1",[id]);
    await client.query("delete from feed_events where workout=$1",[id]);
    await client.query("delete from progress_photos where workout=$1",[id]);
    await client.query("update workouts set status='discarded',visibility='private',draft='{}',note='',volume_g=0,distance_mm=0,version=version+1 where id=$1",[id]);
    if(row.occurrence)await client.query(`update occurrences o set status='superseded',superseded_at=$2,version=version+1
      from group_workouts g where o.id=$1 and g.id=o.group_workout and (g.workout is null or not exists(
        select 1 from group_rsvps r where r.group_workout=g.id and r.athlete=o.athlete and r.attending))`,[row.occurrence,now()]);
    await client.query("insert into outbox(club,source,kind,dedupe_key) values($1,$2,'discard',$3)",[c.id,id,`${id}:${row.version+1}`]);
  });
}

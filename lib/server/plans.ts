import { DateTime } from "luxon";
import type { PoolClient } from "pg";
import { z } from "zod";
import { datesForPlan, fromGrams, intervalSeconds, localDate, roundLoad, toGrams, toMillimeters } from "../domain";
import { date, exercises, exerciseUnits, liftMetric, personalLoadInUnits, placementDesign, planLifts, prepare, previousPlanLoad, sharing, slug, uuid, type Draft,type Exercise } from "../training";
import { db, now, Problem, transaction } from "./db";
import type { ClubContext } from "./membership";

export const planInput=z.object({
  plan:uuid.optional(), expectedVersion:z.number().int().positive().optional(),
  title:z.string().trim().min(1).max(100), start:date,weeks:z.number().int().min(1).max(52),
  weekdays:z.array(z.number().int().min(1).max(7)).min(1).max(7),
  lighter:z.array(z.number().int().min(1).max(52)).max(52).default([]),exercises
});
const designExercises=exercises.refine(rows=>rows.every(row=>row.kind!=="strength"||row.repsMax===undefined||row.repsMax>=row.reps),
  "Maximum reps must be at least the minimum reps.");
export const templateInput=z.object({ id:uuid.optional(), version:z.number().int().positive().optional(),
  name:z.string().trim().min(1).max(100), exercises:designExercises, visibility:sharing });
const design=z.object({name:templateInput.shape.name,exercises:designExercises});
export const partnersInput=z.array(uuid).max(50).default([]);
export const placementInput=z.object({due:date,source:z.union([
  z.object({template:uuid}),design,
]),partners:partnersInput});
export const placementPartnersInput=z.object({id:uuid,version:z.number().int().positive(),partners:partnersInput,design:design.optional()});
export const moveInput=z.object({id:uuid,due:date,version:z.number().int().positive(),future:z.boolean().default(false),allowOverlap:z.boolean().default(false)});
const groupSource=z.object({kind:z.enum(["template","plan"]),id:uuid});
export const groupInput=z.object({title:z.string().trim().min(1).max(100),due:date,workout:groupSource.nullish()});
export const groupWorkoutInput=z.object({id:uuid,workout:groupSource.nullable()});
export async function saveTemplate(c:ClubContext,input:z.infer<typeof templateInput>,mode:string) {
  const params=[c.id,c.athlete,input.name,JSON.stringify(input.exercises),input.visibility,mode];
  const {rows:[row]}=input.id ?
    await db.query(`update templates set name=$3,exercises=$4,visibility=case when library_key is not null then 'club' else $5::sharing end,
      input_units=$6,version=version+1 where club=$1 and (athlete=$2 or (library_key is not null and $9)) and id=$7 and version=$8 returning id,version`,
    [...params,input.id,input.version,c.role==="owner"]) :
    await db.query("insert into templates(club,athlete,name,exercises,visibility,input_units) values($1,$2,$3,$4,$5,$6) returning id,version",params);
  if(!row) throw new Problem(409,"The template changed. Refresh before saving.");
  return row;
}
export async function favoriteTemplate(c:ClubContext,id:string,on:boolean) {
  if(on) {
    const {rowCount}=await db.query(`insert into favorites(club,athlete,template)
      select t.club,$2,t.id from templates t left join memberships m on m.club=t.club and m.athlete=t.athlete and m.status='active'
      where t.club=$1 and t.id=$3 and (t.library_key is not null or m.athlete is not null and (t.athlete=$2 or t.visibility='club'))
      on conflict do nothing`,[c.id,c.athlete,id]);
    return {changed:!!rowCount};
  }
  await db.query("delete from favorites where club=$1 and athlete=$2 and template=$3",[c.id,c.athlete,id]);
  return {changed:true};
}
export async function deleteTemplate(c:ClubContext,id:string,version:number){
  const {rowCount}=await db.query("delete from templates where club=$1 and (athlete=$2 or (library_key is not null and $5)) and id=$3 and version=$4",
    [c.id,c.athlete,id,version,c.role==="owner"]);
  if(!rowCount)throw new Problem(409,"The template is no longer editable. Refresh and try again.");
}
export async function placeWorkout(c:ClubContext,input:z.infer<typeof placementInput>,mode:string,client?:PoolClient){
  if(input.due<todayFor(c))throw new Problem(400,"Select today or a future date.");
  const place=async(client:PoolClient)=>{
    if(input.partners.length)await client.query("select id from clubs where id=$1 for update",[c.id]);
    const source=await designSource(client,c,input.source,mode);
    const rows=await scaleExercises(client,c,source.exercises,source.units,mode,{});
    return insertPlacement(client,c,input.due,source,rows,mode,input.partners);
  };
  return client?place(client):transaction(place);
}
export const workoutDesignInput=placementInput.shape.source;
export async function designSource(client:PoolClient,c:ClubContext,input:z.infer<typeof workoutDesignInput>,mode:string){
  const source="template" in input?await groupPrescription(client,c,{kind:"template",id:input.template}):{...input,units:mode};
  if(!source)throw new Problem(404,"Workout template not found.");
  return source;
}
export async function resolveDesign(client:PoolClient,c:ClubContext,input:z.infer<typeof workoutDesignInput>,mode:string){
  const source=await designSource(client,c,input,mode);
  return {source,name:source.name,exercises:await scaleExercises(client,c,source.exercises,source.units,mode,{})};
}
type PartnerSource={name:string;exercises:Exercise[];units:string};
export async function insertPlacement(client:PoolClient,c:ClubContext,due:string,source:PartnerSource,rows:Exercise[],mode:string,partners:string[]){
  const {rows:[placed]}=await client.query<{id:string}>(`insert into occurrences(club,athlete,title,original_due,due,prescription,committed_at,flexible)
    values($1,$2,$3,$4,$4,$5,$6,true) returning id`,[c.id,c.athlete,source.name,due,JSON.stringify({units:mode,exercises:rows}),now()]);
  if(partners.length)await syncPartners(client,c,placed.id,due,source,partners);
  return placed;
}
export async function publishPlan(c:ClubContext,input:z.infer<typeof planInput>,mode:string) {
  return transaction(async(client)=>{
    let id=input.plan;
    let version=1;
    if(id) {
      const {rows:[plan]}=await client.query("select id from plans where id=$1 and club=$2 and author=$3 for update",[id,c.id,c.athlete]);
      if(!plan) throw new Problem(404,"Plan not found.");
      const {rows:[head]}=await client.query("select max(version) version from plan_versions where plan=$1",[id]);
      if(head.version!==input.expectedVersion) throw new Problem(409,"Plan changed. Refresh before publishing.");
      version=head.version+1;
    } else {
      const {rows:[plan]}=await client.query("insert into plans(club,author,title) values($1,$2,$3) returning id",[c.id,c.athlete,input.title]);
      id=plan.id;
    }
    const {rows:[row]}=await client.query(`insert into plan_versions(club,plan,version,starts_on,weeks,weekdays,lighter_weeks,exercises,input_units,session_title)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id,version`,[c.id,id,version,input.start,input.weeks,input.weekdays,input.lighter,JSON.stringify(input.exercises),mode,input.title]);
    return row;
  });
}
export async function joinPlan(c:ClubContext,id:string,mode:string,overrides:Record<string,number|null>,replaceFuture:boolean) {
  return transaction(async(client)=>{
    await client.query("select id from athletes where id=$1 for update",[c.athlete]);
    const {rows:[plan]}=await client.query(`select v.*,v.starts_on::text as start,coalesce(v.session_title,p.title) as title from plan_versions v join plans p on p.id=v.plan
      join memberships m on m.club=p.club and m.athlete=p.author and m.status='active'
      where v.id=$1 and v.club=$2`,[id,c.id]);
    if(!plan) throw new Problem(404,"Plan version not found.");
    const {rows:[prior]}=await client.query<{id:string;version:number;exercises:Exercise[];load_overrides_g:Record<string,number>}>(`select v.id,v.version,v.exercises,e.load_overrides_g from enrollments e join plan_versions v on v.id=e.plan_version
      where e.athlete=$1 and v.plan=$2 order by v.version desc limit 1`,[c.athlete,plan.plan]);
    const upgrading=!!prior&&prior.version<plan.version;
    if((prior&&prior.version>plan.version)||upgrading&&!replaceFuture) throw new Problem(409,"Review the changes and confirm replacing future occurrences.");
    const lifts=planLifts(plan.exercises as Exercise[]);
    const keysByIndex=new Map(lifts.map(({index,key})=>[index,key]));
    const personalLoads=Object.fromEntries(lifts.flatMap(lift=>{
      const {name,index,key}=lift;
      const slugKey=slug(name);
      const override=Object.hasOwn(overrides,index)?overrides[index]:Object.hasOwn(overrides,slugKey)?overrides[slugKey]:undefined;
      const grams=override===undefined?previousPlanLoad(lift,lifts,prior):override===null?undefined:toGrams(override,mode);
      return typeof grams==="number"?[[key,grams]]:[];
    }));
    const joinedAt=now();
    const {rowCount}=await client.query("insert into enrollments(club,athlete,plan_version,load_overrides_g,created_at) values($1,$2,$3,$4,$5) on conflict do nothing",[c.id,c.athlete,id,JSON.stringify(personalLoads),joinedAt]);
    if(rowCount) {
      const dates=datesForPlan(plan.start,plan.weeks,plan.weekdays);
      const week=DateTime.fromJSDate(joinedAt,{zone:c.timezone}).startOf("week");
      const weekEnd=week.plus({weeks:1}).toISODate()!;
      const today=todayFor(c);
      const existing=upgrading?(await client.query(`select o.original_due::text,o.due::text from occurrences o join plan_versions v on v.id=o.plan_version
        where o.club=$1 and o.athlete=$2 and v.plan=$3 and o.status<>'superseded'
        and (o.overridden or o.status='skipped' or exists(select 1 from workouts w where w.occurrence=o.id and w.status<>'discarded'))`,[c.id,c.athlete,plan.plan])).rows:[];
      const replacing=new Map<string,string>();
      const replacesDue=(due:string)=>due>=today&&!existing.some(row=>row.original_due===due||row.due===due);
      if(upgrading){
        const {rows}=await client.query<{id:string;due:string}>(`select o.id,o.due::text from occurrences o join plan_versions v on v.id=o.plan_version
          where o.club=$1 and o.athlete=$2 and v.plan=$3 and o.original_due >= $4 and o.original_due < $5 and o.due >= $4
          and o.committed_at <= $6 and o.status='scheduled' and not o.overridden
          and not exists(select 1 from workouts w where w.occurrence=o.id and w.status<>'discarded') order by o.due,o.id`,
        [c.id,c.athlete,plan.plan,today,weekEnd,week.toJSDate()]);
        const currentDates=dates.filter(due=>due<weekEnd&&replacesDue(due));
        const moved=rows.filter(row=>!currentDates.includes(row.due));
        for(const due of currentDates){
          const replacement=rows.find(row=>row.due===due)??moved.shift();
          if(replacement)replacing.set(due,replacement.id);
        }
        await client.query(`update occurrences o set status='superseded',superseded_at=$5,version=o.version+1 from plan_versions v
        where v.id=o.plan_version and v.plan=$3 and o.club=$1 and o.athlete=$2 and o.due >= $4 and o.original_due >= $4
        and not(o.id=any($6::uuid[]))
        and o.status='scheduled' and not o.overridden and not exists(select 1 from workouts w where w.occurrence=o.id and w.status<>'discarded')`,
        [c.id,c.athlete,plan.plan,today,joinedAt,[...replacing.values()]]);
      }
      const rows=await scaleExercises(client,c,plan.exercises,plan.input_units,mode,personalLoads,keysByIndex);
      for(const due of dates) {
        if(upgrading&&!replacesDue(due)) continue;
        const week=1+Math.floor(DateTime.fromISO(due,{zone:"UTC"}).diff(DateTime.fromISO(plan.start,{zone:"UTC"}),"days").days/7);
        const adjusted=plan.lighter_weeks.includes(week) ? rows.map((row)=>({...row,sets:Math.max(1,row.sets-1)})) : rows;
        const prescription=JSON.stringify({exercises:adjusted,units:mode});
        const committed=replacing.get(due);
        if(committed)await client.query("update occurrences set plan_version=$2,title=$3,prescription=$4,due=$5,original_due=$5,version=version+1 where id=$1",
          [committed,id,plan.title,prescription,due]);
        else await client.query(`insert into occurrences(club,athlete,plan_version,title,original_due,due,prescription,committed_at)
          values($1,$2,$3,$4,$5,$5,$6,$7)`,[c.id,c.athlete,id,plan.title,due,prescription,joinedAt]);
      }
    }
    const {rows}=await client.query("select id,due::text,prescription from occurrences where athlete=$1 and plan_version=$2 order by due",[c.athlete,id]);
    return rows;
  });
}
async function scaleExercises(client:PoolClient,c:Pick<ClubContext,"id"|"athlete">,rows:Exercise[],inputUnits:string,mode:string,
  loads:Record<string,number>,keys=new Map(planLifts(rows).map(({index,key})=>[index,key]))){
  return Promise.all(rows.map(async(original,index)=>{
    const item=exerciseUnits(original,inputUnits,mode);
    const key=keys.get(index);
    if(key!==undefined&&Object.hasOwn(loads,key))return {...item,load:personalLoadInUnits(loads[key],mode),source:"Manual override"};
    if(item.kind==="cardio"&&item.paceFraction&&item.distance){
      const {rows:[reference]}=await client.query(`select value,performed_at from observations where club=$1 and athlete=$2
        and metric='mile' and protocol='measured-outdoor-v1' and performed_at<=$3 order by performed_at desc limit 1`,[c.id,c.athlete,now()]);
      const age=reference?Math.floor((+now()-+reference.performed_at)/86400000):Infinity;
      if(age>90)return {...item,source:"No recent mile result • enter a manual time"};
      return {...item,manualSeconds:item.seconds,seconds:Math.round(intervalSeconds(Number(reference.value),1609.344,toMillimeters(item.distance,mode)/1000,item.paceFraction)),
        source:`Measured mile · ${age} days old`};
    }
    if(item.kind!=="strength"||!item.fraction)return item;
    const {rows:[latest]}=await client.query(`select value,performed_at from observations where club=$1 and athlete=$2 and metric=$3 and protocol='estimated-v1'
      and performed_at<=$4 order by performed_at desc,value desc limit 1`,[c.id,c.athlete,liftMetric(item.name),now()]);
    const age=latest?Math.floor((+now()-+latest.performed_at)/86400000):Infinity;
    if(age>90)return {...item,load:undefined,source:"No recent estimate • enter a manual load"};
    return {...item,load:roundLoad(fromGrams(Number(latest.value),mode),item.fraction,mode==="metric"?2.5:5),
      source:`Estimated max · ${age} days old`};
  }));
}
export async function moveOccurrence(c:ClubContext,input:z.infer<typeof moveInput>) {
  return transaction(async(client)=>{
    const partner=await lockPartnerPlacement(client,c,input.id);
    if(partner&&partner.host!==c.athlete)throw new Problem(403,"Ask the host to reschedule this workout.");
    await client.query("select id from athletes where id=$1 for update",[c.athlete]);
    const {rows:[row]}=await client.query(`select o.*,o.due::text as date from occurrences o
      where o.id=$1 and o.club=$2 and o.athlete=$3 and o.status<>'superseded' and not exists(select 1 from workouts w where w.occurrence=o.id and w.status<>'discarded' and w.started_at is not null) for update`,[input.id,c.id,c.athlete]);
    if(!row) throw new Problem(404,"Editable session not found.");
    if(row.version!==input.version) throw new Problem(409,"The schedule changed.");
    if(row.flexible&&input.due<todayFor(c))throw new Problem(400,"Select today or a future date.");
    const entries = input.future && row.plan_version ? (await client.query(
      `select o.id,o.due::text as date from occurrences o where o.club=$1 and o.athlete=$2 and o.plan_version=$3 and
       (o.id=$4 or (o.original_due>$5 and not o.overridden and o.status='scheduled')) and
       not exists(select 1 from workouts w where w.occurrence=o.id and w.status<>'discarded' and w.started_at is not null)`,
      [c.id,c.athlete,row.plan_version,row.id,row.original_due])).rows : [row];
    const shift=DateTime.fromISO(input.due,{zone:"UTC"}).diff(DateTime.fromISO(row.date,{zone:"UTC"}),"days").days;
    const mapped=entries.map(entry=>({id:entry.id,date:DateTime.fromISO(entry.date,{zone:"UTC"}).plus({days:shift}).toISODate()}));
    if(!input.allowOverlap) {
      const {rowCount}=await client.query(`select 1 from occurrences where club=$1 and athlete=$2 and due=any($3::date[])
        and status='scheduled' and not(id=any($4::uuid[])) limit 1`,[c.id,c.athlete,mapped.map(entry=>entry.date),mapped.map(entry=>entry.id)]);
      if(rowCount) throw new Problem(409,"An existing workout overlaps one of the new dates.",{overlap:true});
    }
    for(const target of mapped) await client.query(`update occurrences set due=$2,version=version+1,overridden=true,status='scheduled',
      original_due=case when flexible and ($3 < (date_trunc('week',original_due)::timestamp at time zone $4)
        or committed_at > (date_trunc('week',original_due)::timestamp at time zone $4))
        then $2 else original_due end,
      committed_at=case when flexible and ($3 < (date_trunc('week',original_due)::timestamp at time zone $4)
        or committed_at > (date_trunc('week',original_due)::timestamp at time zone $4))
        and date_trunc('week',original_due)<>date_trunc('week',$2::date) then $3 else committed_at end
      where id=$1`,[target.id,target.date,now(),c.timezone]);
    if(partner){
      await client.query("update group_workouts set due=$2 where id=$1",[partner.id,input.due]);
      await client.query(`update occurrences o set due=$3,original_due=case when $4 < (date_trunc('week',original_due)::timestamp at time zone $5)
        or committed_at > (date_trunc('week',original_due)::timestamp at time zone $5) then $3 else original_due end,
        committed_at=case when date_trunc('week',original_due)<>date_trunc('week',$3::date) and
        ($4 < (date_trunc('week',original_due)::timestamp at time zone $5) or committed_at > (date_trunc('week',original_due)::timestamp at time zone $5))
        then $4 else committed_at end,version=version+1
        where group_workout=$1 and athlete<>$2 and status<>'superseded'
        and not exists(select 1 from workouts w where w.occurrence=o.id and w.status<>'discarded' and w.started_at is not null)`,
      [partner.id,c.athlete,input.due,now(),c.timezone]);
    }
    return {count:mapped.length};
  });
}
async function detachUnstarted(client:PoolClient,occurrence:string){
  await client.query("update workouts set occurrence=null where occurrence=$1 and status='active' and started_at is null",[occurrence]);
}
async function replaceUnstarted(client:PoolClient,occurrence:string,title:string,rows:Exercise[],mode:Draft["units"]){
  const {rows:[previous]}=await client.query<{prescription:{exercises:Exercise[];units:Draft["units"]}}>(
    "select prescription from occurrences where id=$1",[occurrence]);
  const {rows:baselineRows,...baseline}=prepare(previous.prescription.exercises,previous.prescription.units);
  await client.query(`update workouts set title=$2,draft=$3::jsonb || jsonb_build_object('note',coalesce(draft->>'note','')),version=version+1
    where occurrence=$1 and status='active' and started_at is null and draft-'rows'-'note'=($4::jsonb-'note')
    and (select coalesce(jsonb_agg(row-'id' order by position),'[]') from jsonb_array_elements(draft->'rows') with ordinality as sets(row,position))=$5::jsonb`,
  [occurrence,title,JSON.stringify(prepare(rows,mode)),JSON.stringify(baseline),JSON.stringify(baselineRows.map(row=>({...row,id:undefined})))]);
}
export async function removePlacement(c:ClubContext,id:string,version:number){
  return transaction(async client=>{
    const partner=await lockPartnerPlacement(client,c,id);
    await client.query("select id from athletes where id=$1 for update",[c.athlete]);
    const {rowCount}=await client.query(`update occurrences o set status='superseded',superseded_at=$5,version=version+1
      where id=$1 and club=$2 and athlete=$3 and version=$4 and flexible and status='scheduled'
      and not exists(select 1 from workouts w where w.occurrence=o.id and w.status<>'discarded' and w.started_at is not null)`,[id,c.id,c.athlete,version,now()]);
    if(!rowCount)throw new Problem(409,"Only an unstarted workout can be removed. Refresh the calendar and try again.");
    await detachUnstarted(client,id);
    if(partner?.host===c.athlete)await syncPartners(client,c,id,partner.due,partner.workout!,[],partner.id);
  });
}
async function lockPartnerPlacement(client:PoolClient,c:ClubContext,id:string){
  await client.query("select id from clubs where id=$1 for update",[c.id]);
  const {rows:[group]}=await client.query<GroupSession>(`select g.id,g.host,g.title,g.due::text,g.workout from group_workouts g
    join occurrences o on o.group_workout=g.id where o.id=$1 and o.club=$2 and o.athlete=$3 and g.partner_session for update of g`,
  [id,c.id,c.athlete]);
  if(group)await client.query(`select a.id from athletes a where a.id=$2 or exists(
    select 1 from group_rsvps r where r.group_workout=$1 and r.athlete=a.id) order by a.id for update`,[group.id,c.athlete]);
  return group;
}
export async function skipOccurrence(c:ClubContext,id:string) {
  return transaction(async client=>{
    if(await lockPartnerPlacement(client,c,id))throw new Problem(400,"Remove this partner workout from your calendar instead.");
    await client.query("select id from athletes where id=$1 for update",[c.athlete]);
    const {rowCount}=await client.query(`update occurrences o set status='skipped',version=version+1 where id=$1 and club=$2 and athlete=$3 and status='scheduled'
      and not exists(select 1 from workouts w where w.occurrence=o.id and w.status<>'discarded' and w.started_at is not null)`,[id,c.id,c.athlete]);
    if(!rowCount) throw new Problem(404,"Editable session not found.");
    await detachUnstarted(client,id);
  });
}
export async function copyOccurrence(c:ClubContext,id:string,due:string,allowOverlap:boolean) {
  if(due<todayFor(c))throw new Problem(400,"Select today or a future date.");
  return transaction(async(client)=>{
    await client.query("select id from athletes where id=$1 for update",[c.athlete]);
    const {rows:[source]}=await client.query("select title,prescription from occurrences where id=$1 and club=$2 and athlete=$3 and status<>'superseded'",[id,c.id,c.athlete]);
    if(!source)throw new Problem(404,"Session not found.");
    if(!allowOverlap&&(await client.query("select 1 from occurrences where club=$1 and athlete=$2 and due=$3 and status='scheduled' limit 1",[c.id,c.athlete,due])).rowCount) throw new Problem(409,"A workout is already scheduled on that date.");
    const {rows:[saved]}=await client.query(`insert into occurrences(club,athlete,title,original_due,due,prescription,committed_at,flexible)
      values($1,$2,$3,$4,$4,$5,$6,true) returning id`,[c.id,c.athlete,source.title,due,JSON.stringify(source.prescription),now()]);
    return saved;
  });
}
export const todayFor=(c:ClubContext)=>localDate(c.timezone,now().toISOString());
export async function votePlan(c:ClubContext,id:string,support:boolean) {
  const {rowCount}=await db.query(`insert into plan_votes(club,athlete,plan_version,support)
    select v.club,$2,v.id,$4 from plan_versions v join plans p on p.id=v.plan
    join memberships m on m.club=p.club and m.athlete=p.author and m.status='active'
    where v.club=$1 and v.id=$3 on conflict(athlete,plan_version) do update set support=excluded.support`,[c.id,c.athlete,id,support]);
  if(!rowCount)throw new Problem(404,"Plan not found.");
}
export async function planMeetup(c:ClubContext,input:z.infer<typeof groupInput>) {
  if(input.due<todayFor(c))throw new Problem(400,"Meetup must be today or later.");
  return transaction(async client=>{
    const workout=await groupPrescription(client,c,input.workout);
    const {rows:[row]}=await client.query("insert into group_workouts(club,host,title,due,workout) values($1,$2,$3,$4,$5) returning id",
      [c.id,c.athlete,input.title,input.due,workout]);
    return row;
  });
}
type GroupPrescription=(z.infer<typeof groupSource>|{kind:"design"})&PartnerSource;
type GroupSession={id:string;host:string;title:string;due:string;workout:GroupPrescription|null;partner_session?:boolean};
async function syncPartners(client:PoolClient,c:ClubContext,occurrence:string,due:string,source:PartnerSource,partners:string[],groupId?:string,replace=false){
  const selected=[...new Set(partners)].filter(id=>id!==c.athlete);
  const {rows:members}=await client.query<{id:string;units:string;active:boolean;attending:boolean|null}>(`select a.id,a.units,
    coalesce(m.status='active',false) active,r.attending from athletes a
    left join memberships m on (m.club,m.athlete)=($1,a.id)
    left join group_rsvps r on (r.group_workout,r.athlete)=($3,a.id)
    where a.id=any($2::uuid[]) or r.athlete is not null order by a.id for update of a`,[c.id,selected,groupId??null]);
  if(selected.some(id=>!members.some(member=>member.id===id&&member.active)))throw new Problem(400,"Choose active members of this club.");
  if(!groupId&&!selected.length)return;
  const workout:GroupPrescription={...source,kind:"design"};
  if(!groupId){
    groupId=(await client.query<{id:string}>(`insert into group_workouts(club,host,title,due,workout,partner_session)
      values($1,$2,$3,$4,$5,true) returning id`,[c.id,c.athlete,source.name,due,workout])).rows[0].id;
    await client.query("update occurrences set group_workout=$2 where id=$1",[occurrence,groupId]);
    await client.query("insert into group_rsvps(group_workout,club,athlete,attending) values($1,$2,$3,true)",[groupId,c.id,c.athlete]);
  }else if(replace){
    await client.query("update group_workouts set title=$2,workout=$3 where id=$1",[groupId,source.name,workout]);
  }
  for(const member of members){
    if(member.id===c.athlete)continue;
    const attending=selected.includes(member.id);
    if(attending===member.attending&&!(attending&&replace))continue;
    await client.query(`insert into group_rsvps(group_workout,club,athlete,attending) values($1,$2,$3,$4)
      on conflict(group_workout,athlete) do update set attending=excluded.attending`,[groupId,c.id,member.id,attending]);
    await groupOccurrence(client,c,{id:groupId,host:c.athlete,title:source.name,due,workout,partner_session:true},member.id,member.units,attending,replace);
  }
}
export async function updatePlacementPartners(c:ClubContext,input:z.infer<typeof placementPartnersInput>,mode:string){
  return transaction(async client=>{
    await client.query("select id from clubs where id=$1 for update",[c.id]);
    const {rows:[initial]}=await client.query("select group_workout from occurrences where id=$1 and club=$2 and athlete=$3",[input.id,c.id,c.athlete]);
    const group=initial?.group_workout?await lockedMeetup(client,c,initial.group_workout):null;
    if(group&&(!group.partner_session||group.host!==c.athlete))throw new Problem(403,"Only the host can change lifting partners.");
    await client.query("select id from athletes where id=$1 for update",[c.athlete]);
    const {rows:[row]}=await client.query(`select o.title,o.due::text,o.prescription,o.version from occurrences o where
      o.id=$1 and o.club=$2 and o.athlete=$3 and o.flexible and o.status='scheduled' and o.due>=$4
      and not exists(select 1 from workouts w where w.occurrence=o.id and w.status<>'discarded' and w.started_at is not null) for update`,
    [input.id,c.id,c.athlete,todayFor(c)]);
    if(!row||row.version!==input.version)throw new Problem(409,"Only the current unstarted workout can be changed.");
    const source:PartnerSource=input.design?{...input.design,units:mode,exercises:input.design.exercises.map(placementDesign)}:
      group?.workout??{name:row.title,units:row.prescription.units,exercises:row.prescription.exercises.map(placementDesign)};
    if(input.design){
      const scaled=await scaleExercises(client,c,source.exercises,source.units,mode,{});
      await replaceUnstarted(client,input.id,source.name,scaled,mode==="metric"?"metric":"imperial");
      await client.query("update occurrences set title=$2,prescription=$3 where id=$1",[input.id,source.name,JSON.stringify({units:mode,exercises:scaled})]);
    }
    await syncPartners(client,c,input.id,row.due,source,input.partners,group?.id,!!input.design);
    await client.query("update occurrences set version=version+1 where id=$1",[input.id]);
  });
}
async function groupPrescription(client:PoolClient,c:ClubContext,source:z.infer<typeof groupSource>|null|undefined):Promise<GroupPrescription|null>{
  if(!source)return null;
  const {rows:[row]}=await client.query<PartnerSource>(source.kind==="template"?
    `select t.name,t.exercises,t.input_units units from templates t left join memberships m on (m.club,m.athlete)=(t.club,t.athlete) and m.status='active'
      where t.club=$1 and t.id=$2 and (t.library_key is not null or m.athlete is not null and (t.athlete=$3 or t.visibility='club'))`:
    `select coalesce(v.session_title,p.title) name,v.exercises,v.input_units units from plan_versions v
      join plans p on p.id=v.plan join memberships m on (m.club,m.athlete)=(p.club,p.author) and m.status='active'
      where v.club=$1 and v.id=$2`,source.kind==="template"?[c.id,source.id,c.athlete]:[c.id,source.id]);
  if(!row)throw new Problem(404,"Workout attachment not found.");
  return {...source,...row};
}
async function lockedMeetup(client:PoolClient,c:ClubContext,id:string,allowPastPartner=false){
  const {rows:[group]}=await client.query<GroupSession>(`select g.id,g.host,g.title,g.due::text,g.workout,g.partner_session from group_workouts g
    join memberships m on (m.club,m.athlete)=(g.club,g.host) and m.status='active'
    where g.club=$1 and g.id=$2 and (g.due>=$3 or ($4 and g.partner_session)) for update of g`,[c.id,id,todayFor(c),allowPastPartner]);
  if(!group)throw new Problem(404,"Upcoming meetup not found.");
  return group;
}
async function groupOccurrence(client:PoolClient,c:Pick<ClubContext,"id"|"timezone">,group:GroupSession,athlete:string,mode:string,attending:boolean,replace:boolean){
  const {rows:[existing]}=await client.query<{id:string;status:string;started:boolean}>(`select o.id,o.status,
    exists(select 1 from workouts w where w.occurrence=o.id and w.status<>'discarded' and w.started_at is not null) started
    from occurrences o where o.group_workout=$1 and o.athlete=$2`,[group.id,athlete]);
  if(existing?.started)return;
  if(!attending||!group.workout){
    if(existing&&existing.status!=="superseded")await client.query(`update occurrences set status='superseded',superseded_at=$2,version=version+1 where id=$1`,
      [existing.id,now()]);
    if(existing)await detachUnstarted(client,existing.id);
    return;
  }
  if(existing&&existing.status!=="superseded"&&!replace)return;
  const source=group.workout;
  const overrides=source.kind==="plan"?(await client.query<{load_overrides_g:Record<string,number>}>(
    "select load_overrides_g from enrollments where club=$1 and athlete=$2 and plan_version=$3",[c.id,athlete,source.id])).rows[0]?.load_overrides_g:{};
  const rows=await scaleExercises(client,{id:c.id,athlete},source.exercises,source.units,mode,overrides??{});
  const prescription=JSON.stringify({units:mode,exercises:rows});
  if(existing){
    if(group.partner_session)await replaceUnstarted(client,existing.id,group.title,rows,mode==="metric"?"metric":"imperial");
    else await detachUnstarted(client,existing.id);
    await client.query(`update occurrences set prescription=$2,version=version+1,
      title=case when $6 then $5 else title end,due=case when $6 then $7::date else due end,
      original_due=case when $6 and status='superseded' then $7::date else original_due end,
      committed_at=case when status='superseded' and ($6 or superseded_at <= (date_trunc('week',original_due)::timestamp at time zone $3))
        then $4 else committed_at end,
      status=case when status='superseded' then 'scheduled'::occurrence_status else status end,superseded_at=null
      where id=$1`,[existing.id,prescription,c.timezone,now(),group.title,!!group.partner_session,group.due]);
  }else{
    await client.query(`insert into occurrences(club,athlete,title,original_due,due,prescription,committed_at,group_workout)
      values($1,$2,$3,$4,$4,$5,$6,$7)`,[c.id,athlete,group.title,group.due,prescription,now(),group.id]);
  }
}
export async function setMeetupWorkout(c:ClubContext,input:z.infer<typeof groupWorkoutInput>){
  return transaction(async client=>{
    const group=await lockedMeetup(client,c,input.id);
    if(group.partner_session)throw new Problem(400,"Edit this workout from its calendar entry.");
    if(group.host!==c.athlete)throw new Problem(403,"Only the host can change the attached workout.");
    if(group.due===todayFor(c))throw new Problem(400,"Change the attached workout before the meetup date.");
    group.workout=await groupPrescription(client,c,input.workout);
    await client.query("update group_workouts set workout=$2 where id=$1",[group.id,group.workout]);
    const {rows}=await client.query<{id:string;units:string}>(`select a.id,a.units from group_rsvps r join athletes a on a.id=r.athlete
      join memberships m on (m.club,m.athlete)=(r.club,r.athlete) and m.status='active'
      where r.group_workout=$1 and r.attending order by a.id for update of a`,[group.id]);
    for(const a of rows)await groupOccurrence(client,c,group,a.id,a.units,true,true);
    return {id:group.id};
  });
}
export async function rsvp(c:ClubContext,id:string,attending:boolean) {
  return transaction(async client=>{
    const group=await lockedMeetup(client,c,id,true);
    if(group.partner_session&&(attending||group.host===c.athlete||!(await client.query(
      "select 1 from group_rsvps where group_workout=$1 and athlete=$2 and attending",[id,c.athlete])).rowCount))
      throw new Problem(403,"Only a tagged partner can leave this workout.");
    const {rows:[athlete]}=await client.query<{units:string}>(`select a.units from athletes a join memberships m on m.athlete=a.id
      where m.club=$1 and a.id=$2 and m.status='active' for update of a`,[c.id,c.athlete]);
    if(!athlete)throw new Problem(403,"Club membership is no longer active.");
    await client.query(`insert into group_rsvps(group_workout,club,athlete,attending) values($1,$2,$3,$4)
      on conflict(group_workout,athlete) do update set attending=excluded.attending`,[id,c.id,c.athlete,attending]);
    await groupOccurrence(client,c,group,c.athlete,athlete.units,attending,false);
    if(group.partner_session)await client.query("update occurrences set version=version+1 where group_workout=$1 and athlete=$2",[group.id,group.host]);
  });
}

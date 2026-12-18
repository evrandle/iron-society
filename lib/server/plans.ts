import { DateTime } from "luxon";
import { z } from "zod";
import { datesForPlan, fromGrams, intervalSeconds, localDate, roundLoad, toGrams, toMillimeters } from "../domain";
import { date, exercises, exerciseUnits, liftMetric, personalLoadInUnits, planLifts, previousPlanLoad, sharing, slug, uuid, type Exercise } from "../training";
import { db, now, Problem, transaction } from "./db";
import type { ClubContext } from "./membership";

export const planInput=z.object({
  plan:uuid.optional(), expectedVersion:z.number().int().positive().optional(),
  title:z.string().trim().min(1).max(100), start:date,weeks:z.number().int().min(1).max(52),
  weekdays:z.array(z.number().int().min(1).max(7)).min(1).max(7),
  lighter:z.array(z.number().int().min(1).max(52)).max(52).default([]),exercises
});
export const templateInput=z.object({ id:uuid.optional(), version:z.number().int().positive().optional(),
  name:z.string().trim().min(1).max(100), exercises, visibility:sharing });
export const moveInput=z.object({id:uuid,due:date,version:z.number().int().positive(),future:z.boolean().default(false),allowOverlap:z.boolean().default(false)});
export const groupInput=z.object({title:z.string().trim().min(1).max(100),due:date});
export async function saveTemplate(c:ClubContext,input:z.infer<typeof templateInput>,mode:string) {
  const params=[c.id,c.athlete,input.name,JSON.stringify(input.exercises),input.visibility,mode];
  const {rows:[row]}=input.id ?
    await db.query("update templates set name=$3,exercises=$4,visibility=$5,input_units=$6,version=version+1 where club=$1 and athlete=$2 and id=$7 and version=$8 returning id,version",[...params,input.id,input.version]) :
    await db.query("insert into templates(club,athlete,name,exercises,visibility,input_units) values($1,$2,$3,$4,$5,$6) returning id,version",params);
  if(!row) throw new Problem(409,"The template changed. Refresh before saving.");
  return row;
}
export async function favoriteTemplate(c:ClubContext,id:string,on:boolean) {
  if(on) {
    const {rowCount}=await db.query(`insert into favorites(club,athlete,template)
      select t.club,$2,t.id from templates t join memberships m on m.club=t.club and m.athlete=t.athlete and m.status='active'
      where t.club=$1 and t.id=$3 and (t.athlete=$2 or t.visibility='club') on conflict do nothing`,[c.id,c.athlete,id]);
    return {changed:!!rowCount};
  }
  await db.query("delete from favorites where club=$1 and athlete=$2 and template=$3",[c.id,c.athlete,id]);
  return {changed:true};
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
      const rows= await Promise.all((plan.exercises as Exercise[]).map(async(original,index)=>{
        const item=exerciseUnits(original,plan.input_units,mode);
        const key=keysByIndex.get(index);
        if(key!==undefined&&Object.hasOwn(personalLoads,key)) return {...item,load:personalLoadInUnits(personalLoads[key],mode),source:"Manual override"};
        if(item.kind==="cardio" && item.paceFraction && item.distance) {
          const {rows:[reference]}=await client.query(`select value,performed_at from observations where club=$1 and athlete=$2
            and metric='mile' and protocol='measured-outdoor-v1' and performed_at<=$3 order by performed_at desc limit 1`,[c.id,c.athlete,now()]);
          const age=reference?Math.floor((+now()-+reference.performed_at)/86400000):Infinity;
          if(age>90)return {...item,source:"No recent mile result • enter a manual time"};
          return {...item,seconds:Math.round(intervalSeconds(Number(reference.value),1609.344,toMillimeters(item.distance,mode)/1000,item.paceFraction)),
            source:`Measured mile · ${age} days old`};
        }
        if(item.kind!=="strength" || !item.fraction) return item;
        const {rows:[latest]}=await client.query(
          `select value,performed_at from observations where club=$1 and athlete=$2 and metric=$3 and protocol='estimated-v1'
           and performed_at<=$4 order by performed_at desc,value desc limit 1`,[c.id,c.athlete,liftMetric(item.name),now()]);
        const age=latest?Math.floor((+now()-+latest.performed_at)/86400000):Infinity;
        if(age>90) return {...item,load:undefined,source:"No recent estimate • enter a manual load"};
        return {...item,load:roundLoad(fromGrams(Number(latest.value),mode),item.fraction,mode==="metric"?2.5:5),
          source:`Estimated max · ${age} days old`};
      }));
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
export async function moveOccurrence(c:ClubContext,input:z.infer<typeof moveInput>) {
  return transaction(async(client)=>{
    await client.query("select id from athletes where id=$1 for update",[c.athlete]);
    const {rows:[row]}=await client.query(`select o.*,o.due::text as date from occurrences o
      where o.id=$1 and o.club=$2 and o.athlete=$3 and o.status<>'superseded' and not exists(select 1 from workouts w where w.occurrence=o.id and w.status<>'discarded') for update`,[input.id,c.id,c.athlete]);
    if(!row) throw new Problem(404,"Editable session not found.");
    if(row.version!==input.version) throw new Problem(409,"The schedule changed.");
    const entries = input.future && row.plan_version ? (await client.query(
      `select o.id,o.due::text as date from occurrences o where o.club=$1 and o.athlete=$2 and o.plan_version=$3 and
       (o.id=$4 or (o.original_due>$5 and not o.overridden and o.status='scheduled')) and
       not exists(select 1 from workouts w where w.occurrence=o.id and w.status<>'discarded')`,
      [c.id,c.athlete,row.plan_version,row.id,row.original_due])).rows : [row];
    const shift=DateTime.fromISO(input.due,{zone:"UTC"}).diff(DateTime.fromISO(row.date,{zone:"UTC"}),"days").days;
    const mapped=entries.map(entry=>({id:entry.id,date:DateTime.fromISO(entry.date,{zone:"UTC"}).plus({days:shift}).toISODate()}));
    if(!input.allowOverlap) {
      const {rowCount}=await client.query(`select 1 from occurrences where club=$1 and athlete=$2 and due=any($3::date[])
        and status='scheduled' and not(id=any($4::uuid[])) limit 1`,[c.id,c.athlete,mapped.map(entry=>entry.date),mapped.map(entry=>entry.id)]);
      if(rowCount) throw new Problem(409,"An existing workout overlaps one of the new dates.",{overlap:true});
    }
    for(const target of mapped) await client.query("update occurrences set due=$2,version=version+1,overridden=true,status='scheduled' where id=$1",[target.id,target.date]);
    return {count:mapped.length};
  });
}
export async function skipOccurrence(c:ClubContext,id:string) {
  const {rowCount}=await db.query(`update occurrences o set status='skipped',version=version+1 where id=$1 and club=$2 and athlete=$3 and status='scheduled'
    and not exists(select 1 from workouts w where w.occurrence=o.id and w.status<>'discarded')`,[id,c.id,c.athlete]);
  if(!rowCount) throw new Problem(404,"Editable session not found.");
}
export async function copyOccurrence(c:ClubContext,id:string,due:string,allowOverlap:boolean) {
  if(due<todayFor(c))throw new Problem(400,"Select today or a future date.");
  return transaction(async(client)=>{
    await client.query("select id from athletes where id=$1 for update",[c.athlete]);
    const {rows:[source]}=await client.query("select title,prescription from occurrences where id=$1 and club=$2 and athlete=$3 and status<>'superseded'",[id,c.id,c.athlete]);
    if(!source)throw new Problem(404,"Session not found.");
    if(!allowOverlap&&(await client.query("select 1 from occurrences where club=$1 and athlete=$2 and due=$3 and status='scheduled' limit 1",[c.id,c.athlete,due])).rowCount) throw new Problem(409,"A workout is already scheduled on that date.");
    const {rows:[saved]}=await client.query(`insert into occurrences(club,athlete,title,original_due,due,prescription,committed_at)
      values($1,$2,$3,$4,$4,$5,$6) returning id`,[c.id,c.athlete,source.title,due,JSON.stringify(source.prescription),now()]);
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
  const {rows:[row]}=await db.query("insert into group_workouts(club,host,title,due) values($1,$2,$3,$4) returning id",[c.id,c.athlete,input.title,input.due]);
  return row;
}
export async function rsvp(c:ClubContext,id:string,attending:boolean) {
  const {rowCount}=await db.query(`insert into group_rsvps(group_workout,club,athlete,attending)
    select g.id,g.club,$2,$4 from group_workouts g join memberships m on m.club=g.club and m.athlete=g.host and m.status='active'
    where g.club=$1 and g.id=$3 and g.due>=$5 on conflict(group_workout,athlete) do update set attending=excluded.attending`,
  [c.id,c.athlete,id,attending,todayFor(c)]);
  if(!rowCount)throw new Problem(404,"Upcoming meetup not found.");
}

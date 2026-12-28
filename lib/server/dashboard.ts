import { z } from "zod";
import { DateTime } from "luxon";
import { goalProgress, toGrams, weekBounds } from "../domain";
import { benchmarkProtocols, date, metrics, sharing, standards, units, uuid } from "../training";
import { db,now,Problem,transaction } from "./db";
import type { ClubContext } from "./membership";
import type { Feed,Workout } from "../view";
import { groupFeedRows,type FeedRow } from "../group-sessions";
import { feedPhotos } from "./club-history";
import { recapExercises,visibleRecap } from "./workout-recap";

const visibleObs=`from observations o join memberships m on m.club=o.club and m.athlete=o.athlete
  join athletes a on a.id=o.athlete where o.club=$1 and m.status='active' and (o.athlete=$2 or o.visibility='club')`;
const eligibleRank=`case when o.metric in ('mile','5k','10k','400m','2k-row') then -o.value else o.value end`;
const previousResult=`b.club=o.club and b.athlete=o.athlete and b.metric=o.metric and b.protocol=o.protocol and b.visibility='club' and b.performed_at<o.performed_at`;
const personalRecord=`exists(select 1 from observations b where ${previousResult})
  and not exists(select 1 from observations b where ${previousResult}
  and case when o.metric in ('mile','5k','10k','400m','2k-row') then b.value<=o.value else b.value>=o.value end)`;
const feedCursor=z.object({at:z.iso.datetime(),id:uuid});
export async function workoutHistory(c:ClubContext,cursor:string|null){
  let marker:z.infer<typeof feedCursor>|null=null;
  if(cursor!==null){
    try{marker=feedCursor.parse(JSON.parse(Buffer.from(cursor,"base64url").toString()));}
    catch{throw new Problem(400,"Invalid workout history cursor.");}
  }
  const {rows}=await db.query<Workout&{at:string}>(`select id,title,local_date::text,visibility,volume_g,distance_mm,
    to_char(performed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') at
    from workouts where club=$1 and athlete=$2 and status='completed'
    and ($3::timestamptz is null or (performed_at,id)<($3,$4::uuid))
    order by performed_at desc,id desc limit 33`,[c.id,c.athlete,marker?.at??null,marker?.id??null]);
  const last=rows[31];
  return {items:rows.slice(0,32).map(({at:_,...workout})=>{void _;return workout;}),
    next:rows.length>32?Buffer.from(JSON.stringify({at:last.at,id:last.id})).toString("base64url"):null};
}
export async function feed(c:ClubContext,cursor:string|null,session:string):Promise<Feed> {
  let marker:null|z.infer<typeof feedCursor>=null;
  if(cursor) {
    try { marker=feedCursor.parse(JSON.parse(Buffer.from(cursor,"base64url").toString())); }
    catch { throw new Problem(400,"Invalid feed cursor."); }
  }
  const {rows}=await db.query<FeedRow&{exercise_source:unknown}>(`with visible as (
    select f.workout,f.created_at,g.id group_id,coalesce(g.id,f.workout) post_id
    from feed_events f join workouts w on w.id=f.workout
    join memberships m on m.club=f.club and m.athlete=f.athlete and m.status='active'
    left join occurrences s on s.id=w.occurrence left join group_workouts g on g.id=s.group_workout
    where f.club=$1 and w.visibility='club' and w.status='completed'
  ), page as (
    select post_id,min(created_at) at from visible group by post_id
    having $3::timestamptz is null or (min(created_at),post_id)<($3,$4::uuid)
    order by at desc,post_id desc limit 13
  )
  select p.post_id,to_char(p.at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') post_at,
    g.title group_title,g.due::text group_due,v.workout id,w.title,w.athlete,w.performed_at,w.local_date::text,w.visibility,w.volume_g,w.distance_mm,
    a.name,a.initials,${visibleRecap} recap,case when w.private_provider is null then w.draft end exercise_source,
    (select count(*)::int from reactions r join memberships rm on rm.club=r.club and rm.athlete=r.athlete and rm.status='active' where r.workout=w.id and r.emoji='👏') as reactions,
    exists(select 1 from reactions r where r.workout=w.id and r.athlete=$2 and r.emoji='👏') as reacted,
    (select coalesce(jsonb_agg(x order by x.created_at),'[]') from (select co.id,co.body,ca.name,co.athlete,co.created_at from comments co
       join memberships cm on cm.club=co.club and cm.athlete=co.athlete and cm.status='active'
       join athletes ca on ca.id=co.athlete where co.workout=w.id order by co.created_at desc limit 15) x) as comments,
    (select coalesce(jsonb_agg(distinct o.metric),'[]') from observations o where o.workout=w.id and o.visibility='club' and ${personalRecord}) as prs
    from page p join visible v on v.post_id=p.post_id join workouts w on w.id=v.workout join athletes a on a.id=w.athlete
    left join group_workouts g on g.id=v.group_id
    order by p.at desc,p.post_id desc,v.created_at,v.workout`,[c.id,c.athlete,marker?.at??null,marker?.id??null]);
  const page=groupFeedRows(rows.map(({exercise_source,...row})=>({...row,exercises:recapExercises(exercise_source)}))),last=page[11];
  const items=page.slice(0,12).map(p=>p.item);
  const results=items.flatMap(item=>item.group?item.group.results:[item]);
  const byWorkout=new Map(results.map(item=>[item.id,item]));
  for(const photo of await feedPhotos(c,session,results.map(item=>item.id))){
    const item=byWorkout.get(photo.workout!);
    if(item)(item.photos??=[]).push(photo);
  }
  return {items,next:page.length>12?Buffer.from(JSON.stringify({at:last.at,id:last.item.id})).toString("base64url"):null};
}
export async function react(c:ClubContext,workout:string,on:boolean) {
  if(!on) {
    await db.query("delete from reactions where club=$1 and workout=$2 and athlete=$3 and emoji='👏'",[c.id,workout,c.athlete]);
  } else {
    const {rowCount}=await db.query(`insert into reactions(club,workout,athlete,emoji)
      select f.club,f.workout,$3,'👏' from feed_events f join memberships m on m.club=f.club and m.athlete=f.athlete and m.status='active'
      join workouts w on w.id=f.workout where f.club=$1 and f.workout=$2 and w.visibility='club' and w.status='completed' on conflict do nothing`,[c.id,workout,c.athlete]);
    if(!rowCount && !(await db.query("select 1 from reactions where club=$1 and workout=$2 and athlete=$3",[c.id,workout,c.athlete])).rowCount) throw new Problem(404,"Workout is no longer shared.");
  }
}
export async function comment(c:ClubContext,workout:string,body:string) {
  const {rowCount}=await db.query(`insert into comments(club,workout,athlete,body)
    select f.club,f.workout,$3,$4 from feed_events f join memberships m on m.club=f.club and m.athlete=f.athlete and m.status='active'
    join workouts w on w.id=f.workout where f.club=$1 and f.workout=$2 and w.visibility='club' and w.status='completed'`,[c.id,workout,c.athlete,body]);
  if(!rowCount) throw new Problem(404,"Workout is no longer shared.");
}
export const testInput=z.object({metric:metrics,value:z.number().min(-1000).max(1000000),units,date,visibility:sharing,
  mode:z.enum(["standard","tested","indoor"]).default("standard")}).refine(input=>input.metric==="sit-and-reach"||input.value>0,{message:"Enter a positive result."});
function canonical(metric:keyof typeof standards,value:number,mode:string) {
  return standards[metric].type==="load"?toGrams(value,mode):value;
}
export async function recordTest(c:ClubContext,input:z.infer<typeof testInput>) {
  const protocol=benchmarkProtocols(input.metric).find(option=>option.mode===input.mode)?.id??standards[input.metric].protocol;
  const current=DateTime.fromJSDate(now(),{zone:c.timezone});
  if(input.date>current.toISODate()!) throw new Problem(400,"Test date cannot be in the future.");
  const when=input.date===current.toISODate()?current:DateTime.fromISO(input.date,{zone:c.timezone}).set({hour:12});
  const {rows:[row]}=await db.query(`insert into observations(club,athlete,metric,protocol,attempt,value,performed_at,visibility,source,local_date,timezone)
    values($1,$2,$3,$4,'manual',$5,$6,$7,'manual',$8,$9) returning id,value,protocol`,
    [c.id,c.athlete,input.metric,protocol,canonical(input.metric,input.value,input.units),when.toJSDate(),input.visibility,input.date,c.timezone]);
  return row;
}
export const goalInput=z.object({id:uuid.optional(),version:z.number().int().positive().optional(),
  title:z.string().trim().min(1).max(100),metric:metrics,units,
  baseline:z.number().positive().max(1000000),target:z.number().positive().max(1000000),baseline_on:date,
  horizon:z.enum(["season","annual","lifetime"]),deadline:date.nullable(),visibility:sharing,archived:z.boolean().default(false)
}).refine(item=>item.baseline!==item.target,{message:"Baseline and target must differ."});
export async function storeGoal(c:ClubContext,input:z.infer<typeof goalInput>) {
  return transaction(async(client)=>{
    const args=[c.id,c.athlete,input.title,input.metric,standards[input.metric].protocol,canonical(input.metric,input.baseline,input.units),
      canonical(input.metric,input.target,input.units),input.baseline_on,input.horizon,input.deadline,input.visibility,input.archived];
    const {rows:[row]}=input.id ? await client.query(`update goals set title=$3,metric=$4,protocol=$5,baseline=$6,target=$7,baseline_on=$8,horizon=$9,
      deadline=$10,visibility=$11,archived=$12,version=version+1 where id=$13 and version=$14 and club=$1 and athlete=$2 returning *`,[...args,input.id,input.version]) :
      await client.query(`insert into goals(club,athlete,title,metric,protocol,baseline,target,baseline_on,horizon,deadline,visibility,archived)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning *`,args);
    if(!row) throw new Problem(409,"The goal has changed or is not editable.");
    await client.query("insert into goal_versions(goal,version,snapshot) values($1,$2,$3)",[row.id,row.version,JSON.stringify(row)]);
    return row;
  });
}
export async function dashboard(c:ClubContext,start:string,end:string,session:string) {
  const week=weekBounds(now().toISOString(),c.timezone);
  const today=DateTime.fromJSDate(now(),{zone:c.timezone}).toISODate()!;
  const [members,occurrences,running,own,plans,templates,obs,records,goals,weekly,activity,invites,lastSets,meetups]=await Promise.all([
    db.query("select a.id,a.name,a.initials,m.role from memberships m join athletes a on a.id=m.athlete where m.club=$1 and m.status='active' order by a.name",[c.id]),
    db.query(`select o.id,o.athlete,o.due::text,o.original_due::text,o.status,o.version,
      case when o.athlete=$2 then o.title else 'Training' end title,
      case when o.athlete=$2 then o.prescription else null end prescription,
      case when o.athlete=$2 then (select w.id from workouts w where w.occurrence=o.id and w.status='completed') end completed,
      case when o.athlete=$2 then (select w.id from workouts w where w.occurrence=o.id and w.status='active' and w.started_at is not null) end started,
      (o.athlete=$2 and o.flexible) flexible,
      case when o.athlete=$2 then (select jsonb_build_object('id',g.id,'mine',g.host=$2,'host',a.name,
        'members',coalesce((select jsonb_agg(r.athlete order by r.athlete) from group_rsvps r
          join memberships m on (m.club,m.athlete)=(r.club,r.athlete) and m.status='active'
          where r.group_workout=g.id and r.attending and r.athlete<>g.host),'[]'))
        from group_workouts g join athletes a on a.id=g.host where g.id=o.group_workout and g.partner_session) end partners,
      (o.athlete=$2) mine from occurrences o join memberships m on m.club=o.club and m.athlete=o.athlete and m.status='active'
      where o.club=$1 and o.status<>'superseded' and ((o.due between $3 and $4) or (o.athlete=$2 and o.due<$3 and o.status='scheduled'
        and not exists(select 1 from workouts w where w.occurrence=o.id and w.status='completed')))
      and (o.group_workout is null or exists(select 1 from group_workouts g
        join memberships host on (host.club,host.athlete)=(g.club,g.host) and host.status='active' where g.id=o.group_workout)
        or exists(select 1 from workouts w where w.occurrence=o.id and w.status<>'discarded' and w.started_at is not null))
      order by o.due,o.id limit 300`,[c.id,c.athlete,start,end]),
    db.query("select id,title,local_date::text,started_at is not null started from workouts where club=$1 and athlete=$2 and status='active' order by (started_at is not null) desc,performed_at desc,id",[c.id,c.athlete]),
    workoutHistory(c,null),
    db.query(`select p.id plan,coalesce(v.session_title,p.title) title,p.author,v.id,v.version,v.starts_on::text,v.weeks,v.weekdays,v.lighter_weeks,v.exercises,v.input_units,
      (e.athlete is not null) joined,coalesce(e.load_overrides_g,'{}') load_overrides_g,
      (select count(*)::int from plan_votes pv join memberships pm on pm.club=pv.club and pm.athlete=pv.athlete and pm.status='active' where pv.plan_version=v.id and pv.support) votes_for,
      (select count(*)::int from plan_votes pv join memberships pm on pm.club=pv.club and pm.athlete=pv.athlete and pm.status='active' where pv.plan_version=v.id and not pv.support) votes_against,
      (select support from plan_votes pv where pv.plan_version=v.id and pv.athlete=$2) my_vote
      from plans p join memberships m on m.club=p.club and m.athlete=p.author and m.status='active'
      join plan_versions v on v.plan=p.id left join enrollments e on e.plan_version=v.id and e.athlete=$2
      where p.club=$1 order by v.created_at desc,v.version desc limit 50`,[c.id,c.athlete]),
    db.query(`select t.*, f.template is not null favorite from templates t left join memberships m on m.club=t.club and m.athlete=t.athlete and m.status='active'
      left join favorites f on f.template=t.id and f.athlete=$2
      where t.club=$1 and (t.library_key is not null or m.athlete is not null and (t.athlete=$2 or t.visibility='club'))
      order by favorite desc,t.name,t.id`,[c.id,c.athlete]),
    db.query(`select o.id,o.athlete,a.name,o.metric,o.protocol,o.value,o.visibility,o.performed_at,
      case when o.athlete=$2 then o.workout end workout ${visibleObs} order by o.performed_at desc limit 1200`,[c.id,c.athlete]),
    db.query(`select * from (select o.athlete,a.name,o.metric,o.protocol,o.value,o.performed_at,
      rank() over(partition by o.metric,o.protocol order by ${eligibleRank} desc) rank
      ${visibleObs} and o.visibility='club') ranked where rank=1 order by metric,protocol,performed_at desc,athlete limit 100`,[c.id,c.athlete]),
    db.query(`select g.id,g.athlete,g.title,g.metric,g.protocol,g.baseline,g.target,g.baseline_on::text,g.horizon,g.deadline::text,g.visibility,g.version,g.archived,
       (select o.value from observations o where o.club=g.club and o.athlete=g.athlete and o.metric=g.metric and o.protocol=g.protocol
       and o.performed_at>=g.baseline_on::timestamp at time zone $3 and (g.athlete=$2 or o.visibility='club')
       order by ${eligibleRank} desc limit 1) current
       from goals g join memberships m on m.club=g.club and m.athlete=g.athlete and m.status='active'
       where g.club=$1 and (g.athlete=$2 or (g.visibility='club' and not g.archived)) order by g.created_at desc limit 100`,[c.id,c.athlete,c.timezone]),
    db.query(`with shared_week as (
        select * from workouts where club=$1 and status='completed' and visibility='club' and performed_at >= $2 and performed_at < $3
      ), workload as (
        select w.athlete,count(*)::int workouts,sum(w.volume_g) volume,sum(coalesce(run.distance,0)) distance
        from shared_week w left join lateral (
          select sum(round((s->>'distance')::numeric * case w.draft->>'units' when 'metric' then 1000000 else 1609344 end)) distance
          from jsonb_array_elements(w.draft->'rows') s where s->>'kind'='cardio' and s->>'done'='true' and s->>'type'<>'warmup'
            and lower(s->>'exercise') ~ '(^|[^a-z])(run|running|jog|treadmill)([^a-z]|$)' and (s->>'seconds')::numeric>0
        ) run on true group by w.athlete
      ), commitments as (
        select o.athlete,count(*)::int planned,count(w.id)::int linked
        from occurrences o left join shared_week w on w.occurrence=o.id
        where o.club=$1 and o.status<>'superseded' and o.original_due between $4 and $5 group by o.athlete
      ), milestones as (
        select o.athlete,count(*)::int prs from observations o where o.club=$1 and o.visibility='club'
          and o.performed_at >= $2 and o.performed_at < $3 and ${personalRecord} group by o.athlete
      )
      select a.name,coalesce(w.workouts,0) workouts,coalesce(w.volume,0) volume,coalesce(w.distance,0) distance,
        coalesce(c.planned,0) planned,coalesce(c.linked,0) linked,coalesce(p.prs,0) prs
      from memberships m join athletes a on a.id=m.athlete left join workload w on w.athlete=a.id
        left join commitments c on c.athlete=a.id left join milestones p on p.athlete=a.id
      where m.club=$1 and m.status='active' order by a.name`,[c.id,week.start,week.end,week.date,today]),
    feed(c,null,session),
    c.role==="member"?Promise.resolve({rows:[]}):db.query("select id,recipient,expires_at,expires_at<=$2 expired,revoked_at,accepted_by from invites where club=$1 order by created_at desc limit 15",[c.id,now()]),
    db.query("select draft from workouts where club=$1 and athlete=$2 and status='completed' order by performed_at desc limit 20",[c.id,c.athlete]),
    db.query(`select g.id,g.title,g.due::text,a.name host,g.host=$2 mine,
      case when g.workout is not null then jsonb_build_object('kind',g.workout->>'kind','name',g.workout->>'name',
        'id',case when g.host=$2 then g.workout->>'id' end) end workout,
      (select count(*)::int from group_rsvps r join memberships rm on rm.club=r.club and rm.athlete=r.athlete and rm.status='active' where r.group_workout=g.id and r.attending) attending,
      (select attending from group_rsvps r where r.group_workout=g.id and r.athlete=$2) my_rsvp,
      (select coalesce(jsonb_agg(jsonb_build_object('id',aa.id,'name',aa.name,'attending',r.attending,
        'result',case when w.id is not null then jsonb_build_object('id',w.id,'volume_g',w.volume_g::text,'distance_mm',w.distance_mm::text,
          'visibility',w.visibility) || case when w.athlete=$2 then jsonb_build_object('units',w.draft->>'units','rows',(select coalesce(jsonb_agg(jsonb_build_object(
            'id',s->'id','exercise',s->'exercise','kind',s->'kind','load',s->'load','reps',s->'reps',
            'distance',s->'distance','seconds',s->'seconds') order by pos),'[]')
          from jsonb_array_elements(w.draft->'rows') with ordinality sets(s,pos) where s->'done'='true'::jsonb)) else '{}'::jsonb end end)
        order by aa.name,aa.id),'[]')
        from group_rsvps r join athletes aa on aa.id=r.athlete
        join memberships rm on (rm.club,rm.athlete)=(r.club,r.athlete) and rm.status='active'
        left join occurrences o on o.group_workout=g.id and o.athlete=r.athlete
        left join workouts w on w.occurrence=o.id and w.status='completed' and (w.visibility='club' or w.athlete=$2)
        where r.group_workout=g.id and (r.attending or w.id is not null)) attendees
      from group_workouts g join athletes a on a.id=g.host join memberships m on m.club=g.club and m.athlete=g.host and m.status='active'
      where g.club=$1 and not g.partner_session and g.due between $3 and $4 order by g.due,g.id limit 50`,[c.id,c.athlete,start,end])
  ]);
  const latest:Record<string,{load:number;reps:number;units:string}>={};
  for(const {draft} of lastSets.rows) for(const set of draft.rows) {
    if(set.done && set.kind==="strength" && set.type!=="warmup" && !latest[set.exercise]) latest[set.exercise]={load:set.load,reps:set.reps,units:draft.units};
  }
  return {members:members.rows,occurrences:occurrences.rows,running:running.rows[0]??null,unfinished:running.rows,history:own.items,historyNext:own.next,
    plans:plans.rows,templates:templates.rows,observations:obs.rows,records:records.rows.filter((item,index,rows)=>rows.findIndex(candidate=>candidate.athlete===item.athlete&&candidate.metric===item.metric&&candidate.protocol===item.protocol)===index),
    goals:goals.rows.map(g=>({...g,progress:g.current===null?0:goalProgress(Number(g.baseline),Number(g.current),Number(g.target))})),
    totals:weekly.rows.reduce((sum,row)=>({workouts:sum.workouts+row.workouts,volume:sum.volume+Number(row.volume),distance:sum.distance+Number(row.distance),
      planned:sum.planned+row.planned,linked:sum.linked+row.linked,prs:sum.prs+row.prs}),{workouts:0,volume:0,distance:0,planned:0,linked:0,prs:0}),
    weekly:weekly.rows,activity,invites:invites.rows,latest,meetups:meetups.rows};
}
export async function removeComment(c:ClubContext,id:string) {
  const {rowCount}=await db.query("delete from comments where club=$1 and id=$2 and (athlete=$3 or $4 <> 'member')",[c.id,id,c.athlete,c.role]);
  if(!rowCount) throw new Problem(404,"Comment not found or not editable.");
}

import { DateTime } from "luxon";
import { z } from "zod";
import { fromGrams,goalProgress,MM_PER_MILE } from "../domain";
import { best,improvement,ranked } from "../competition";
import { date,metrics,standards,uuid } from "../training";
import { digest } from "./auth";
import { db,now,Problem } from "./db";
import { bulletinHeadlines,bulletinStyle } from "./coaching-provider";
import type { ClubContext } from "./membership";

const tones=z.enum(["straight","sportswriter","friendly roast"]);
export const coachingPrefs=z.object({tone:tones,optOut:z.boolean(),external:z.boolean()});
export const coachingFeedback=z.object({week:date,helpful:z.boolean()});
export const askInput=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("bench"),from:date,to:date}),
  z.object({kind:z.literal("friday"),from:date,to:date}),
  z.object({kind:z.literal("blocks"),from:date,to:date,metric:metrics}),
  z.object({kind:z.literal("hypothetical"),from:date,to:date,metric:metrics}),
]);
type Preferences=z.infer<typeof coachingPrefs>;
const defaults:Preferences={tone:"straight",optOut:false,external:false};
type Workout={id:string;athlete:string;name:string;title:string;at:Date;occurrence:string|null;miles:number;volume:number;external:boolean};
type Fact={id:string;athlete:string;name:string;workout:string|null;metric:keyof typeof standards;protocol:string;value:number;at:string;visibility:string;planVersion?:string|null};
type Attendance={id:string;occurred:string|null;due:string};
type Club={id:string;timezone:string};
const local=(c:Club)=>DateTime.fromJSDate(now(),{zone:c.timezone});
const bounds=(c:Club,week?:string)=>{
  const current=local(c).startOf("week");
  const start=week?DateTime.fromISO(week,{zone:c.timezone}):current.minus({weeks:1});
  const end=start.plus({weeks:1});
  if(start.weekday!==1||end>local(c))throw new Problem(400,"Choose a completed week beginning on Monday.");
  return {start,end,week:start.toISODate()!};
};
const interval=(c:Club,from:string,to:string)=>{
  const start=DateTime.fromISO(from,{zone:c.timezone}),end=DateTime.fromISO(to,{zone:c.timezone}).plus({days:1});
  if(end<=start||end.diff(start,"days").days>366||to>local(c).toISODate()!)throw new Problem(400,"Choose a completed date range of up to one year.");
  return {start,end};
};
const selected=(c:Club,viewer:string|null,from:DateTime,to:DateTime)=>[c.id,viewer,from.toJSDate(),to.toJSDate()];
async function workouts(c:Club,viewer:string|null,from:DateTime,to:DateTime){
  const {rows}=await db.query<Workout>(`select w.id,w.athlete,a.name,w.title,w.performed_at at,w.occurrence,
    w.distance_mm::float8/$5 miles,w.volume_g::float8 volume,coalesce(p.external,false) external
    from workouts w join athletes a on a.id=w.athlete join memberships m on (m.club,m.athlete)=(w.club,w.athlete) and m.status='active'
    left join coaching_preferences p on (p.club,p.athlete)=(w.club,w.athlete)
    where w.club=$1 and w.status='completed' and w.performed_at >= $3 and w.performed_at < $4
    and (($2::uuid is not null and w.athlete=$2) or ($2::uuid is null and w.visibility='club' and not coalesce(p.opt_out,false)))
    order by w.performed_at,w.id`,[...selected(c,viewer,from,to),MM_PER_MILE]);
  return rows;
}
async function observations(c:Club,viewer:string|null,from:DateTime,to:DateTime,metric:keyof typeof standards,withPlan=false){
  const {rows}=await db.query<Omit<Fact,"at">&{at:Date}>(`select o.id,o.athlete,a.name,o.workout,o.metric,o.protocol,o.visibility,o.value::float8,o.performed_at at
    ${withPlan?', s.plan_version "planVersion"':""}
    from observations o join athletes a on a.id=o.athlete join memberships m on (m.club,m.athlete)=(o.club,o.athlete) and m.status='active'
    left join workouts w on w.id=o.workout left join coaching_preferences p on (p.club,p.athlete)=(o.club,o.athlete)
    ${withPlan?"left join occurrences s on s.id=w.occurrence":""}
    where o.club=$1 and o.performed_at >= $3 and o.performed_at < $4 and o.metric=$5 and o.protocol=$6
    and (($2::uuid is not null and o.athlete=$2) or ($2::uuid is null and o.visibility='club' and not coalesce(p.opt_out,false)
      and (o.workout is null or (w.visibility='club' and w.status='completed'))))
    order by o.performed_at,o.id`,[...selected(c,viewer,from,to),metric,standards[metric].protocol]);
  return rows.map(o=>({...o,at:o.at.toISOString()}));
}
const bestFact=(rows:Fact[],metric:Fact["metric"])=>{
  const result=best(rows,metric,standards[metric].protocol);
  return rows.find(r=>r.id===result?.id)??null;
};
async function attendance(c:ClubContext,start:DateTime,end:DateTime){
  const {rows}=await db.query<Attendance>(`select o.id,o.due::text,w.id occurred from occurrences o left join workouts w
    on w.occurrence=o.id and w.status='completed' and w.performed_at < $4::date::timestamp at time zone $5
    where o.club=$1 and o.athlete=$2 and o.status<>'superseded' and o.due >= $3 and o.due < $4
    order by o.due,o.id`,[c.id,c.athlete,start.toISODate(),end.toISODate(),c.timezone]);
  return rows;
}
async function prefs(c:ClubContext){
  const {rows:[row]}=await db.query<Preferences>(`select tone,opt_out "optOut",external from coaching_preferences where club=$1 and athlete=$2`,[c.id,c.athlete]);
  return row??defaults;
}
export async function setCoachingPrefs(c:ClubContext,input:Preferences){
  await db.query(`insert into coaching_preferences values($1,$2,$3,$4,$5) on conflict(club,athlete)
    do update set tone=excluded.tone,opt_out=excluded.opt_out,external=excluded.external`,[c.id,c.athlete,input.tone,input.optOut,input.external&&!input.optOut]);
  return {saved:true};
}
function totals(rows:Workout[]){
  const sum=new Map<string,{id:string;name:string;count:number}>();
  for(const w of rows){const person=sum.get(w.athlete)??{id:w.athlete,name:w.name,count:0};person.count++;sum.set(w.athlete,person);}
  return [...sum.values()].sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
}
async function facts(c:Club,start:DateTime,end:DateTime){
  const [week,prior,next]=await Promise.all([workouts(c,null,start,end),workouts(c,null,start.minus({weeks:1}),start),
    db.query<{name:string;date:string}>(`select name,starts::text date from club_events where club=$1 and ends >= $2
      order by starts,id limit 1`,[c.id,local(c).toISODate()])]);
  const previous=new Map(ranked(totals(prior),p=>p.count).map(p=>[p.id,p]));
  const board=ranked(totals(week),p=>p.count).map(p=>({...p,prior:previous.get(p.id)?.count??0,priorRank:previous.get(p.id)?.rank??null}));
  const spotlight=week.reduce<Workout|null>((top,w)=>!top||w.miles>top.miles?w:top,null);
  const rival=board.length>1?board.slice(1).reduce((top,p)=>Math.abs(p.count-board[0].count)<Math.abs(top.count-board[0].count)?p:top):null;
  const upcoming=next.rows[0]??null;
  const sources=[...week,...prior].map(w=>w.id);
  return {week,prior,board,spotlight,rival,upcoming,sources,fingerprint:digest(JSON.stringify([week,prior,upcoming]))};
}
export async function publishDigest(c:Club,week?:string){
  const b=bounds(c,week),f=await facts(c,b.start,b.end);
  const {rows:[inserted]}=await db.query(`insert into coaching_reports(club,week,fingerprint,sources,delivered_at) values($1,$2,$3,$4,$5)
    on conflict do nothing returning week`,[c.id,b.week,f.fingerprint,f.sources,now()]);
  if(!inserted)return {week:b.week,delivered:false};
  const consenting=f.week.filter(w=>w.external);
  const members=new Set(consenting.map(w=>w.athlete)).size;
  if(members>=2){
    const style=await bulletinStyle({workouts:consenting.length,members,priorWorkouts:f.prior.filter(w=>w.external).length});
    if(style)await db.query("update coaching_reports set style=$3 where club=$1 and week=$2 and fingerprint=$4",[c.id,b.week,style,f.fingerprint]);
  }
  return {week:b.week,delivered:true};
}
export async function runDigestJobs(){
  const {rows}=await db.query<Club>("select id,timezone from clubs order by id");
  let delivered=0;
  for(const c of rows){
    const closed=bounds(c).week;
    const {rows}=await db.query<{week:string}>(`select w.week::date::text week
      from generate_series(coalesce((select min(week) from coaching_reports where club=$1),$2::date)::timestamp,
        $2::date::timestamp,interval '1 week') w(week)
      where not exists(select 1 from coaching_reports r where r.club=$1 and r.week=w.week::date)
      order by w.week`,[c.id,closed]);
    for(const {week} of rows)if((await publishDigest(c,week)).delivered)delivered++;
  }
  return {delivered};
}

export async function coaching(c:ClubContext,week?:string){
  const b=bounds(c,week);
  const [settings,weekRows,priorRows,sessions,cardio,report,goals]=await Promise.all([
    prefs(c),workouts(c,c.athlete,b.start,b.end),workouts(c,c.athlete,b.start.minus({weeks:1}),b.start),
    attendance(c,b.start,b.end),observations(c,c.athlete,b.start.minus({weeks:1}),b.end,"mile"),
    db.query<{fingerprint:string;style:string|null;delivered_at:Date;helpful:boolean|null}>(`select r.fingerprint,r.style,r.delivered_at,f.helpful
      from coaching_reports r left join coaching_feedback f on (f.club,f.week)=(r.club,r.week) and f.athlete=$3 where r.club=$1 and r.week=$2`,[c.id,b.week,c.athlete]),
    db.query<{id:string;title:string;deadline:string|null;baseline:number;target:number;current:number|null;baseline_on:string}>(`select g.id,g.title,
      g.deadline::text,g.baseline_on::text,g.baseline::float8,g.target::float8,
      (select o.value::float8 from observations o where (o.club,o.athlete,o.metric,o.protocol)=(g.club,g.athlete,g.metric,g.protocol)
      and o.performed_at >= g.baseline_on::timestamp at time zone $3 and o.performed_at < $4
      order by o.value*sign(g.target-g.baseline) desc,o.performed_at desc limit 1) current
      from goals g where g.club=$1 and g.athlete=$2 and not g.archived and g.baseline_on < $5
      order by g.deadline nulls last,g.id limit 4`,[c.id,c.athlete,c.timezone,b.end.toJSDate(),b.end.toISODate()]),
  ]);
  const previous=bestFact(cardio.filter(row=>+new Date(row.at)<+b.start),"mile");
  const current=bestFact(cardio.filter(row=>+new Date(row.at)>=+b.start),"mile");
  const completed=sessions.filter(s=>s.occurred).length;
  const priority=completed<sessions.length?"Choose one manageable planned session and protect time for it.":"Keep the next week consistent before adding load or volume.";
  const delivered=report.rows[0];
  const f=delivered?await facts(c,b.start,b.end):null;
  const stale=!!delivered&&!!f&&delivered.fingerprint!==f.fingerprint;
  if(stale&&f)await db.query("update coaching_reports set fingerprint=$3,sources=$4,style=null where club=$1 and week=$2 and fingerprint=$5",
    [c.id,b.week,f.fingerprint,f.sources,delivered.fingerprint]);
  const title=settings.tone==="sportswriter"?"The clubhouse training desk":settings.tone==="friendly roast"?"The calendar won’t train itself":bulletinHeadlines[0];
  return {week:b.week,end:b.end.minus({days:1}).toISODate()!,settings,
    analyst:{workouts:weekRows.length,previous:priorRows.length,miles:weekRows.reduce((sum,w)=>sum+w.miles,0),planned:sessions.length,completed,
      priority,evidence:weekRows.map(({id,title,at})=>({id,title,at})),cardio:{previous,current},
      goals:goals.rows.map(g=>{
        const start=DateTime.fromISO(g.baseline_on,{zone:c.timezone}),deadline=g.deadline?DateTime.fromISO(g.deadline,{zone:c.timezone}):null;
        const expected=deadline&&deadline>start?Math.min(1,Math.max(0,b.end.diff(start,"days").days/deadline.diff(start,"days").days)):null;
        return {id:g.id,title:g.title,progress:goalProgress(g.baseline,g.current,g.target),expected};
      })},
    bulletin:f&&delivered?{title:!stale&&settings.tone==="straight"&&delivered.style?delivered.style:title,
      mode:!stale&&settings.tone==="straight"&&delivered.style?"provider":"template",deliveredAt:delivered.delivered_at,helpful:delivered.helpful,workouts:f.week.length,
      prior:f.prior.length,board:f.board,upcoming:f.upcoming,rival:f.rival,spotlight:f.spotlight?.id??null,
      evidence:f.week.map(({id,athlete,name,title,at})=>({id,athlete,name,title,at}))}:null};
}
export async function rateDigest(c:ClubContext,input:z.infer<typeof coachingFeedback>){
  const result=await db.query(`insert into coaching_feedback(club,week,athlete,helpful)
    select club,week,$3,$4 from coaching_reports where club=$1 and week=$2
    on conflict(club,week,athlete) do update set helpful=excluded.helpful`,[c.id,input.week,c.athlete,input.helpful]);
  if(!result.rowCount)throw new Problem(404,"Weekly bulletin not found.");
  return {saved:true};
}
type AskRow={id:string;name:string;value:number;workout:string|null;athlete:string;at?:string;baseline?:{id:string;at:string;workout:string|null}};
export type AskView={from:string;to:string;kind:z.infer<typeof askInput>["kind"];caveat:string;scope:string;unit:string;rows:AskRow[];summary:string};
export async function askCoaching(c:ClubContext,input:z.infer<typeof askInput>):Promise<AskView>{
  const {start,end}=interval(c,input.from,input.to);
  const caveat="Results describe logged activity, not cause and effect. Missing or non-comparable results are not estimated.";
  const base={from:input.from,to:input.to,kind:input.kind,caveat};
  if(input.kind==="friday"){
    const rows=(await attendance(c,start,end)).filter(s=>DateTime.fromISO(s.due).weekday===5);
    return {...base,scope:"Your Friday schedule",unit:"sessions",rows:rows.map(s=>({id:s.id,name:s.due,value:s.occurred?1:0,workout:s.occurred,athlete:c.athlete})),
      summary:`${rows.filter(s=>s.occurred).length} of ${rows.length} planned Friday workouts completed.`};
  }
  const metric=input.kind==="bench"?"bench-press":input.metric,standard=standards[metric];
  const own=input.kind==="blocks";
  const rows=await observations(c,own?c.athlete:null,start,end,metric,own);
  const standardLabel=`${standard.name} · ${standard.protocol}`;
  if(input.kind==="hypothetical"){
    const values=[...new Set(rows.map(r=>r.athlete))].flatMap(id=>{
      const fact=bestFact(rows.filter(r=>r.athlete===id),metric);
      return fact?[{...fact,value:standard.type==="load"?fromGrams(fact.value,"imperial"):fact.value}]:[];
    });
    return {...base,scope:`Club-shared ${standardLabel}`,unit:standard.type==="load"?"lb":standard.type,
      rows:values.sort((a,b)=>standard.direction*(b.value-a.value)),summary:"Hypothetical ordering by best comparable attempt; this does not change a real event."};
  }
  const groups=own?(await db.query<{id:string;name:string;start:string;end:string}>(`with enrolled as (
    select v.id,v.plan,v.version,coalesce(v.session_title,p.title) name,v.starts_on,v.starts_on+v.weeks*7 ends_on,
      (e.created_at at time zone $3)::date joined_on
    from enrollments e join plan_versions v on v.id=e.plan_version join plans p on p.id=v.plan
    where e.club=$1 and e.athlete=$2
  ), windows as (
    select name,greatest(starts_on,joined_on) starts_on,
      least(ends_on,lead(joined_on) over(partition by plan order by version)) ends_on,id
    from enrolled
  )
  select id,name,starts_on::text start,ends_on::text end from windows
  where id=any($6::uuid[]) or (starts_on < ends_on and starts_on < $5 and ends_on > $4) order by starts_on,id`,
    [c.id,c.athlete,c.timezone,input.from,end.toISODate(),[...new Set(rows.flatMap(r=>r.planVersion?[r.planVersion]:[]))]])).rows.map(p=>({name:p.name,rows:rows.filter(r=>{
      if(r.planVersion)return r.planVersion===p.id;
      const localDate=DateTime.fromISO(r.at,{zone:c.timezone}).toISODate()!;return localDate>=p.start&&localDate<p.end;
    })})):[...new Set(rows.map(r=>r.athlete))].map(id=>({name:rows.find(r=>r.athlete===id)!.name,rows:rows.filter(r=>r.athlete===id)}));
  const gains=groups.flatMap(g=>{
    const first=g.rows[0],last=g.rows.at(-1);
    if(!first||!last||first.at===last.at)return [];
    const change=improvement(first.value,last.value,standard.direction);
    return change===null?[]:[{id:last.id,name:g.name,value:change,workout:last.workout,athlete:last.athlete,at:last.at,
      baseline:{id:first.id,at:first.at,workout:first.workout}}];
  }).sort((a,b)=>b.value-a.value);
  return {...base,scope:`${own?"Your enrolled blocks":"Club-shared"} · ${standardLabel}`,unit:"%",rows:gains,
    summary:gains.length?"Ordered by direction-adjusted change from first to last comparable result.":"Not enough comparable results."};
}
export const reportWeek=z.object({week:date.optional()});
export const evidenceInput=z.object({id:uuid,kind:z.enum(["workout","observation"])});
export async function coachingEvidence(c:ClubContext,input:z.infer<typeof evidenceInput>){
  const shared="(w.athlete=$2 or (w.visibility='club' and not coalesce(p.opt_out,false)))";
  const {rows:[row]}=await (input.kind==="workout"?db.query(`select w.id,w.title,w.performed_at,m.athlete=$2 mine,a.name
    from workouts w join memberships m on (m.club,m.athlete)=(w.club,w.athlete) and m.status='active'
    join athletes a on a.id=w.athlete left join coaching_preferences p on (p.club,p.athlete)=(w.club,w.athlete)
    where w.club=$1 and w.id=$3 and w.status='completed' and ${shared}`,[c.id,c.athlete,input.id]):
    db.query(`select o.id,o.metric,o.protocol,o.value::float8,o.performed_at,a.name,o.athlete=$2 mine,o.workout
    from observations o join memberships m on (m.club,m.athlete)=(o.club,o.athlete) and m.status='active' join athletes a on a.id=o.athlete
    left join coaching_preferences p on (p.club,p.athlete)=(o.club,o.athlete) left join workouts w on w.id=o.workout
    where o.club=$1 and o.id=$3 and (o.athlete=$2 or (o.visibility='club' and not coalesce(p.opt_out,false)
      and (w.id is null or (w.status='completed' and w.visibility='club'))))`,[c.id,c.athlete,input.id]));
  if(!row)throw new Problem(404,"Evidence is no longer available.");
  return row;
}
export type CoachingView=Awaited<ReturnType<typeof coaching>>;

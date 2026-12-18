import { DateTime } from "luxon";
import type { PoolClient } from "pg";
import { z } from "zod";
import { adherence, attribute, best, clamp, COMPETITION_VERSION, defaultAnchors, displayResult, goalScore, improvement, mean, playerCard, ranked, seasonScore, type Anchor, type Result, type Scores } from "../competition";
import { date, metrics, standards, uuid, type Metric } from "../training";
import { db, now, Problem, transaction } from "./db";
import type { ClubContext } from "./membership";

const anchorInput=z.object({metric:metrics,protocol:z.string().min(1).max(80),zero:z.number(),hundred:z.number()}).refine(a=>
  Math.sign(a.hundred-a.zero)===standards[a.metric].direction&&[standards[a.metric].protocol,
    ...(standards[a.metric].type==="load"?["tested-v1"]:standards[a.metric].protocol==="measured-outdoor-v1"?["measured-indoor-v1"]:[])].includes(a.protocol),
  {message:"Choose a supported protocol and anchors in the benchmark's scoring direction."});
export const rulesInput=z.object({
  anchors:z.array(anchorInput).length(7).refine(rows=>defaultAnchors.every(a=>rows.filter(r=>r.metric===a.metric).length===1),{message:"Provide one anchor for each card attribute."}),
  tests:z.array(metrics).min(1).max(7).refine(rows=>new Set(rows).size===rows.length&&rows.every(m=>defaultAnchors.some(a=>a.metric===m))),
  events:z.array(z.object({name:z.string().trim().min(1).max(80),due:date})).min(1).max(24).refine(rows=>new Set(rows.map(r=>r.name)).size===rows.length),
  target:z.number().positive().max(100),
});
type Rules=z.infer<typeof rulesInput>&{version:string};
type Season={id:string;name:string;starts:string;ends:string;state:"draft"|"open"|"locked"|"review"|"final";rules:Rules;review_at:Date|null;revision:number};
type Goal={id:string;metric:Metric;protocol:string;baseline:number;target:number};
type Entry={athlete:string;name:string;initials:string;weeks:string[];goals:Goal[];baselines:Partial<Record<Metric,{id:string;value:number}>>;exhibition:boolean;withdrawn:boolean};
type Observation=Result&{athlete:string;source:string;workout:string|null};
type Commitment={id:string;athlete:string;due:string;week:string;completed:boolean;workout:string|null;exempt:boolean};
type Evidence={observations:string[];goals:string[];workouts:string[]};
type Reader=Pick<PoolClient,"query">;
const seasonFields="id,name,starts_on::text starts,ends_on::text ends,state,rules,review_at,revision";
const day=(value:string,zone:string)=>DateTime.fromISO(value,{zone}).startOf("day");
const localNow=(c:ClubContext)=>DateTime.fromJSDate(now(),{zone:c.timezone});
const dateOf=(d:DateTime)=>d.toISODate()!;
const staff=(c:ClubContext)=>{if(c.role==="member")throw new Problem(403,"Only an owner or commissioner can manage seasons.");};
const conflict=(message:string):never=>{throw new Problem(409,message);};
const range=(s:Season,zone:string)=>({start:day(s.starts,zone),end:day(s.ends,zone)});
const rulesFor=(rules:Rules,metric:Metric)=>rules.anchors.find(a=>a.metric===metric)!;

async function observations(reader:Reader,c:ClubContext,from:DateTime,to:DateTime,personal=false){
  const {rows}=await reader.query<Observation>(`select o.id,o.athlete,o.metric,o.protocol,o.value::float8 value,o.visibility,
    o.source,o.workout,o.performed_at at from observations o join memberships m on m.club=o.club and m.athlete=o.athlete and m.status='active'
    where o.club=$1 and (o.visibility='club' or ($4::uuid is not null and o.athlete=$4)) and o.performed_at >= $2 and o.performed_at < $3
    order by o.performed_at,o.id`,[c.id,from.toJSDate(),to.toJSDate(),personal?c.athlete:null]);
  return rows.map(row=>({...row,at:new Date(row.at).toISOString()}));
}
async function commitments(reader:Reader,c:ClubContext,start:string,end:string,through:DateTime,season?:string){
  return (await reader.query<Commitment>(`select o.id,o.athlete,o.original_due::text due,date_trunc('week',o.original_due)::date::text week,
    w.id is not null completed,w.id workout,e.occurrence is not null exempt
    from occurrences o
    left join season_exemptions e on e.club=o.club and e.occurrence=o.id and e.season=$6
    left join workouts w on w.occurrence=o.id and w.status='completed' and (w.visibility='club' or ($6::uuid is null and w.athlete=$7))
      and w.performed_at <= $5 and w.performed_at >= (date_trunc('week',o.original_due)::timestamp at time zone $4)
      and w.performed_at < ((date_trunc('week',o.original_due)+interval '7 days')::timestamp at time zone $4)
    where o.club=$1 and o.original_due >= $2 and o.original_due < $3
      and o.committed_at <= (date_trunc('week',o.original_due)::timestamp at time zone $4)
      and (o.superseded_at is null or o.superseded_at > (date_trunc('week',o.original_due)::timestamp at time zone $4))
    order by o.original_due,o.id`,[c.id,start,end,c.timezone,through.toJSDate(),season??null,c.athlete])).rows;
}
async function entries(reader:Reader,c:ClubContext,season:string){
  return (await reader.query<Entry>(`select e.athlete,a.name,a.initials,to_json(e.weeks) weeks,e.goals,e.baselines,e.exhibition,e.withdrawn
    from season_entries e join memberships m on m.club=e.club and m.athlete=e.athlete and m.status='active'
    join athletes a on a.id=e.athlete where e.club=$1 and e.season=$2 order by a.name,a.id`,[c.id,season])).rows;
}
async function standings(reader:Reader,c:ClubContext,s:Season,asOf:DateTime,final=false){
  const {start,end}=range(s,c.timezone);
  const through=asOf<end?asOf:end.minus({milliseconds:1});
  const people=await entries(reader,c,s.id);
  const results=await observations(reader,c,start.minus({days:28}),through.plus({milliseconds:1}));
  const planned=await commitments(reader,c,s.starts,s.ends,through,s.id);
  const goalRows=await reader.query<{id:string}>("select id from goals where club=$1 and visibility='club'",[c.id]);
  const eventRows=await reader.query<{athlete:string;event:string;score:number}>("select athlete,event,score::float8 from season_events where club=$1 and season=$2",[c.id,s.id]);
  const allowedGoals=new Set(goalRows.rows.map(g=>g.id));
  const dueEvents=s.rules.events.filter(event=>event.due<=dateOf(through));
  return ranked(people.filter(p=>!p.withdrawn).map(p=>{
    const evidence:Evidence={observations:[],goals:[],workouts:[]};
    const own=results.filter(r=>r.athlete===p.athlete);
    const current=own.filter(r=>Date.parse(r.at)>=+start);
    const dueTests=through>=start?s.rules.tests:[];
    const tests=dueTests.map(metric=>{
      const rule=rulesFor(s.rules,metric);
      const result=best(current,metric,rule.protocol);
      const locked=p.baselines[metric];
      const historical=locked&&own.some(r=>r.id===locked.id)?locked:null;
      const baselineEnd=start.plus({weeks:1});
      const baseline=historical??best(current.filter(r=>Date.parse(r.at)<+baselineEnd),metric,rule.protocol);
      const scored=historical?result:best(current.filter(r=>Date.parse(r.at)>=+baselineEnd),metric,rule.protocol);
      if(result)evidence.observations.push(result.id);
      if(baseline)evidence.observations.push(baseline.id);
      if(scored&&scored.id!==result?.id)evidence.observations.push(scored.id);
      const gain=scored&&baseline?improvement(baseline.value,scored.value,standards[metric].direction):null;
      return {improvement:!historical&&through<baselineEnd?null:gain===null?0:clamp(100*gain/s.rules.target),absolute:result?attribute(displayResult(metric,result.value),rule.zero,rule.hundred):0};
    });
    const obligations=planned.filter(row=>row.athlete===p.athlete&&p.weeks.includes(row.week));
    const attendance=adherence(obligations,dateOf(through));
    for(const row of obligations)if(row.workout&&!row.exempt&&row.due<=dateOf(through))evidence.workouts.push(row.workout);
    const goals=through>=start?p.goals.filter(g=>allowedGoals.has(g.id)):[];
    const scores:Scores={improvement:mean(tests.flatMap(t=>t.improvement===null?[]:[t.improvement])),absolute:mean(tests.map(t=>t.absolute)),adherence:attendance.percent,
      goals:mean(goals.map(g=>{
        evidence.goals.push(g.id);
        const result=best(current,g.metric,g.protocol,Math.sign(g.target-g.baseline));
        if(result)evidence.observations.push(result.id);
        return goalScore(g.baseline,result?.value??null,g.target);
      })),
      challenges:mean(dueEvents.map(event=>eventRows.rows.find(r=>r.athlete===p.athlete&&r.event===event.name)?.score??0)),
    };
    return {athlete:p.athlete,name:p.name,initials:p.initials,exhibition:p.exhibition,attendance,scores,...seasonScore(scores,final),evidence};
  }),row=>row.exhibition?null:row.score);
}
type Standing=Awaited<ReturnType<typeof standings>>[number];
const exposed=({evidence:_,...row}:Standing)=>{void _;return row;};

export const seasonInput=z.object({id:uuid.optional(),name:z.string().trim().min(1).max(100),starts:date,rules:rulesInput});
export async function saveSeason(c:ClubContext,input:z.infer<typeof seasonInput>){
  staff(c);
  const start=day(input.starts,c.timezone);
  const end=start.plus({weeks:12});
  if(start.weekday!==1||input.rules.events.some(event=>event.due<input.starts||event.due>=dateOf(end)))
    throw new Problem(400,"A season starts Monday and all challenges must fall inside its twelve weeks.");
  const rules=JSON.stringify({...input.rules,version:COMPETITION_VERSION});
  const {rows:[saved]}=input.id?await db.query(
    "update seasons set name=$3,starts_on=$4,ends_on=$5,rules=$6 where club=$1 and id=$2 and state='draft' returning id",
    [c.id,input.id,input.name,input.starts,dateOf(end),rules]):await db.query(
    "insert into seasons(club,name,starts_on,ends_on,rules) values($1,$2,$3,$4,$5) returning id",[c.id,input.name,input.starts,dateOf(end),rules]);
  return saved??conflict("Rules cannot change after enrollment opens.");
}
export const seasonActionInput=z.discriminatedUnion("operation",[
  z.object({id:uuid,operation:z.enum(["open","lock","review","finalize","withdraw"])}),
  z.object({id:uuid,operation:z.literal("revise"),reason:z.string().trim().min(1).max(200)}),
  z.object({id:uuid,operation:z.literal("enroll"),goals:z.array(uuid).min(1).max(12),weeks:z.array(date).min(1).max(12)}),
  z.object({id:uuid,operation:z.literal("exempt"),occurrence:uuid,on:z.boolean()}),
  z.object({id:uuid,operation:z.literal("event"),athlete:uuid,event:z.string(),score:z.number().min(0).max(100),reason:z.string().trim().min(1).max(200).optional()}),
]);
async function baselines(reader:Reader,c:ClubContext,s:Season,athlete:string){
  const start=range(s,c.timezone).start;
  const results=await observations(reader,c,start.minus({days:28}),start);
  const own=results.filter(r=>r.athlete===athlete);
  return Object.fromEntries(s.rules.tests.flatMap(metric=>{
    const result=best(own,metric,rulesFor(s.rules,metric).protocol);
    return result?[[metric,{id:result.id,value:result.value}]]:[];
  }));
}
async function snapshot(client:PoolClient,c:ClubContext,s:Season,reason:string){
  const rows=await standings(client,c,s,localNow(c),true);
  const revision=s.revision+1;
  await client.query("insert into season_snapshots(club,season,revision,created_at,author,reason,standings) values($1,$2,$3,$4,$5,$6,$7)",
    [c.id,s.id,revision,now(),c.athlete,reason,JSON.stringify(rows)]);
  await client.query("update seasons set state='final',revision=$2 where id=$1",[s.id,revision]);
}
export async function changeSeason(c:ClubContext,input:z.infer<typeof seasonActionInput>){
  return transaction(async client=>{
    const {rows:[s]}=await client.query<Season>(`select ${seasonFields} from seasons where club=$1 and id=$2 for update`,[c.id,input.id]);
    if(!s||(s.state==="draft"&&c.role==="member"))throw new Problem(404,"Season not found.");
    const today=localNow(c);
    const op=input.operation;
    if(op==="enroll"){
      if(!["open","locked"].includes(s.state)||dateOf(today)>=s.ends)return conflict("Enrollment is closed.");
      const weeks=[...new Set(input.weeks)];
      if(weeks.some(week=>week<s.starts||week>=s.ends||day(week,c.timezone).weekday!==1))throw new Problem(400,"Select season weeks starting on Monday.");
      const {rows:goals}=await client.query<Goal>(`select id,metric,protocol,baseline::float8,target::float8 from goals where club=$1
        and athlete=$2 and id=any($3::uuid[]) and visibility='club' and not archived order by id`,[c.id,c.athlete,input.goals]);
      if(goals.length!==new Set(input.goals).size)throw new Problem(400,"Select your own active club-visible goals.");
      const exhibition=s.state==="locked"||dateOf(today)>=s.starts;
      const saved=await client.query(`insert into season_entries(club,season,athlete,exhibition,weeks,goals,baselines)
        values($1,$2,$3,$4,$5,$6,$7) on conflict(season,athlete) do update set weeks=excluded.weeks,goals=excluded.goals
        where not $4 and not season_entries.withdrawn`,[c.id,s.id,c.athlete,exhibition,weeks,JSON.stringify(goals),
        JSON.stringify(exhibition?await baselines(client,c,s,c.athlete):{})]);
      if(!saved.rowCount)return conflict("Your commitments are locked or you have withdrawn.");
      return {saved:true};
    }
    if(op==="withdraw"){
      const result=await client.query("update season_entries set withdrawn=true where club=$1 and season=$2 and athlete=$3",[c.id,s.id,c.athlete]);
      if(!result.rowCount)throw new Problem(404,"Enrollment not found.");
      return {saved:true};
    }
    staff(c);
    if(op==="open"&&s.state==="draft"){
      if(dateOf(today)>=s.ends)return conflict("The season has already ended.");
      await client.query("update seasons set state='open' where id=$1",[s.id]);
    }else if(op==="lock"&&s.state==="open"){
      const participants=await entries(client,c,s.id);
      if(!participants.some(p=>!p.withdrawn&&!p.exhibition))return conflict("At least one ranked athlete must enroll before locking.");
      for(const p of participants.filter(p=>!p.withdrawn))await client.query("update season_entries set baselines=$3 where season=$1 and athlete=$2",
        [s.id,p.athlete,JSON.stringify(await baselines(client,c,s,p.athlete))]);
      await client.query("update seasons set state='locked' where id=$1",[s.id]);
    }else if(op==="exempt"&&["locked","review"].includes(s.state)){
      if(!input.on)await client.query("delete from season_exemptions where club=$1 and season=$2 and occurrence=$3",[c.id,s.id,input.occurrence]);
      else {
        const result=await client.query(`insert into season_exemptions(club,season,athlete,occurrence)
          select o.club,e.season,o.athlete,o.id from occurrences o join season_entries e on e.club=o.club and e.athlete=o.athlete and e.season=$2
          where o.club=$1 and o.id=$3 and date_trunc('week',o.original_due)::date=any(e.weeks) and not e.withdrawn
          on conflict(season,occurrence) do update set occurrence=excluded.occurrence`,[c.id,s.id,input.occurrence]);
        if(!result.rowCount)throw new Problem(404,"Committed occurrence not found in this season.");
      }
    }else if(op==="event"&&["locked","review","final"].includes(s.state)){
      if(s.state==="final"&&!input.reason)return conflict("A correction reason is required for a new revision.");
      if(!s.rules.events.some(e=>e.name===input.event&&e.due<=dateOf(today)))return conflict("Select a challenge that is due.");
      const result=await client.query(`insert into season_events(club,season,athlete,event,score)
        select club,season,athlete,$4,$5 from season_entries where club=$1 and season=$2 and athlete=$3 and not withdrawn
        on conflict(season,athlete,event) do update set score=excluded.score`,[c.id,s.id,input.athlete,input.event,input.score]);
      if(!result.rowCount)throw new Problem(404,"Enrolled athlete not found.");
      if(s.state==="final")await snapshot(client,c,s,input.reason!);
    }else if(op==="review"&&s.state==="locked"&&dateOf(today)>=s.ends){
      await client.query("update seasons set state='review',review_at=$2 where id=$1",[s.id,now()]);
    }else if(op==="finalize"&&s.state==="review"&&s.review_at&&+now()-+s.review_at>=72*3600000){
      await snapshot(client,c,s,"End of review");
    }else if(op==="revise"&&s.state==="final"){
      await snapshot(client,c,s,input.reason);
    }else return conflict("That action is not available in the current season stage. Finalization requires 72 hours of review.");
    return {saved:true};
  });
}

function rolling(rows:Result[],at:DateTime,anchors:Anchor[]){
  return playerCard(rows.filter(r=>Date.parse(r.at)>+at.minus({days:90})&&Date.parse(r.at)<=+at),anchors);
}
export async function competition(c:ClubContext,selected?:string){
  const today=localNow(c),lastWeek=today.startOf("week");
  const {rows:seasons}=await db.query<Season>(`select ${seasonFields} from seasons where club=$1 and (state<>'draft' or $2<>'member')
    order by case state when 'locked' then 0 when 'review' then 1 when 'open' then 2 when 'draft' then 3 else 4 end,starts_on desc`,[c.id,c.role]);
  const s=selected?seasons.find(row=>row.id===selected):seasons[0];
  if(selected&&!s)throw new Problem(404,"Season not found.");
  const ratingRules=s?.state==="draft"?defaultAnchors:s?.rules.anchors??defaultAnchors;
  const [results,people,planned,ownGoals]=await Promise.all([
    observations(db,c,today.minus({days:190}),today.plus({milliseconds:1}),true),
    db.query<{id:string;name:string;initials:string}>("select a.id,a.name,a.initials from memberships m join athletes a on a.id=m.athlete where m.club=$1 and m.status='active' order by a.name",[c.id]),
    commitments(db,c,dateOf(lastWeek.minus({weeks:8})),dateOf(lastWeek),today),
    db.query<{id:string;title:string}>("select id,title from goals where club=$1 and athlete=$2 and not archived and visibility='club' order by title",[c.id,c.athlete]),
  ]);
  const cards=ranked(people.rows.map(person=>{
    const own=results.filter(row=>row.athlete===person.id&&row.visibility==="club");
    const card=rolling(own,today,ratingRules);
    const history=Array.from({length:9},(_,i)=>lastWeek.minus({weeks:8-i})).filter(at=>at<today).map(at=>({date:dateOf(at),...rolling(own,at,ratingRules)}))
      .map(({date,ovr,complete,coverage})=>({date,ovr,complete,coverage}));
    const baseline=s?rolling(own,day(s.starts,c.timezone).minus({milliseconds:1}),ratingRules):null;
    const through=dateOf(lastWeek.minus({days:1}));
    const obligations=planned.filter(r=>r.athlete===person.id);
    const consistency=adherence(obligations,through);
    const weeks=new Set(obligations.filter(r=>!r.exempt).map(r=>r.week)).size;
    return {...person,...card,history,seasonDelta:card.complete&&baseline?.complete?card.ovr!-baseline.ovr!:null,consistency,
      badge:weeks===8&&(consistency.percent??0)>=90?"Workhorse":null};
  }),row=>row.complete?row.ovr:null);
  const personal=rolling(results.filter(row=>row.athlete===c.athlete),today,ratingRules);
  let board:ReturnType<typeof exposed>[]=[];
  let previous:ReturnType<typeof exposed>[]=[];
  let mine:Entry|undefined;
  let revisions:{revision:number;created_at:Date}[]=[];
  if(s){
    mine=(await entries(db,c,s.id)).find(e=>e.athlete===c.athlete);
    if(s.state==="final"){
      const snapshots=await db.query<{revision:number;created_at:Date;standings:Standing[]}>("select revision,created_at,standings from season_snapshots where club=$1 and season=$2 order by revision desc",[c.id,s.id]);
      const stored=snapshots.rows[0]?.standings??[];
      revisions=snapshots.rows.map(({revision,created_at})=>({revision,created_at}));
      const retained=await entries(db,c,s.id);
      const publicSources=await db.query<{id:string}>(`select id from observations where club=$1 and visibility='club'
        union all select id from workouts where club=$1 and visibility='club' and status='completed'
        union all select id from goals where club=$1 and visibility='club'`,[c.id]);
      const visible=new Set(publicSources.rows.map(row=>row.id));
      board=stored.filter(row=>retained.some(e=>e.athlete===row.athlete&&!e.withdrawn)&&
        Object.values(row.evidence).flat().every(id=>visible.has(id))).map(exposed);
    }else if(s.state==="locked"||s.state==="review"){
      board=(await standings(db,c,s,today)).map(exposed);
      previous=(await standings(db,c,s,today.minus({days:1}))).map(exposed);
    }
  }
  const exemptions=s&&c.role!=="member"&&["locked","review"].includes(s.state)?
    (await commitments(db,c,s.starts,s.ends,today,s.id)).filter(r=>r.due<=dateOf(today)).flatMap(row=>{
      const person=people.rows.find(p=>p.id===row.athlete);
      return person?[{id:row.id,due:row.due,athlete:person.name,exempt:row.exempt}]:[];
    }):[];
  return {today:dateOf(today),seasons,season:s??null,board:board.map(row=>{
    const prior=previous.find(p=>p.athlete===row.athlete)?.rank;
    return {...row,movement:prior!=null&&row.rank!=null?prior-row.rank:null};
  }),mine:mine?{weeks:mine.weeks,goals:mine.goals.map(g=>g.id),withdrawn:mine.withdrawn,exhibition:mine.exhibition}:null,
  revisions,cards,personal,ownGoals:ownGoals.rows,exemptions};
}
export type CompetitionView=Awaited<ReturnType<typeof competition>>;

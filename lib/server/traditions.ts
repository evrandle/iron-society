import { DateTime } from "luxon";
import { z } from "zod";
import { best,clamp,improvement,ranked } from "../competition";
import { toGrams } from "../domain";
import { date,metrics,standards,uuid } from "../training";
import { rankPoints,roundRobin,uniqueDistance } from "../traditions";
import { db,now,Problem,transaction } from "./db";
import type { ClubContext } from "./membership";

const title=z.string().trim().min(1).max(100);
const participants=z.array(uuid).max(32).refine(ids=>new Set(ids).size===ids.length);
const condition=z.object({metric:metrics,target:z.number(),protocol:z.string().trim().min(1).max(80)});
const challenge=z.object({
  kind:z.literal("challenge"),format:z.enum(["solo","head-to-head","team","cooperative"]),
  measure:z.discriminatedUnion("mode",[
    z.object({mode:z.literal("distance"),miles:z.number().positive().max(100000),from:title.optional(),to:title.optional(),milestones:z.array(z.number().positive()).max(12).default([])}),
    z.object({mode:z.literal("conditions"),conditions:z.array(condition).min(1).max(6)}),
    z.object({mode:z.literal("best"),metric:metrics,protocol:title}),
    z.object({mode:z.literal("improvement"),metric:metrics,protocol:title,target:z.number().positive()}),
    z.object({mode:z.literal("adherence"),target:z.number().positive().max(100)}),
    z.object({mode:z.literal("checklist"),items:z.array(title).min(1).max(12)}),
  ]),
  participants,bounty:title.optional(),teams:z.array(title).min(2).max(8)
    .refine(names=>new Set(names.map(name=>name.toLowerCase())).size===names.length).optional(),
});
const matchups=z.object({kind:z.literal("matchups"),participants:participants.refine(ids=>ids.length>=2&&ids.length<=16),
  rematch:z.object({source:uuid,round:z.number().int(),event:title}).optional()});
const combine=z.object({
  kind:z.literal("combine"),participants,judges:z.array(uuid).max(16),
  disciplines:z.array(z.object({name:title,protocol:title,direction:z.union([z.literal(-1),z.literal(1)]),
    heat:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),day:z.union([z.literal(0),z.literal(1)]),attempts:z.number().int().min(1).max(5),
    rest:z.number().int().min(1).max(120)})).min(1).max(20).refine(rows=>new Set(rows.map(row=>row.name)).size===rows.length),
  alternatives:z.boolean().default(false),
});
const rules=z.discriminatedUnion("kind",[challenge,matchups,combine]);
export const eventInput=z.object({name:title,starts:date,ends:date,rules}).refine(input=>input.ends>=input.starts);
export const eventsAction=z.discriminatedUnion("op",[
  z.object({op:z.literal("enter"),id:uuid,division:z.enum(["open","submaximal"]).default("open"),team:title.optional()}),
  z.object({op:z.literal("challenge-dispute"),id:uuid,reason:title}),
  z.object({op:z.literal("challenge-decision"),id:uuid,athlete:uuid,accept:z.boolean(),reason:title}),
  z.object({op:z.literal("rematch"),id:uuid,round:z.number().int().positive(),a:uuid,b:uuid}),
  z.object({op:z.literal("attempt"),id:uuid,operation:uuid,athlete:uuid,discipline:title,value:z.number().nonnegative().max(1000000)}),
  z.object({op:z.enum(["confirm","dispute"]),id:uuid,attempt:uuid}),
  z.object({op:z.literal("resolve"),id:uuid,attempt:uuid,accept:z.boolean(),reason:title}),
  z.object({op:z.literal("award"),athlete:uuid,name:title,kind:z.enum(["trophy","belt"])}),
]);
type Event={id:string;name:string;starts:string;ends:string;rules:z.infer<typeof rules>};
type Member={id:string;name:string};
type Attempt={id:string;event:string;athlete:string;judge:string;discipline:string;value:number;state:string;decision:string|null};
type ChallengeDispute={event:string;athlete:string;reason:string;decision:string|null;outcome:boolean|null};
const local=(c:ClubContext)=>DateTime.fromJSDate(now(),{zone:c.timezone});
const staff=(c:ClubContext)=>c.role!=="member";
const columns="id,name,starts::text,ends::text,rules";
const empty=()=>new Problem(404,"Club event not found.");
const dates=(c:ClubContext,e:Event)=>{
  const start=DateTime.fromISO(e.starts,{zone:c.timezone});
  return {start,end:DateTime.fromISO(e.ends,{zone:c.timezone}).plus({days:1})};
};
export async function addClubEvent(c:ClubContext,input:z.infer<typeof eventInput>){
  const {rules:r,starts,ends,name}=input;
  if(r.kind!=="challenge"&&!staff(c))throw new Problem(403,"Only staff can organize combines and matchup rotations.");
  if(r.kind==="challenge"&&(r.format==="team")!==!!r.teams)throw new Problem(400,"A team challenge needs at least two published teams.");
  if(r.kind==="matchups"&&r.rematch)throw new Problem(400,"Schedule rematches from a completed pairing.");
  const start=DateTime.fromISO(starts);
  if((r.kind==="combine"&&(start.weekday!==6||start.plus({days:1}).toISODate()!==ends))||
      (r.kind==="matchups"&&(start.weekday!==1||start.plus({weeks:roundRobin(r.participants).length}).minus({days:1}).toISODate()!==ends)))
    throw new Problem(400,"Choose a Saturday–Sunday combine or a Monday-start matchup rotation.");
  if(starts<local(c).toISODate()!)throw new Problem(400,"The event cannot start in the past.");
  const ids=[...new Set([...r.participants,...(r.kind==="combine"?r.judges:[])])];
  const found=await db.query("select athlete from memberships where club=$1 and athlete=any($2::uuid[]) and status='active'",[c.id,ids]);
  if(found.rowCount!==ids.length)throw new Problem(400,"Choose active club members.");
  const {rows:[event]}=await db.query<{id:string}>("insert into club_events(club,author,name,kind,starts,ends,rules) values($1,$2,$3,$4,$5,$6,$7) returning id",
    [c.id,c.athlete,name,r.kind,starts,ends,JSON.stringify(r)]);
  return event;
}
export async function changeClubEvent(c:ClubContext,input:z.infer<typeof eventsAction>){
  return transaction(async client=>{
    if(input.op==="award"){
      if(!staff(c))throw new Problem(403,"Only staff can record awards.");
      const result=await client.query(`insert into club_awards(club,athlete,author,name,kind,awarded_at)
        select club,athlete,$3,$4,$5,$6 from memberships where club=$1 and athlete=$2 and status='active'`,[c.id,input.athlete,c.athlete,input.name,input.kind,now()]);
      if(!result.rowCount)throw new Problem(404,"Club member not found.");
      return {saved:true};
    }
    const {rows:[event]}=await client.query<Event>(`select ${columns} from club_events where club=$1 and id=$2 for update`,[c.id,input.id]);
    if(!event)throw empty();
    const r=event.rules,today=local(c).toISODate()!;
    if(input.op==="rematch"){
      if(!staff(c))throw new Problem(403,"Only staff can schedule a rematch.");
      if(r.kind!=="matchups")throw empty();
      const round=roundRobin(r.participants)[input.round-1];
      const roundEnd=dates(c,event).start.plus({weeks:input.round});
      if(!round||local(c)<roundEnd||!round.pairs.some(([a,b])=>a===input.a&&b===input.b))
        throw new Problem(409,"Choose a completed pairing.");
      const players=[input.a,input.b];
      const {rowCount}=await client.query("select athlete from memberships where club=$1 and athlete=any($2::uuid[]) and status='active'",[c.id,players]);
      if(rowCount!==2)throw new Problem(409,"Both opponents must still be active.");
      const prior=await client.query<{id:string}>(`select id from club_events where club=$1 and rules->'rematch'->>'source'=$2 and
        rules->'rematch'->>'round'=$3 and rules->'participants'=$4::jsonb`,[c.id,event.id,String(input.round),JSON.stringify(players)]);
      if(prior.rows[0])return prior.rows[0];
      const start=DateTime.max(local(c).startOf("week"),dates(c,event).end.minus({days:1}).startOf("week")).plus({weeks:1});
      const rematch={kind:"matchups",participants:players,rematch:{source:event.id,round:input.round,event:r.rematch?.event??round.event}};
      const {rows:[created]}=await client.query<{id:string}>(`insert into club_events(club,author,name,kind,starts,ends,rules)
        values($1,$2,$3,'matchups',$4,$5,$6) returning id`,[c.id,c.athlete,`Rematch: ${event.name}`.slice(0,100),start.toISODate(),
        start.plus({days:6}).toISODate(),JSON.stringify(rematch)]);
      return created;
    }
    if(input.op==="enter"){
      if((r.participants.length&&!r.participants.includes(c.athlete))||today>event.ends||
        (r.kind==="matchups"&&today>=event.starts)||(input.division==="submaximal"&&(r.kind!=="combine"||!r.alternatives)))
        throw new Problem(409,"Enrollment is not available for this member or division.");
      if(r.kind==="challenge"&&r.format==="team"&&r.teams?.length&&(!input.team||!r.teams.includes(input.team)))
        throw new Problem(400,"Choose a published team.");
      const team=r.kind==="challenge"&&r.format==="team"&&r.teams?.includes(input.team??"")?input.team:null;
      await client.query("insert into club_event_entries(club,event,athlete,division,team) values($1,$2,$3,$4,$5) on conflict do nothing",
        [c.id,event.id,c.athlete,input.division,team]);
      return {saved:true};
    }
    if(input.op==="challenge-dispute"||input.op==="challenge-decision"){
      if(r.kind!=="challenge"||today<event.starts)throw new Problem(409,"Challenge results are not yet available for review.");
      if(input.op==="challenge-dispute"){
        const filed=await client.query(`insert into challenge_disputes(club,event,athlete,reason,filed_at)
          select club,event,athlete,$4,$5 from club_event_entries where club=$1 and event=$2 and athlete=$3
          on conflict do nothing`,[c.id,event.id,c.athlete,input.reason,now()]);
        if(!filed.rowCount)throw new Problem(409,"Only enrolled athletes can file one dispute per challenge.");
      }else{
        if(!staff(c))throw new Problem(403,"Only staff can resolve disputes.");
        const resolved=await client.query(`update challenge_disputes set decision=$4,outcome=$5,decided_by=$6
          where club=$1 and event=$2 and athlete=$3 and outcome is null`,[c.id,event.id,input.athlete,input.reason,input.accept,c.athlete]);
        if(!resolved.rowCount)throw new Problem(409,"Only an unresolved dispute can be decided.");
      }
      return {saved:true};
    }
    if(input.op==="attempt"){
      const item=r.kind==="combine"?r.disciplines.find(d=>d.name===input.discipline):null;
      const checklist=r.kind==="challenge"&&r.measure.mode==="checklist"&&r.measure.items.includes(input.discipline)&&input.athlete===c.athlete&&input.value===1;
      const judge=r.kind==="combine"&&(staff(c)||r.judges.includes(c.athlete));
      if(!checklist&&(!item||!judge))throw new Problem(403,"An authorized judge must record that attempt.");
      if(item?.direction===-1&&Number(input.value.toFixed(8))<=0)throw new Problem(400,"Timed results must be positive.");
      if(today<event.starts||today>event.ends)throw new Problem(409,"The event is not in progress.");
      const {rows:[old]}=await client.query<Attempt>("select id,event,athlete,judge,discipline,value::float8 from club_event_attempts where club=$1 and id=$2",
        [c.id,input.operation]);
      if(old){
        if(old.event!==event.id||old.athlete!==input.athlete||old.judge!==c.athlete||old.discipline!==input.discipline||old.value!==input.value)
          throw new Problem(409,"Attempt ID has already been used.");
        return {id:old.id};
      }
      const {rows:[count]}=await client.query<{count:number}>(`select count(*)::int count from club_event_attempts
        where club=$1 and event=$2 and athlete=$3 and discipline=$4`,[c.id,event.id,input.athlete,input.discipline]);
      if(count.count>=(item?.attempts??1))throw new Problem(409,"Attempt limit reached.");
      const saved=await client.query(`insert into club_event_attempts(id,club,event,athlete,judge,discipline,value,stamp,state)
        select $4,e.club,e.event,e.athlete,$5,$6,$7,$8,$9 from club_event_entries e join memberships m on m.club=e.club and m.athlete=e.athlete and m.status='active'
        where e.club=$1 and e.event=$2 and e.athlete=$3`,[c.id,event.id,input.athlete,input.operation,c.athlete,input.discipline,input.value,now(),checklist?"confirmed":"pending"]);
      if(!saved.rowCount)throw new Problem(404,"Active entrant not found.");
      return {id:input.operation};
    }
    const {rows:[attempt]}=await client.query<Attempt>("select * from club_event_attempts where club=$1 and event=$2 and id=$3 for update",
      [c.id,event.id,input.attempt]);
    if(!attempt)throw new Problem(404,"Attempt not found.");
    if(input.op==="resolve"){
      if(!staff(c))throw new Problem(403,"Only staff can resolve disputes.");
      if(attempt.state!=="disputed")throw new Problem(409,"Only an unresolved dispute can be decided.");
      await client.query("update club_event_attempts set state=$2,decision=$3,resolved_by=$4 where id=$1",
        [attempt.id,input.accept?"accepted":"rejected",input.reason,c.athlete]);
    }else{
      if(attempt.athlete!==c.athlete)throw new Problem(403,"Only the entrant can confirm or dispute their attempt.");
      if(attempt.state!=="pending")throw new Problem(409,"This attempt has already been reviewed.");
      await client.query("update club_event_attempts set state=$2 where id=$1",[attempt.id,input.op==="confirm"?"confirmed":"disputed"]);
    }
    return {saved:true};
  });
}

type Fact={id:string;athlete:string;metric:z.infer<typeof metrics>;protocol:string;value:number;at:string;visibility:string};
type Session={id:string;athlete:string;distance:number;date:string};
const shared=(a:Attempt)=>a.state==="confirmed"||a.state==="accepted";
const miles=(n:number)=>n/1609344;
export async function clubTraditions(c:ClubContext){
  const [events,members,entrants,attempts,awards,disputes]=await Promise.all([
    db.query<Event>(`select ${columns} from club_events where club=$1 order by starts desc,id limit 40`,[c.id]),
    db.query<Member>(`select a.id,a.name from memberships m join athletes a on a.id=m.athlete where m.club=$1 and m.status='active' order by a.name,a.id`,[c.id]),
    db.query<{event:string;athlete:string;division:string;team:string|null}>(`select e.event,e.athlete,e.division,e.team from club_event_entries e
      join memberships m on m.club=e.club and m.athlete=e.athlete and m.status='active' where e.club=$1`,[c.id]),
    db.query<Attempt>(`select a.id,a.event,a.athlete,a.judge,a.discipline,a.value::float8,a.state,a.decision from club_event_attempts a
      join memberships m on m.club=a.club and m.athlete=a.athlete and m.status='active'
      where a.club=$1 order by a.stamp,a.id`,[c.id]),
    db.query<{id:string;kind:string;name:string;recipient:string;at:Date}>(`select aw.id,aw.kind,aw.name,a.name recipient,aw.awarded_at at from club_awards aw
      join memberships m on m.club=aw.club and m.athlete=aw.athlete and m.status='active' join athletes a on a.id=aw.athlete
      where aw.club=$1 order by aw.awarded_at desc,aw.id limit 100`,[c.id]),
    db.query<ChallengeDispute>(`select d.event,d.athlete,d.reason,d.decision,d.outcome from challenge_disputes d
      join memberships m on m.club=d.club and m.athlete=d.athlete and m.status='active' where d.club=$1`,[c.id]),
  ]);
  const today=local(c).toISODate()!;
  const first=events.rows.reduce((earliest,e)=>e.starts<earliest?e.starts:earliest,today);
  const [workouts,observations,planned,memories]=await Promise.all([
    db.query<Session>(`select w.id,w.athlete,w.distance_mm::float8 distance,(w.performed_at at time zone $4)::date::text date
      from workouts w join memberships m on m.club=w.club and m.athlete=w.athlete and m.status='active'
      where w.club=$1 and w.status='completed' and w.visibility='club' and (w.performed_at at time zone $4)::date between $2 and $3`,[c.id,first,today,c.timezone]),
    db.query<Fact>(`select o.id,o.athlete,o.metric,o.protocol,o.value::float8,o.performed_at at,o.visibility from observations o
      join memberships m on m.club=o.club and m.athlete=o.athlete and m.status='active'
      where o.club=$1 and o.visibility='club' and o.performed_at>=($2::date::timestamp at time zone $3)-interval '28 days' and o.performed_at<=$4`,
      [c.id,first,c.timezone,now()]),
    db.query<{id:string;athlete:string;date:string;performed:string|null;finished:string|null}>(`select o.id,o.athlete,o.original_due::text date,
      (w.performed_at at time zone $4)::date::text performed,(w.finished_at at time zone $4)::date::text finished
      from occurrences o left join workouts w on w.occurrence=o.id and w.status='completed' and w.visibility='club'
      where o.club=$1 and o.original_due between $2 and $3 and o.committed_at<=date_trunc('week',o.original_due)::timestamp at time zone $4
      and (o.superseded_at is null or o.superseded_at>date_trunc('week',o.original_due)::timestamp at time zone $4)`,[c.id,first,today,c.timezone]),
    db.query<{id:string;title:string;date:string}>(`select id,title,local_date::text date from workouts where club=$1 and athlete=$2 and status='completed'
      and local_date<$3 and to_char(local_date,'MM-DD')=to_char($3::date,'MM-DD') order by local_date desc,id limit 12`,[c.id,c.athlete,today]),
  ]);
  const name=(id:string|null)=>members.rows.find(m=>m.id===id)?.name??null;
  return {today,members:members.rows,awards:awards.rows,memories:memories.rows,events:events.rows.map(e=>{
    const r=e.rules,{start,end}=dates(c,e);
    const applied=entrants.rows.filter(p=>p.event===e.id);
    const logs=attempts.rows.filter(a=>a.event===e.id);
    const reviews=disputes.rows.filter(d=>d.event===e.id);
    const eligible=(id:string)=>!reviews.some(d=>d.athlete===id&&d.outcome!==true);
    const result=(athlete:string,metric:z.infer<typeof metrics>,protocol:string,from=start,to=end)=>
      best(observations.rows.filter(o=>o.athlete===athlete&&+new Date(o.at)>=+from&&+new Date(o.at)<+to).map(o=>({...o,at:new Date(o.at).toISOString()})),metric,protocol);
    const attendance=(athlete:string,from:string,to:string)=>{
      const obligations=planned.rows.filter(o=>o.athlete===athlete&&o.date>=from&&o.date<=to);
      return obligations.length?100*obligations.filter(o=>o.performed&&o.performed>=from&&o.performed<=to&&
        o.finished&&o.finished>=from&&o.finished<=to).length/obligations.length:null;
    };
    const contributions=applied.map(p=>({athlete:p.athlete,name:name(p.athlete)!,miles:miles(uniqueDistance(workouts.rows.filter(w=>w.athlete===p.athlete&&w.date>=e.starts&&w.date<=e.ends)))}));
    const totalMiles=contributions.reduce((sum,row)=>sum+(eligible(row.athlete)?row.miles:0),0);
    const scores=applied.map(p=>{
      let score:number|null=null,details:{name:string;value:number|null;points:number}[]=[];
      if(r.kind==="challenge"){
        const m=r.measure;
        if(m.mode==="distance")score=clamp(100*(r.format==="cooperative"?totalMiles:contributions.find(x=>x.athlete===p.athlete)!.miles)/m.miles);
        if(m.mode==="conditions")score=m.conditions.every(cond=>{
          const fact=result(p.athlete,cond.metric,cond.protocol),standard=standards[cond.metric];
          const threshold=standard.type==="load"?Number(toGrams(cond.target,"imperial").toFixed(8)):cond.target;
          return !!fact&&standard.direction*(fact.value-threshold)>=0;
        })?100:0;
        if(m.mode==="adherence")score=clamp(100*(attendance(p.athlete,e.starts,e.ends)??0)/m.target);
        if(m.mode==="checklist")score=m.items.every(item=>logs.some(a=>a.athlete===p.athlete&&a.discipline===item&&shared(a)))?100:0;
        if(m.mode==="best"){
          const values=applied.map(entry=>eligible(entry.athlete)?result(entry.athlete,m.metric,m.protocol)?.value??null:null);
          const i=applied.indexOf(p);
          if(values[i]!==null)score=rankPoints(values.map(value=>value===null?null:standards[m.metric].direction*value))[i];
        }
        if(m.mode==="improvement"){
          const prior=result(p.athlete,m.metric,m.protocol,start.minus({days:28}),start),current=result(p.athlete,m.metric,m.protocol);
          score=clamp(100*(prior&&current?improvement(prior.value,current.value,standards[m.metric].direction)??0:0)/m.target);
        }
      }
      if(r.kind==="combine"){
        const peers=applied.filter(peer=>peer.division===p.division);
        details=r.disciplines.map(d=>{
          const values=peers.map(peer=>{
            const valid=logs.filter(a=>a.athlete===peer.athlete&&a.discipline===d.name&&shared(a)&&(d.direction!==-1||a.value>0)).map(a=>a.value*d.direction);
            return valid.length?Math.max(...valid):null;
          });
          const i=peers.indexOf(p),value=values[i];
          return {name:d.name,value:value===null?null:value*d.direction,points:rankPoints(values)[i]};
        });
        score=details.some(d=>d.value!==null)?details.reduce((sum,d)=>sum+d.points,0)/details.length:null;
      }
      return {...p,name:name(p.athlete)!,score:eligible(p.athlete)?score:null,details,review:reviews.find(d=>d.athlete===p.athlete)?.outcome===null?
        "Under review":eligible(p.athlete)?null:"Excluded after review"};
    });
    const standings=[...new Set(scores.map(p=>p.division))].flatMap(division=>ranked(scores.filter(p=>p.division===division),p=>p.score))
      .map(p=>r.kind==="challenge"&&r.measure.mode==="best"&&p.rank===null&&!p.review?{...p,score:0}:p);
    const teams=r.kind==="challenge"&&r.format==="team"&&r.teams?(()=>{
      const m=r.measure;
      const values=r.teams.map(team=>{
        const people=scores.filter(p=>p.team===team);
        const scored=people.filter(p=>p.score!==null);
        const distance=contributions.filter(p=>eligible(p.athlete)&&people.some(a=>a.athlete===p.athlete)).reduce((sum,p)=>sum+p.miles,0);
        const bestAttempts=m.mode==="best"?people.flatMap(p=>{
          const value=eligible(p.athlete)?result(p.athlete,m.metric,m.protocol)?.value:null;
          return value==null?[]:[standards[m.metric].direction*value];
        }):[];
        const raw=!scored.length?null:m.mode==="best"?(bestAttempts.length?Math.max(...bestAttempts):null):
          m.mode==="distance"?clamp(100*distance/m.miles):scored.reduce((sum,p)=>sum+p.score!,0)/scored.length;
        return {team,distance,raw,members:people.length};
      });
      const points=rankPoints(values.map(p=>p.raw));
      return ranked(values.map(({raw,...row},i)=>({...row,score:raw===null?null:m.mode==="best"?points[i]:raw})),p=>p.score);
    })():[];
    const matches=r.kind==="matchups"?roundRobin(r.participants).map(round=>{
      const from=start.plus({weeks:round.round-1}),to=from.plus({weeks:1});
      const event=r.rematch?.event??round.event;
      const score=(id:string|null)=>{
        if(!id||!applied.some(p=>p.athlete===id))return null;
        if(event==="Adherence")return attendance(id,from.toISODate()!,to.minus({days:1}).toISODate()!);
        const metric=event==="Strict pull-ups"?"strict-pull-up":event==="Rowing"?"2k-row":event==="Cardio improvement"?"mile":"bench-press";
        const standard=standards[metric],fact=result(id,metric,standard.protocol,from,to);
        if(!fact)return null;
        if(event==="Strict pull-ups"||event==="Rowing")return fact.value*standard.direction;
        const prior=result(id,metric,standard.protocol,from.minus({days:28}),from);
        return prior?improvement(prior.value,fact.value,standard.direction):null;
      };
      return {...round,event,starts:from.toISODate()!,pairs:round.pairs.map(([a,b])=>{
        const left=score(a),right=score(b);
        const status=!a||!b?"Bye":local(c)<to?"Upcoming":left===null&&right===null?"No contest":left===right?"Draw":right===null||left!==null&&left>right?"Left wins":"Right wins";
        return {left:name(a),right:name(b),status,a,b,leftScore:local(c)<to?null:left,rightScore:local(c)<to?null:right,
          canRematch:!!a&&!!b&&staff(c)&&local(c)>=to};
      })};
    }):[];
    const rivalry=applied.map(p=>{
      let wins=0,losses=0,draws=0;
      const outcomes:("W"|"L"|"D")[]=[];
      const opponents=new Map<string,{name:string;gap:number}>();
      for(const pair of matches.flatMap(m=>m.pairs)){
        if(pair.a!==p.athlete&&pair.b!==p.athlete)continue;
        const opponent=pair.a===p.athlete?pair.right:pair.left;
        const id=pair.a===p.athlete?pair.b:pair.a;
        if(id&&opponent&&pair.leftScore!==null&&pair.rightScore!==null){
          const gap=Math.abs(pair.leftScore-pair.rightScore)/Math.max(Math.abs(pair.leftScore),Math.abs(pair.rightScore),1);
          opponents.set(id,{name:opponent,gap});
        }
        if(pair.status==="Draw"){draws++;outcomes.push("D");}
        if(pair.status==="Left wins"||pair.status==="Right wins"){
          if((pair.status==="Left wins"?pair.a:pair.b)===p.athlete){wins++;outcomes.push("W");}
          else {losses++;outcomes.push("L");}
        }
      }
      const latest=outcomes.at(-1);
      let length=0;
      for(const outcome of [...outcomes].reverse()){if(outcome!==latest)break;length++;}
      const closest=[...opponents.values()].sort((a,b)=>a.gap-b.gap||a.name.localeCompare(b.name))[0];
      return {athlete:p.athlete,name:name(p.athlete),wins,losses,draws,streak:latest?`${length}${latest}`:null,closest:closest?.name??null};
    });
    const joined=applied.find(p=>p.athlete===c.athlete);
    return {...e,enrolled:joined?.division??null,team:joined?.team??null,standings,teams,totalMiles,contributions,matches,rivalry,
      disputes:reviews.filter(d=>staff(c)||d.athlete===c.athlete),
      attempts:logs.filter(a=>shared(a)||a.athlete===c.athlete||a.judge===c.athlete||staff(c)),
      canJudge:r.kind==="combine"&&(staff(c)||r.judges.includes(c.athlete))};
  })};
}
export const shareInput=z.object({title:z.boolean(),distance:z.boolean()}).refine(input=>input.title||input.distance);
export async function shareWorkoutCard(c:ClubContext,id:string,fields:z.infer<typeof shareInput>){
  const {rows:[w]}=await db.query<{title:string;distance:number}>(`select title,distance_mm::float8 distance from workouts
    where id=$1 and club=$2 and athlete=$3 and status='completed' and private_provider is null`,[id,c.id,c.athlete]);
  if(!w)throw new Problem(404,"Only the workout owner can create its share card.");
  return {...(fields.title?{title:w.title}:{}),...(fields.distance?{distance:miles(w.distance)}:{})};
}
export type TraditionsView=Awaited<ReturnType<typeof clubTraditions>>;

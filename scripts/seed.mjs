import { DateTime } from "luxon";
import { randomUUID } from "node:crypto";

const people=[["Alex Morgan","alex","AM"],["Bea Santos","bea","BS"],["Cal Turner","cal","CT"],["Dani Park","dani","DP"],["Eli Cross","eli","EC"],["Frankie Jones","frankie","FJ"]];
const lift=(name,sets=3,reps=5,load)=>({kind:"strength",name,sets,reps,load,rest:120});
const cardio=(name,distance,seconds,sets=1)=>({kind:"cardio",name,sets,reps:5,rest:60,distance,seconds});
const templates=[
  ["Upper Body Strength",[lift("Bench press",4,5,205),lift("Overhead press",3,8,95)]],
  ["Lower Body Strength",[lift("Back squat",4,5,225),lift("Deadlift",3,5,275)]],
  ["Full Body",[lift("Back squat",3,8,185),lift("Bench press",3,5,155)]],
  ["Easy Run",[cardio("Run",3,1800)]],["400 m Intervals",[cardio("Run",.248548,110,6)]],
  ["Aerobic Row",[cardio("Row",1.24,540)]],["Easy Bike",[cardio("Bike",12,3000)]]
];
const bench={...lift("Bench press",4,5),fraction:.75};
const planRows=[bench,lift("Overhead press",3,8,65),lift("Strict pull-up",3,5,0)];
async function seedSeason(client){
  const {rows:[club]}=await client.query("select id,timezone from clubs where name='Foundry Athletics'");
  if(!club||(await client.query("select 1 from seasons where club=$1 and name='Foundry Training League'",[club.id])).rowCount)return;
  const today=DateTime.fromISO(process.env.IRON_CLOCK||new Date().toISOString(),{zone:club.timezone});
  const start=today.startOf("week").minus({weeks:1});
  const anchors=[
    ["bench-press","estimated-v1",45,315],["back-squat","estimated-v1",65,405],
    ["5k","measured-outdoor-v1",2400,1080],["400m","measured-outdoor-v1",120,55],
    ["strict-pull-up","strict-v1",0,25],["broad-jump","standing-v1",100,280],
    ["sit-and-reach","toes-v1",-20,25],
  ].map(([metric,protocol,zero,hundred])=>({metric,protocol,zero,hundred}));
  const rules=starts=>JSON.stringify({version:"iron-competition-1",target:10,anchors,tests:["bench-press"],
    events:[{name:"Opening challenge",due:starts.toISODate()},{name:"Closing challenge",due:starts.plus({weeks:11}).toISODate()}]});
  const previous=start.minus({weeks:12});
  await client.query("insert into seasons(club,name,starts_on,ends_on,rules,state) values($1,'Foundry archive rehearsal',$2,$3,$4,'review')",
    [club.id,previous.toISODate(),start.toISODate(),rules(previous)]);
  const {rows:[season]}=await client.query("insert into seasons(club,name,starts_on,ends_on,rules,state) values($1,'Foundry Training League',$2,$3,$4,'locked') returning id",
    [club.id,start.toISODate(),start.plus({weeks:12}).toISODate(),rules(start)]);
  const weeks=Array.from({length:12},(_,i)=>start.plus({weeks:i}).toISODate());
  await client.query(`insert into season_entries(club,season,athlete,exhibition,weeks,goals,baselines)
    select $1,$2,g.athlete,false,$3,jsonb_agg(jsonb_build_object('id',g.id,'metric',g.metric,'protocol',g.protocol,'baseline',g.baseline,'target',g.target,'baseline_on',g.baseline_on)),
      coalesce((select jsonb_build_object('bench-press',jsonb_build_object('id',o.id,'value',o.value)) from observations o
        where o.club=g.club and o.athlete=g.athlete and o.metric='bench-press' and o.protocol='estimated-v1' and o.visibility='club' and o.performed_at >= $4 and o.performed_at < $5
        order by o.value desc,o.performed_at,o.id limit 1),'{}')
    from goals g where g.club=$1 and g.visibility='club' and not g.archived group by g.club,g.athlete`,
    [club.id,season.id,weeks,start.minus({days:28}).toJSDate(),start.toJSDate()]);
  await client.query(`insert into season_exemptions(club,season,athlete,occurrence)
    select o.club,$2,o.athlete,o.id from occurrences o join season_entries e on e.club=o.club and e.athlete=o.athlete and e.season=$2
    where o.club=$1 and o.title='Recovery Run' and o.original_due>=$3`,[club.id,season.id,start.toISODate()]);
  console.log("Seeded the Foundry Training League and an archive rehearsal.");
}
async function seedTraditions(client){
  const {rows:[club]}=await client.query("select id,timezone from clubs where name='Foundry Athletics'");
  if(!club||(await client.query("select 1 from club_events where club=$1 and name='Foundry to the Coast'",[club.id])).rowCount)return;
  const {rows:members}=await client.query("select athlete,role from memberships where club=$1 and status='active' order by athlete",[club.id]);
  const owner=members.find(m=>m.role==="owner").athlete,participants=members.map(m=>m.athlete);
  const today=DateTime.fromISO(process.env.IRON_CLOCK||new Date().toISOString(),{zone:club.timezone});
  const add=async(name,start,end,rules,entered=false)=>{
    const {rows:[row]}=await client.query(`insert into club_events(club,author,name,kind,starts,ends,rules)
      values($1,$2,$3,$4,$5,$6,$7) returning id`,[club.id,owner,name,rules.kind,start.toISODate(),end.toISODate(),JSON.stringify(rules)]);
    if(entered)await client.query("insert into club_event_entries(club,event,athlete) select $1,$2,unnest($3::uuid[])",[club.id,row.id,participants]);
  };
  const route={kind:"challenge",format:"cooperative",participants,measure:{mode:"distance",miles:60,from:"Foundry",to:"The Coast",milestones:[10,25,50,60]}};
  await add("Foundry to the Coast",today.minus({weeks:2}),today.plus({weeks:4}),route,true);
  const monday=today.startOf("week").plus({weeks:1});
  const matchWeeks=participants.length%2?participants.length:participants.length-1;
  await add("Foundry weekly rotation",monday,monday.plus({weeks:matchWeeks}).minus({days:1}),{kind:"matchups",participants},true);
  const saturday=monday.plus({days:5});
  const disciplines=[
    ["Bench press","tested-v1",1],["Back squat","tested-v1",1],["Deadlift","tested-v1",1],["Strict pull-ups","strict-v1",1],
    ["Broad jump","standing-v1",1],["400 m","measured-outdoor-v1",-1],["Mile","measured-outdoor-v1",-1],["2K row","ergometer-v1",-1],
    ["Farmer carry","fixed-load-v1",1],["Dead hang","strict-v1",1],
  ].map(([name,protocol,direction],i)=>({name,protocol,direction,day:i<5?0:1,heat:`${9+Math.floor((i%5)/2)}:${i%5%2?"30":"00"}`.padStart(5,"0"),attempts:3,rest:15}));
  await add("Foundry annual combine",saturday,saturday.plus({days:1}),{kind:"combine",participants:[],judges:[owner],disciplines,alternatives:true});
  const bench=(target)=>({metric:"bench-press",protocol:"tested-v1",target}),mile=(target)=>({metric:"mile",protocol:"measured-outdoor-v1",target});
  const examples=[
    ["225 lb bench + sub-7 mile",{mode:"conditions",conditions:[bench(225),mile(419.999)]}],
    ["Optional: 500 lb deadlift + sub-5 mile",{mode:"conditions",conditions:[{metric:"deadlift",protocol:"tested-v1",target:500},mile(299.999)]}],
    ["100-mile month",{mode:"distance",miles:100,milestones:[25,50,75,100]}],
    ["Perfect month",{mode:"adherence",target:100}],
    ["Fastest 2K row",{mode:"best",metric:"2k-row",protocol:"ergometer-v1"}],
    ["12-week consistency",{mode:"adherence",target:90}],
    ["Birthday club event",{mode:"checklist",items:["Join the club warm-up","Complete a self-selected activity"]}],
  ];
  for(const [name,measure] of examples)await add(name,monday,measure.mode==="adherence"&&measure.target===90?monday.plus({weeks:12}).minus({days:1}):monday.plus({days:29}),{kind:"challenge",format:"solo",participants:[],measure});
  await client.query("insert into club_awards(club,athlete,author,name,kind,awarded_at) values($1,$2,$2,'Foundry traveling belt','belt',$3)",
    [club.id,owner,today.minus({weeks:6}).toJSDate()]);
  console.log("Seeded Foundry challenges, matchups, a weekend combine and traveling belt history.");
}
async function seedTeamChallenge(client){
  const {rows:[club]}=await client.query(`select c.id,c.timezone,m.athlete from clubs c join memberships m on m.club=c.id
    where c.name='Foundry Athletics' and m.status='active' and m.role='owner'`);
  if(!club||(await client.query("select 1 from club_events where club=$1 and name='Foundry Team Relay'",[club.id])).rowCount)return;
  const today=DateTime.fromISO(process.env.IRON_CLOCK||new Date().toISOString(),{zone:club.timezone});
  const teams=["Forge","Anvil"];
  await client.query(`insert into club_events(club,author,name,kind,starts,ends,rules)
    values($1,$2,'Foundry Team Relay','challenge',$3,$4,$5)`,[club.id,club.athlete,today.toISODate(),today.plus({days:28}).toISODate(),
    JSON.stringify({kind:"challenge",format:"team",teams,participants:[],measure:{mode:"distance",miles:50,milestones:[]}})]);
  console.log("Seeded the Foundry Team Relay.");
}
async function seedCoaching(client){
  await client.query(`insert into coaching_preferences(club,athlete,tone)
    select c.id,m.athlete,'sportswriter' from clubs c join memberships m on m.club=c.id and m.role='owner'
    where c.name='Foundry Athletics' and m.status='active' on conflict do nothing`);
}
async function seedGroupWorkout(client){
  const {rows:[club]}=await client.query(`select c.id,c.timezone,m.athlete owner from clubs c join memberships m on m.club=c.id
    where c.name='Foundry Athletics' and m.role='owner' and m.status='active'`);
  if(!club)return;
  const today=DateTime.fromISO(process.env.IRON_CLOCK||new Date().toISOString(),{zone:club.timezone});
  const due=today.plus({days:1}).toISODate();
  const title="Foundry Group Strength";
  if((await client.query("select 1 from group_workouts where club=$1 and title=$2 and due>=$3",[club.id,title,today.toISODate()])).rowCount)return;
  const {rows:[existing]}=await client.query("select id from templates where club=$1 and athlete=$2 and name=$3 order by created_at limit 1",[club.id,club.owner,title]);
  const template=existing??(await client.query("insert into templates(club,athlete,name,exercises,visibility) values($1,$2,$3,$4,'club') returning id",
    [club.id,club.owner,title,JSON.stringify(planRows)])).rows[0];
  const {rows:[group]}=await client.query("insert into group_workouts(club,host,title,due,workout) values($1,$2,$3,$4,$5) returning id",
    [club.id,club.owner,title,due,{kind:"template",id:template.id,name:title,exercises:planRows,units:"imperial"}]);
  const {rows:attendees}=await client.query(`select a.id,a.email,a.units from athletes a join memberships m on m.athlete=a.id
    where m.club=$1 and m.status='active' and a.email in ('alex@iron.example','bea@iron.example')`,[club.id]);
  for(const a of attendees){
    const metric=a.units==="metric",step=metric?2.5:5,max=a.email==="alex@iron.example"?275:225,conversion=metric?0.45359237:1;
    const exercises=planRows.map(row=>({...row,load:row.fraction?Math.round(max*conversion*row.fraction/step)*step:
      row.load===undefined?undefined:row.load*conversion,...(row.fraction?{source:"Demo estimated max"}:{})}));
    await client.query("insert into group_rsvps(group_workout,club,athlete,attending) values($1,$2,$3,true)",[group.id,club.id,a.id]);
    await client.query(`insert into occurrences(club,athlete,title,original_due,due,prescription,committed_at,group_workout)
      values($1,$2,$3,$4,$4,$5,$6,$7)`,[club.id,a.id,title,due,{units:a.units,exercises},today.toJSDate(),group.id]);
  }
  console.log("Seeded Foundry Group Strength with Alex and Bea.");
}
export async function seed(client){
  if((await client.query("select 1 from clubs where name='Foundry Athletics'")).rowCount){await seedSeason(client);await seedTraditions(client);await seedTeamChallenge(client);await seedCoaching(client);await seedGroupWorkout(client);console.log("Demo fixtures already exist.");return;}
  const q=(s,args)=>client.query(s,args);
  const first=async(s,args)=>(await q(s,args)).rows[0];
  const members=[];
  const t=DateTime.fromISO(process.env.IRON_CLOCK||new Date().toISOString(),{zone:"America/Los_Angeles"});
  for(const [name,key,initials] of people){
    const {id}=await first(`insert into athletes(email,name,initials,onboarded,days,sharing) values($1,$2,$3,true,'{1,2,4,6}','club')
      on conflict(email) do update set name=excluded.name,initials=excluded.initials,onboarded=true returning id`,[`${key}@iron.example`,name,initials]);members.push(id);
  }
  const {id:c}=await first("insert into clubs(name) values('Foundry Athletics') returning id");
  const {id:outsider}=await first("insert into clubs(name) values('Summit Athletics') returning id");
  const {id:empty}=await first("insert into clubs(name) values('Empty Club') returning id");
  for(let i=0;i<members.length;i++)await q("insert into memberships(club,athlete,role) values($1,$2,$3)",[i<4?c:i===4?outsider:empty,members[i],i===0||i>=4?"owner":i===2?"commissioner":"member"]);
  const {id:meetup}=await first("insert into group_workouts(club,host,title,due) values($1,$2,'Saturday Club Training',$3) returning id",[c,members[0],t.plus({days:(6-t.weekday+7)%7}).toISODate()]);
  for(const athlete of members.slice(0,2))await q("insert into group_rsvps(group_workout,club,athlete,attending) values($1,$2,$3,true)",[meetup,c,athlete]);
  for(const [name,exercises] of templates) await q("insert into templates(club,athlete,name,exercises,visibility) values($1,$2,$3,$4,'club')",[c,members[0],name,JSON.stringify(exercises)]);
  const {id:plan}=await first("insert into plans(club,author,title) values($1,$2,'Foundry Strength Block') returning id",[c,members[0]]);
  const {id:version}=await first(`insert into plan_versions(club,plan,version,starts_on,weeks,weekdays,lighter_weeks,exercises)
    values($1,$2,1,$3,8,$4,'{4,8}',$5) returning id`,[c,plan,t.toISODate(),[...new Set([t.weekday,2,4,6])],JSON.stringify(planRows)]);
  const grams=453.59237;
  for(let i=0;i<4;i++){
    const u=members[i], load=[205,170,235,155][i], max=[275,225,315,225][i];
    await q("insert into enrollments(club,athlete,plan_version) values($1,$2,$3)",[c,u,version]);
    const occurrence=async(date,title,exercises,status="scheduled",flexible=false)=> first(`insert into occurrences(club,athlete,plan_version,title,due,original_due,prescription,status,flexible)
      values($1,$2,$3,$4,$5,$5,$6,$7,$8) returning id`,[c,u,flexible?null:version,title,date.toISODate(),JSON.stringify({units:"imperial",exercises}),status,flexible]);
    for(const [offset,title,exercises] of [
      [i===0?0:i-1,"Upper Body Strength",[{...bench,load,source:"Estimated max · 3 days old"},...planRows.slice(1)]],
      [i+2,"Easy Aerobic Run",templates[3][1]],[i+4,"Lower Body Strength",templates[1][1]]
    ])await occurrence(t.plus({days:offset}),title,exercises,"scheduled",true);
    if(i===0)await occurrence(t.minus({days:5}),"Recovery Run",templates[3][1]);
    for(let week=0;week<16;week++){
      const stamp=t.minus({days:week===0?1:week*7+i}).startOf("hour");
      const shares=week%5===4?"private":"club";
      const running=(i+week)%4===1;
      const title=running?"Easy Aerobic Run":(week+i)%3===0?"Upper Body Strength":"Foundry Strength Session";
      const logged=Math.max(65,Math.round((max/(1+5/30)-week*2.25)/5)*5);
      const rows=running?Array.from({length:1},()=>({exercise:"Run",kind:"cardio",type:"work",done:true,load:0,reps:0,distance:3+i*.3,seconds:1530+i*60,rest:0})):
        Array.from({length:3},()=>({exercise:"Bench press",kind:"strength",type:"work",done:true,load:logged,reps:5,distance:0,seconds:0,rest:120}));
      const draft={units:"imperial",rows:rows.map(row=>({...row,id:randomUUID()})),restEnd:null,pausedAt:null,pausedMs:0,note:shares==="private"?"Private demo entry":""};
      const linked=week===0 ? await occurrence(stamp,title,running?templates[3][1]:[{...bench,load}]) : null;
      const {id:w}=await first(`insert into workouts(club,athlete,title,performed_at,local_date,timezone,status,visibility,draft,started_at,finished_at,volume_g,distance_mm,occurrence)
        values($1,$2,$3,$4,$5,'America/Los_Angeles','completed',$6,$7,$4,$4,$8,$9,$10) returning id`,[c,u,title,stamp.toJSDate(),stamp.toISODate(),shares,JSON.stringify(draft),running?0:logged*15*grams,
          running?Math.round((3+i*.3)*1609344):0,linked?.id??null]);
      if(!running)await q(`insert into observations(club,athlete,workout,metric,protocol,attempt,value,performed_at,visibility,source)
        values($1,$2,$3,'bench-press','estimated-v1','best',$4,$5,$6,'workout')`,[c,u,w,logged*grams*(1+5/30),stamp.toJSDate(),shares]);
      if(shares==="club") {
        await q("insert into feed_events(workout,club,athlete,created_at) values($1,$2,$3,$4)",[w,c,u,stamp.toJSDate()]);
        if(week===0&&i===1)await q("insert into reactions(club,workout,athlete,emoji) values($1,$2,$3,'👏')",[c,w,members[0]]);
      }
    }
    await q(`insert into observations(club,athlete,metric,protocol,attempt,value,performed_at,visibility,source)
      values($1,$2,'bench-press','estimated-v1','manual',$3,$4,'club','manual'),($1,$2,'mile','measured-outdoor-v1','manual',$5,$4,'club','manual'),
      ($1,$2,'400m','measured-outdoor-v1','manual',90,$4,'club','manual')`,[c,u,max*grams,t.minus({days:3}).toJSDate(),[445,425,487,425][i]]);
    await q(`insert into goals(club,athlete,title,metric,protocol,baseline,target,baseline_on,horizon,visibility) values($1,$2,$3,'mile','measured-outdoor-v1',465,390,$4,'season','club')`,
      [c,u,"Run a 6:30 mile",t.minus({weeks:6}).toISODate()]);
  }
  console.log("Seeded Foundry Athletics (four members, 16 weeks each), Summit Athletics (outsider), and Empty Club.");
  await seedSeason(client);
  await seedTraditions(client);
  await seedTeamChallenge(client);
  await seedCoaching(client);
  await seedGroupWorkout(client);
}

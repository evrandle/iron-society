import { expect,test,type APIRequestContext,type APIResponse } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import pg from "pg";
import type { AskView,CoachingView } from "../lib/server/coaching";
import type { Bootstrap,Dashboard,FullWorkout } from "../lib/view";

async function read<T>(pending:Promise<APIResponse>){
  const r=await pending;
  expect(r.ok(),`${r.status()} ${await r.text()}`).toBe(true);
  return r.json() as Promise<T>;
}
const database=process.env.DATABASE_URL??"postgresql://iron:iron_local@127.0.0.1:54328/iron_society";
async function clubFor(request:APIRequestContext){
  await read(request.post("/api/demo-login",{data:{email:"eli@iron.example"}}));
  const {actor}=await read<Bootstrap>(request.get("/api/bootstrap"));
  const {id:club}=await read<{id:string}>(request.post("/api/create-club",{data:{name:`Coach ${randomUUID().slice(0,8)}`,timezone:"UTC"}}));
  const get=(path:string)=>request.get(`/api/${path}${path.includes("?")?"&":"?"}club=${club}`);
  const post=(path:string,data:object)=>request.post(`/api/${path}?club=${club}`,{data});
  const {today}=await read<Dashboard>(get("dashboard"));
  return {club,athlete:actor!.id,today,get,post};
}

test("overlapping upgrades honor actual session versions and bound unlinked results to enrollment dates",async({request})=>{
  const {club,athlete,today,post}=await clubFor(request);
  const day=DateTime.fromISO(today,{zone:"UTC"});
  const before=(days:number)=>day.minus({days}).toISODate()!;
  const plan={title:"First block",start:before(14),weeks:4,weekdays:[1],exercises:[{kind:"strength",name:"Bench Press"}]};
  const first=await read<{id:string}>(post("publish",plan));
  const firstSessions=await read<{id:string;due:string}[]>(post("join-plan",{id:first.id}));
  const db=new pg.Client({connectionString:database});
  await db.connect();
  try{
    await db.query("update enrollments set created_at=$3 where athlete=$1 and plan_version=$2",[athlete,first.id,`${before(10)}T00:00:00Z`]);
    const retained=firstSessions.find(s=>s.due>today)!;
    await read(post("move",{id:retained.id,due:today,version:1,allowOverlap:true}));
    const {rows:[{plan:planId}]}=await db.query<{plan:string}>("select plan from plan_versions where id=$1",[first.id]);
    const replacement=await read<{id:string}>(post("publish",{...plan,plan:planId,expectedVersion:1,title:"Replacement block",start:before(7)}));
    await read(post("join-plan",{id:replacement.id,replaceFuture:true}));
    const {id:linkedWorkout}=await read<{id:string}>(post("start",{operation:randomUUID(),occurrence:retained.id,title:"Retained old session",units:"imperial"}));
    await db.query("update workouts set status='completed' where id=$1",[linkedWorkout]);
    const fact=async(at:string,value:number,workout?:string)=>(await db.query<{id:string}>(`insert into observations(club,athlete,metric,protocol,attempt,value,performed_at,visibility,source,workout)
      values($1,$2,'bench-press','estimated-v1','best',$3,$4,'private','manual',$5) returning id`,[club,athlete,value,at,workout??null])).rows[0].id;
    await fact(`${before(12)}T01:00:00Z`,50);
    const oldFirst=await fact(`${before(8)}T01:00:00Z`,100);
    await fact(`${before(1)}T01:00:00Z`,105);
    const oldLast=await fact(`${today}T00:03:00Z`,110,linkedWorkout);
    const newFirst=await fact(`${today}T00:01:00Z`,200),newLast=await fact(`${today}T00:02:00Z`,250);
    const answer=await read<AskView>(post("coaching-ask",{kind:"blocks",metric:"bench-press",from:before(14),to:today}));
    expect(answer.rows).toMatchObject([
      {name:"Replacement block",id:newLast,value:25,baseline:{id:newFirst}},
      {name:"First block",id:oldLast,value:10,baseline:{id:oldFirst}},
    ]);
  }finally{await db.end();}
});

test("Friday adherence credits a Thursday workout rescheduled and completed on Friday",async({request})=>{
  const {today,post}=await clubFor(request);
  const monday=DateTime.fromISO(today).startOf("week").minus({weeks:1});
  const thursday=monday.plus({days:3}).toISODate()!,friday=monday.plus({days:4}).toISODate()!;
  const {id}=await read<{id:string}>(post("publish",{title:"Thursday lift",start:thursday,weeks:1,weekdays:[4],exercises:[{kind:"strength",name:"Bench Press"}]}));
  const [{id:occurrence}]=await read<{id:string}[]>(post("join-plan",{id}));
  await read(post("move",{id:occurrence,due:friday,version:1}));
  await read(post("start",{operation:randomUUID(),occurrence,date:friday,title:"Friday lift",units:"imperial"}));
  const db=new pg.Client({connectionString:database});
  await db.connect();
  try{
    const {rows:[workout]}=await db.query<{id:string}>(`update workouts set status='completed' where occurrence=$1 returning id`,[occurrence]);
    const fridayAnswer=await read<AskView>(post("coaching-ask",{kind:"friday",from:friday,to:friday}));
    expect(fridayAnswer.rows).toMatchObject([{name:friday,value:1,workout:workout.id}]);
    expect((await read<AskView>(post("coaching-ask",{kind:"friday",from:thursday,to:thursday}))).rows).toEqual([]);
  }finally{await db.end();}
});

test("old bulletins select the first event not yet ended at the report cutoff",async({request})=>{
  const {club,athlete,today,get,post}=await clubFor(request);
  const day=DateTime.fromISO(today,{zone:"UTC"}),week=day.startOf("week").minus({weeks:3}).toISODate()!;
  const cutoff=DateTime.fromISO(week).plus({weeks:1});
  const ended=cutoff.minus({days:1}).toISODate()!,ongoing=cutoff.minus({days:2}).toISODate()!,next=day.plus({days:2}).toISODate()!;
  const db=new pg.Client({connectionString:database});
  await db.connect();
  try{
    await db.query(`insert into club_events(club,author,name,kind,starts,ends,rules) values
      ($1,$2,'Already finished','challenge',$3::date-7,$3,'{}'),
      ($1,$2,'Still active at the cutoff','challenge',$4,$4::date+4,'{}'),
      ($1,$2,'Later club event','challenge',$5,$5,'{}')`,[club,athlete,ended,ongoing,next]);
    await read(post("coaching-publish",{week}));
    expect((await read<CoachingView>(get(`coaching?week=${week}`))).bulletin?.upcoming).toEqual({name:"Still active at the cutoff",date:ongoing});
  }finally{await db.end();}
});

test("a limited plan shows lower effort targets from preview through workout logging",async({page})=>{
  const {club,today,get,post}=await clubFor(page.request);
  const monday=DateTime.fromISO(today).startOf("week").plus({weeks:1}).toISODate()!;
  const nav=page.getByRole("navigation",{name:"Primary",exact:true});
  await page.goto(`/home/club/${club}`);
  await nav.getByRole("link",{name:"Coaching",exact:true}).click();
  await page.getByLabel("Optional limitations").fill("Keep the effort light");
  await page.locator('input[name="start"]').fill(monday);
  await page.getByRole("button",{name:"Build editable preview"}).click();
  await expect(page.getByText("Target RPE 4/10",{exact:false}).first()).toBeVisible();
  await expect(page.getByText("Target RPE 3/10",{exact:false}).first()).toBeVisible();
  await page.getByRole("checkbox",{name:"I reviewed these sessions and approve scheduling them."}).check();
  await page.getByRole("button",{name:"Approve and add to calendar"}).click();
  await expect(page.getByText("Plan added to",{exact:false})).toBeVisible();
  const {occurrences}=await read<Dashboard>(get("dashboard"));
  expect(occurrences.map(o=>o.prescription?.exercises[0].effort)).toEqual([4,3,4,3]);
  await nav.getByRole("link",{name:"Calendar",exact:true}).click();
  await page.getByRole("button",{name:"Next week"}).click();
  await page.getByRole("button",{name:"Aerobic base"}).first().click();
  await expect(page.getByText("Target RPE 3/10",{exact:false})).toBeVisible();
  await page.getByRole("button",{name:"Start workout"}).click();
  await expect(page.getByText("Target RPE 3/10",{exact:true})).toBeVisible();
  const id=new URL(page.url()).pathname.split("/")[3];
  const workout=await read<FullWorkout>(get(`workout?id=${id}`));
  expect(workout.draft.rows[0].targetEffort).toBe(3);
  expect(workout.draft.rows[0].effort).toBeUndefined();
  await read(post("discard",{id}));
});

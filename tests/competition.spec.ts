import { expect,test,type APIRequestContext,type APIResponse } from "@playwright/test";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import pg from "pg";
import { defaultAnchors } from "../lib/competition";
import type { CompetitionView } from "../lib/server/competition";
import type { Bootstrap,Dashboard,FullWorkout } from "../lib/view";

async function read<T>(response:Promise<APIResponse>):Promise<T>{
  const result=await response;
  expect(result.ok(),`${result.status()} ${await result.text()}`).toBe(true);
  return result.json() as Promise<T>;
}

test("M2.1: committed-session adherence, provisional cards, locked rules and final snapshots",async({page,playwright,baseURL})=>{
  const owner=page.request,member=await playwright.request.newContext({baseURL});
  const db=new pg.Client({connectionString:process.env.DATABASE_URL??"postgresql://iron:iron_local@127.0.0.1:54328/iron_society"});
  await db.connect();
  try{
    await read(owner.post("/api/demo-login",{data:{email:"alex@iron.example"}}));
    await read(member.post("/api/demo-login",{data:{email:"bea@iron.example"}}));
    const athlete=(await read<Bootstrap>(member.get("/api/bootstrap"))).actor!.id;
    const {id:club}=await read<{id:string}>(owner.post("/api/create-club",{data:{name:`Championship ${randomUUID().slice(0,8)}`,timezone:"America/Los_Angeles"}}));
    const post=(actor:APIRequestContext,path:string,data:object)=>actor.post(`/api/${path}?club=${club}`,{data});
    const invite=await read<{path:string}>(post(owner,"invite",{}));
    await read(member.post("/api/accept-invite",{data:{token:invite.path.split("/").at(-1)}}));
    const today=(await read<Dashboard>(owner.get(`/api/dashboard?club=${club}`))).today;
    const monday=DateTime.fromISO(today).startOf("week");
    const next=monday.plus({weeks:1}).toISODate()!;
    const start=monday.minus({weeks:14});
    const first=start.toISODate()!;
    const end=start.plus({weeks:12}).toISODate()!;
    const baseline=start.minus({days:7}).toISODate()!;
    const testResult=(value:number,date:string,metric="bench-press",visibility="club")=>read<{id:string}>(post(member,"test",{metric,value,date,visibility,units:"imperial"}));
    await testResult(200,baseline);
    const goalInput={title:"Season bench",metric:"bench-press",baseline:200,target:240,baseline_on:start.plus({weeks:1}).toISODate()!,
      deadline:null,horizon:"season",visibility:"club",units:"imperial"};
    const {id:goal,version}=await read<{id:string;version:number}>(post(member,"goal",goalInput));
    const rules={anchors:defaultAnchors,tests:["bench-press","5k","sit-and-reach"],events:[{name:"Opening challenge",due:next}],target:10};
    const input={name:"Twelve-week championship",starts:next,rules};
    const {id}=await read<{id:string}>(post(owner,"season",input));
    const change=(operation:string,fields:object={},actor=owner)=>post(actor,"season-action",{id,operation,...fields});
    const view=(actor=owner)=>read<CompetitionView>(actor.get(`/api/competition?club=${club}&season=${id}`));
    expect((await member.get(`/api/competition?club=${club}&season=${id}`)).status()).toBe(404);
    expect((await change("open",{},member)).status()).toBe(404);
    await read(change("open"));
    expect((await post(owner,"season",{...input,id,rules:{...rules,target:12}})).status()).toBe(409);
    await read(change("enroll",{goals:[goal],weeks:[next]},member));
    await read(change("lock"));

    const exercises=[{name:"Deadlift",kind:"strength",sets:1,reps:5,load:100,rest:0}];
    const finish=async(date:string,occurrence?:string,work=exercises)=>{
      const {id:workout}=await read<{id:string}>(post(member,"start",{operation:randomUUID(),date,occurrence,title:"Extra training",units:"imperial",exercises:work}));
      const fresh=await read<FullWorkout>(member.get(`/api/workout?club=${club}&id=${workout}`));
      await read(post(member,"finish",{id:workout,version:fresh.version,operation:randomUUID(),visibility:"club",
        draft:{...fresh.draft,rows:fresh.draft.rows.map(row=>({...row,done:true}))}}));
      return workout;
    };
    const thisWeek=monday.toISODate()!;
    await db.query("update seasons set starts_on=$2 where id=$1",[id,thisWeek]);
    await db.query("update season_entries set weeks=array[$2::date] where season=$1",[id,thisWeek]);
    const swap={title:"Updated committed prescription",start:thisWeek,weeks:1,weekdays:[DateTime.fromISO(today).weekday],exercises};
    const tag=async(name:string)=>{
      await read(post(owner,"place-workout",{due:today,source:{name,exercises},partners:[athlete]}));
      const item=(await read<Dashboard>(member.get(`/api/dashboard?club=${club}`))).occurrences.find(o=>o.mine&&o.title===name)!;
      await db.query("update occurrences set committed_at=$2 where id=$1",[item.id,monday.minus({days:1}).toJSDate()]);
      return item;
    };
    const declined=await tag("Unrequested workout");
    expect((await view()).board[0].attendance).toEqual({completed:0,eligible:0,percent:null});
    await read(post(member,"rsvp",{id:declined.partners!.id,attending:false}));
    expect((await view()).board[0].attendance).toEqual({completed:0,eligible:0,percent:null});
    const originalWeekday=Math.min(swap.weekdays[0]+1,7);
    const moved=originalWeekday!==swap.weekdays[0];
    const {id:v1}=await read<{id:string}>(post(owner,"publish",{...swap,weekdays:[originalWeekday]}));
    const [frozen]=await read<{id:string}[]>(post(member,"join-plan",{id:v1}));
    await db.query("update occurrences set committed_at=$2 where id=$1",[frozen.id,monday.minus({days:1}).toJSDate()]);
    expect((await view()).board[0].attendance).toEqual(moved?{completed:0,eligible:0,percent:null}:{completed:0,eligible:1,percent:0});
    const planId=(await read<Dashboard>(owner.get(`/api/dashboard?club=${club}`))).plans.find(p=>p.id===v1)!.plan;
    const {id:v2}=await read<{id:string}>(post(owner,"publish",{...swap,plan:planId,expectedVersion:1,exercises:[{...exercises[0],reps:6}]}));
    const [updated]=await read<{id:string;due:string;prescription:{exercises:{reps:number}[]}}[]>(post(member,"join-plan",{id:v2,replaceFuture:true}));
    expect(updated).toMatchObject({id:frozen.id,due:today,prescription:{exercises:[{reps:6}]}});
    const schedule=await read<Dashboard>(member.get(`/api/dashboard?club=${club}`));
    expect(schedule.occurrences.filter(o=>o.mine).map(o=>o.due)).toEqual([today]);
    await finish(today,updated.id);
    expect((await view()).board[0].attendance).toEqual({completed:1,eligible:1,percent:100});
    const accepted=await tag("Shared workout completed");
    await finish(today,accepted.id);
    expect((await view()).board[0].attendance).toEqual({completed:2,eligible:2,percent:100});
    await read(post(owner,"place-workout",{due:today,source:{name:"Late partner workout",exercises},partners:[athlete]}));
    const late=(await read<Dashboard>(member.get(`/api/dashboard?club=${club}`))).occurrences.find(o=>o.mine&&o.title==="Late partner workout")!;
    const cutoff=DateTime.fromISO(thisWeek,{zone:"America/Los_Angeles"});
    await db.query("update occurrences set committed_at=$2 where id=$1",[late.id,cutoff.plus({minutes:1}).toJSDate()]);
    await finish(today,late.id);
    expect((await view()).board[0].attendance).toEqual({completed:2,eligible:2,percent:100});

    // Move the enrolled fixture to a past season without waiting twelve real weeks.
    await db.query("update seasons set starts_on=$2,ends_on=$3,rules=jsonb_set(rules,'{events,0,due}',to_jsonb($4::text)) where id=$1",[id,first,end,first]);
    await db.query("update season_entries set weeks=array[$2::date] where season=$1",[id,first]);
    await testResult(205,start.minus({days:1}).toISODate()!);
    const negative=await testResult(-3,baseline,"sit-and-reach");
    const zero=await testResult(0,baseline,"sit-and-reach");
    expect((await change("enroll",{goals:[goal],weeks:[first]},member)).status()).toBe(409);
    expect((await view()).season).toMatchObject({state:"locked",rules:{target:10,version:"iron-competition-1"}});

    const {id:plan}=await read<{id:string}>(post(owner,"publish",{title:"Four committed sessions",start:first,weeks:1,weekdays:[1,2,3,4],exercises}));
    const sessions=await read<{id:string;due:string}[]>(post(member,"join-plan",{id:plan}));
    await db.query("update occurrences set committed_at=$2 where plan_version=$1",[plan,start.minus({days:1}).toJSDate()]);
    for(const session of sessions.slice(0,3))await finish(session.due,session.id);
    await finish(first);
    const benchmark=await finish(first,undefined,[{...exercises[0],name:"Bench press",load:216,reps:1}]);
    await testResult(208,goalInput.baseline_on);
    await testResult(2000,first,"5k");
    await testResult(1900,start.plus({weeks:1}).toISODate()!,"5k");
    await testResult(-1,first,"sit-and-reach");
    await testResult(200,today);
    await testResult(-5,today,"sit-and-reach","private");
    const live=await view();
    expect(live.board[0].attendance).toEqual({completed:3,eligible:4,percent:75});
    expect(live.board[0].scores.challenges).toBe(0);
    expect(live.board[0].scores.improvement).toBeCloseTo((1000*11/205+50+0)/3);
    await db.query("update observations set visibility='private' where id=$1",[negative.id]);
    expect((await view()).board[0].scores.improvement).toBeCloseTo((1000*11/205+50+0)/3);
    await db.query("update observations set visibility='club' where id=$1",[negative.id]);
    expect(live.board[0].scores.goals).toBeCloseTo(20);
    expect(live.cards.find(card=>card.id===athlete)).toMatchObject({complete:false,coverage:1,rank:null});
    expect((await view(member)).personal.coverage).toBe(2);
    await read(change("exempt",{occurrence:sessions[3].id,on:true}));
    expect((await view()).board[0].attendance).toEqual({completed:3,eligible:3,percent:100});
    await read(change("event",{athlete,event:"Opening challenge",score:100}));

    await read(change("review"));
    expect((await change("finalize")).status()).toBe(409);
    await db.query("update seasons set review_at=now()-interval '73 hours' where id=$1",[id]);
    await read(change("finalize"));
    const final=await view();
    const {rows:[snapshot]}=await db.query("select standings from season_snapshots where season=$1 and revision=1",[id]);
    expect(snapshot.standings[0].evidence.observations).toContain(zero.id);
    expect(snapshot.standings[0].evidence.observations).not.toContain(negative.id);
    expect(final.season).toMatchObject({state:"final",revision:1});
    expect(final.revisions.map(row=>row.revision)).toEqual([1]);
    expect(final.board[0]).toMatchObject({rank:1,provisional:false,scores:{adherence:100,challenges:100}});
    const finished=await read<FullWorkout>(member.get(`/api/workout?club=${club}&id=${benchmark}`));
    await read(post(member,"edit",{id:benchmark,version:finished.version,operation:randomUUID(),visibility:"club",
      title:finished.title,draft:{...finished.draft,note:"Note added after finalization"}}));
    expect((await view()).board).toEqual(final.board);
    await testResult(234,first);
    expect((await view()).board).toEqual(final.board);
    expect((await change("event",{athlete,event:"Opening challenge",score:95})).status()).toBe(409);
    await read(change("event",{athlete,event:"Opening challenge",score:95,reason:"Corrected challenge record"}));
    expect((await view()).revisions.map(row=>row.revision)).toEqual([2,1]);

    await page.goto(`/home/club/${club}`);
    await page.getByRole("navigation",{name:"Primary",exact:true}).getByRole("link",{name:"Compete",exact:true}).click();
    await expect(page.getByText("Champion",{exact:true})).toBeVisible();
    await page.getByRole("button",{name:"Player cards",exact:true}).click();
    await page.getByRole("combobox",{name:"Player card",exact:true}).selectOption(athlete);
    await expect(page.getByText(/Provisional · 1\/7 attributes/)).toBeVisible();
    await expect(page.getByRole("img",{name:/Attribute radar/})).toBeVisible();
    await read(post(member,"goal",{...goalInput,id:goal,version,visibility:"private"}));
    expect((await view()).board).toEqual([]);
  }finally{
    await db.end();
    await member.dispose();
  }
});

test("Thursday plan upgrades move a frozen session to Friday but keep unreplaced commitments in adherence",async({playwright})=>{
  const database=process.env.DATABASE_URL??"postgresql://iron:iron_local@127.0.0.1:54328/iron_society";
  const db=new pg.Client({connectionString:database});
  const server=spawn(process.execPath,[require.resolve("next/dist/bin/next"),"start","--hostname","127.0.0.1","--port","0"],{
    env:{...process.env,DATABASE_URL:database,IRON_DEMO:"1",IRON_CLOCK:"2026-12-17T20:00:00Z"},stdio:["ignore","pipe","pipe"],
  });
  const contexts:APIRequestContext[]=[];
  try{
    const baseURL=await new Promise<string>((resolve,reject)=>{
      let output="";
      server.stdout.on("data",chunk=>{
        output+=chunk;
        const url=output.match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)/)?.[1];
        if(url&&output.includes("Ready in"))resolve(url);
      });
      server.stderr.on("data",chunk=>{output+=chunk;});
      server.once("error",reject);
      server.once("exit",code=>reject(new Error(`Fixed-clock preview exited (${code}): ${output}`)));
    });
    await db.connect();
    const actor=async(email:string)=>{
      const context=await playwright.request.newContext({baseURL});
      contexts.push(context);
      await read(context.post("/api/demo-login",{data:{email}}));
      return context;
    };
    const owner=await actor("alex@iron.example"),member=await actor("bea@iron.example");
    const {id:club}=await read<{id:string}>(owner.post("/api/create-club",{data:{name:`Plan swap ${randomUUID().slice(0,8)}`,timezone:"America/Los_Angeles"}}));
    const post=(actor:APIRequestContext,path:string,data:object)=>actor.post(`/api/${path}?club=${club}`,{data});
    const invite=await read<{path:string}>(post(owner,"invite",{}));
    await read(member.post("/api/accept-invite",{data:{token:invite.path.split("/").at(-1)}}));
    const [monday,wednesday,thursday,friday]=["2026-12-14","2026-12-16","2026-12-17","2026-12-18"];
    const schedule=()=>read<Dashboard>(member.get(`/api/dashboard?club=${club}&start=${monday}&end=${friday}`));
    expect((await schedule()).today).toBe(thursday);

    const {id:goal}=await read<{id:string}>(post(member,"goal",{title:"Bench goal",metric:"bench-press",baseline:100,target:120,
      baseline_on:monday,deadline:null,horizon:"season",visibility:"club",units:"imperial"}));
    const {id:season}=await read<{id:string}>(post(owner,"season",{name:"Frozen week",starts:"2026-12-21",rules:{
      anchors:defaultAnchors,tests:["bench-press"],events:[{name:"Opening challenge",due:"2026-12-21"}],target:10,
    }}));
    const action=(actor:APIRequestContext,operation:string,fields:object={})=>read(post(actor,"season-action",{id:season,operation,...fields}));
    await action(owner,"open");
    await action(member,"enroll",{goals:[goal],weeks:["2026-12-21"]});
    await action(owner,"lock");
    await db.query("update seasons set starts_on=$2 where id=$1",[season,monday]);
    await db.query("update season_entries set weeks=array[$2::date] where season=$1",[season,monday]);

    const plan=async(title:string,weekdays:number[],newDays:number[],beforeUpgrade?:(sessions:{id:string;due:string}[])=>Promise<void>)=>{
      const input={title,start:monday,weeks:1,weekdays,exercises:[{name:"Deadlift",kind:"strength",sets:1,reps:5,load:100,rest:0}]};
      const {id:original}=await read<{id:string}>(post(owner,"publish",input));
      const sessions=await read<{id:string;due:string}[]>(post(member,"join-plan",{id:original}));
      await db.query("update occurrences set committed_at='2026-12-13T20:00:00Z' where plan_version=$1",[original]);
      if(beforeUpgrade)await beforeUpgrade(sessions);
      const parent=(await schedule()).plans.find(p=>p.id===original)!.plan;
      const {id:replacement}=await read<{id:string}>(post(owner,"publish",{...input,plan:parent,expectedVersion:1,weekdays:newDays}));
      return read<{id:string;due:string}[]>(post(member,"join-plan",{id:replacement,replaceFuture:true}));
    };
    const moved=await plan("Thursday to Friday",[4],[5],async sessions=>{expect(sessions.map(s=>s.due)).toEqual([thursday]);});
    expect(moved.map(s=>s.due)).toEqual([friday]);
    expect((await schedule()).occurrences.filter(o=>o.mine).map(o=>o.due)).toEqual([friday]);

    let dropped="";
    await plan("Drop Thursday",[3,4],[3],async sessions=>{
      expect(sessions.map(s=>s.due)).toEqual([wednesday,thursday]);
      dropped=sessions[1].id;
      const {id}=await read<{id:string}>(post(member,"start",{operation:randomUUID(),date:wednesday,occurrence:sessions[0].id,title:"Retained session",units:"imperial"}));
      const workout=await read<FullWorkout>(member.get(`/api/workout?club=${club}&id=${id}`));
      await read(post(member,"finish",{id,version:workout.version,operation:randomUUID(),visibility:"club",
        draft:{...workout.draft,rows:workout.draft.rows.map(row=>({...row,done:true}))}}));
    });
    expect((await schedule()).occurrences.filter(o=>o.mine).map(o=>o.due)).toEqual([wednesday,friday]);
    expect((await post(member,"start",{operation:randomUUID(),date:thursday,occurrence:dropped,title:"Dropped session",units:"imperial"})).status()).toBe(404);
    const view=await read<CompetitionView>(owner.get(`/api/competition?club=${club}&season=${season}`));
    expect(view.board[0].attendance).toEqual({completed:1,eligible:2,percent:50});

    const {id:template}=await read<{id:string}>(post(owner,"template",{name:"Group strength",visibility:"club",
      exercises:[{name:"Deadlift",kind:"strength",sets:1,reps:5,load:100,rest:0}]}));
    const {id:meetup}=await read<{id:string}>(post(owner,"meetup",{title:"Late group RSVP",due:thursday,workout:{kind:"template",id:template}}));
    const reply=(attending:boolean)=>read(post(member,"rsvp",{id:meetup,attending}));
    await reply(true);
    const groupSession=(await schedule()).occurrences.find(o=>o.mine&&o.title==="Late group RSVP")!;
    await reply(false);
    await db.query("update occurrences set committed_at='2026-12-12T20:00:00Z',superseded_at='2026-12-13T20:00:00Z' where id=$1",[groupSession.id]);
    await reply(true);
    expect((await schedule()).occurrences.filter(o=>o.mine&&o.title==="Late group RSVP").map(o=>o.id)).toEqual([groupSession.id]);
    expect((await read<CompetitionView>(owner.get(`/api/competition?club=${club}&season=${season}`))).board[0].attendance)
      .toEqual({completed:1,eligible:2,percent:50});

    const place=async(name:string,due:string)=>read<{id:string}>(post(member,"place-workout",{due,
      source:{name,exercises:[{name:"Deadlift",kind:"strength",sets:1,reps:5,load:100,rest:0}]}}));
    const late=await place("Added after Monday",thursday);
    const locked=await place("Placed before Monday",thursday);
    await db.query("update occurrences set committed_at='2026-12-13T20:00:00Z' where id=$1",[locked.id]);
    const attendance=async()=>(await read<CompetitionView>(owner.get(`/api/competition?club=${club}&season=${season}`))).board[0].attendance;
    expect(await attendance()).toEqual({completed:1,eligible:3,percent:100/3});
    const nextMonday="2026-12-21";
    const movedIntoWeek=await place("Moved in after Monday",nextMonday);
    const oldCommitment="2026-12-13T20:00:00.000Z";
    await db.query("update occurrences set committed_at=$2 where id=$1",[movedIntoWeek.id,oldCommitment]);
    const committedAt=async()=>(await db.query<{committed_at:Date}>("select committed_at from occurrences where id=$1",[movedIntoWeek.id])).rows[0].committed_at.toISOString();
    await read(post(member,"move",{id:movedIntoWeek.id,due:"2026-12-22",version:1}));
    expect(await committedAt()).toBe(oldCommitment);
    await read(post(member,"move",{id:movedIntoWeek.id,due:thursday,version:2,allowOverlap:true}));
    expect(await committedAt()).toBe("2026-12-17T20:00:00.000Z");
    expect(await attendance()).toEqual({completed:1,eligible:3,percent:100/3});
    await read(post(member,"move",{id:late.id,due:nextMonday,version:1}));
    await read(post(member,"move",{id:locked.id,due:nextMonday,version:1,allowOverlap:true}));
    const next=await read<Dashboard>(member.get(`/api/dashboard?club=${club}&start=${nextMonday}&end=${nextMonday}`));
    expect(next.occurrences.find(o=>o.id===late.id)).toMatchObject({original_due:nextMonday,due:nextMonday});
    expect(next.occurrences.find(o=>o.id===locked.id)).toMatchObject({original_due:thursday,due:nextMonday});
    await read(post(member,"remove-placement",{id:locked.id,version:2}));
    expect(await attendance()).toEqual({completed:1,eligible:3,percent:100/3});
  }finally{
    server.kill();
    await Promise.all([...contexts.map(context=>context.dispose()),db.end()]);
  }
});

import { expect,test,type APIRequestContext,type APIResponse } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import pg from "pg";
import type { TraditionsView } from "../lib/server/traditions";
import type { Bootstrap,Dashboard,FullWorkout } from "../lib/view";

async function read<T>(pending:Promise<APIResponse>):Promise<T>{
  const response=await pending;
  expect(response.ok(),`${response.status()} ${await response.text()}`).toBe(true);
  return response.json() as Promise<T>;
}

test("M3.1 and M3.2: matchups, combine decisions, route credit, trophy history and share privacy",async({page,playwright,baseURL})=>{
  const clients:APIRequestContext[]=[];
  const db=new pg.Client({connectionString:process.env.DATABASE_URL??"postgresql://iron:iron_local@127.0.0.1:54328/iron_society"});
  await db.connect();
  try{
    const owner=page.request;
    const login=async(context:APIRequestContext,key:string)=>{
      await read(context.post("/api/demo-login",{data:{email:`${key}@iron.example`}}));
      return (await read<Bootstrap>(context.get("/api/bootstrap"))).actor!;
    };
    const alex=await login(owner,"alex");
    const {id:club}=await read<{id:string}>(owner.post("/api/create-club",{data:{name:`Rivalries ${randomUUID().slice(0,8)}`,timezone:"America/Los_Angeles"}}));
    const post=(context:APIRequestContext,path:string,data:object)=>context.post(`/api/${path}?club=${club}`,{data});
    const actors=[{context:owner,id:alex.id,name:alex.name}];
    for(const key of ["bea","cal","dani","eli"]){
      const context=await playwright.request.newContext({baseURL});clients.push(context);
      const actor=await login(context,key);
      const invite=await read<{path:string}>(post(owner,"invite",{}));
      await read(context.post("/api/accept-invite",{data:{token:invite.path.split("/").at(-1)}}));
      actors.push({context,id:actor.id,name:actor.name});
    }
    const bea=actors[1],cal=actors[2];
    const today=(await read<Dashboard>(owner.get(`/api/dashboard?club=${club}`))).today;
    const action=(context:APIRequestContext,id:string,op:string,fields={})=>post(context,"club-event-action",{id,op,...fields});
    const view=(context=owner)=>read<TraditionsView>(context.get(`/api/traditions?club=${club}`));
    const event=async(id:string,context=owner)=>(await view(context)).events.find(e=>e.id===id)!;
    const monday=DateTime.fromISO(today).startOf("week").plus({weeks:1});
    const {id:rotation}=await read<{id:string}>(post(owner,"club-event",{name:"Five-way rotation",starts:monday.toISODate(),
      ends:monday.plus({weeks:5}).minus({days:1}).toISODate(),rules:{kind:"matchups",participants:actors.map(a=>a.id)}}));
    for(const a of actors)await read(action(a.context,rotation,"enter"));
    const {matches}=await event(rotation);
    expect(matches).toHaveLength(5);
    for(const a of actors){
      const opponents=matches.flatMap(r=>r.pairs.filter(p=>p.left===a.name||p.right===a.name).map(p=>p.left===a.name?p.right:p.left));
      expect(opponents.filter(p=>p===null)).toHaveLength(1);
      expect(new Set(opponents.filter(Boolean)).size).toBe(4);
    }

    const closedMonday=DateTime.fromISO(today).startOf("week").minus({weeks:2});
    const due=closedMonday.plus({days:3}).toISODate()!;
    const nextWeek=closedMonday.plus({weeks:1}).toISODate()!;
    const {id:closedRotation}=await read<{id:string}>(post(owner,"club-event",{name:"Closed attendance round",starts:monday.toISODate(),
      ends:monday.plus({days:6}).toISODate(),rules:{kind:"matchups",participants:[bea.id,cal.id]}}));
    for(const a of [bea,cal])await read(action(a.context,closedRotation,"enter"));
    await db.query("update club_events set starts=$2,ends=$3 where id=$1",[closedRotation,closedMonday.toISODate(),closedMonday.plus({days:6}).toISODate()]);
    for(const a of [bea,cal]){
      const {rows:[occurrence]}=await db.query(`insert into occurrences(club,athlete,title,original_due,due,prescription,committed_at)
        values($1,$2,'Thursday session',$3,$3,'{}',($3::date-7)::timestamp at time zone 'America/Los_Angeles') returning id`,[club,a.id,due]);
      await db.query(`insert into workouts(club,athlete,occurrence,title,status,performed_at,local_date,timezone,finished_at,visibility,draft)
        values($1,$2,$3,'Thursday session','completed',$4::date::timestamp+interval '20 hours',$4,'America/Los_Angeles',
        $5::date::timestamp+interval '20 hours','club','{}')`,[club,a.id,occurrence.id,due,a===bea?nextWeek:due]);
    }
    expect((await event(closedRotation)).matches[0].pairs).toMatchObject([{left:bea.name,right:cal.name,status:"Right wins"}]);
    expect((await event(closedRotation)).rivalry).toEqual(expect.arrayContaining([
      expect.objectContaining({athlete:bea.id,streak:"1L"}),expect.objectContaining({athlete:cal.id,streak:"1W"}),
    ]));
    const rematch={round:1,a:bea.id,b:cal.id};
    expect((await action(bea.context,closedRotation,"rematch",rematch)).status()).toBe(403);
    const {id:rematchId}=await read<{id:string}>(action(owner,closedRotation,"rematch",rematch));
    expect(await read(action(owner,closedRotation,"rematch",rematch))).toEqual({id:rematchId});
    expect(await event(rematchId)).toMatchObject({starts:monday.toISODate(),matches:[{event:"Adherence",pairs:[{a:bea.id,b:cal.id,status:"Upcoming"}]}]});

    const {id:offlineRotation}=await read<{id:string}>(post(owner,"club-event",{name:"Offline attendance round",starts:monday.toISODate(),
      ends:monday.plus({days:6}).toISODate(),rules:{kind:"matchups",participants:[alex.id,cal.id]}}));
    for(const a of [actors[0],cal])await read(action(a.context,offlineRotation,"enter"));
    await db.query("update club_events set starts=$2,ends=$3 where id=$1",[offlineRotation,closedMonday.toISODate(),closedMonday.plus({days:6}).toISODate()]);
    const exercises=[{name:"Bench press",kind:"strength",sets:1,reps:5,load:135,rest:0}];
    const {rows:[offlineOccurrence]}=await db.query(`insert into occurrences(club,athlete,title,original_due,due,prescription,committed_at)
      values($1,$2,'Offline Thursday session',$3,$3,$4,($3::date-7)::timestamp at time zone 'America/Los_Angeles') returning id`,
      [club,alex.id,due,{exercises,units:"imperial"}]);
    const {id:offlineWorkout}=await read<{id:string}>(post(owner,"start",{operation:randomUUID(),occurrence:offlineOccurrence.id,
      date:due,title:"Offline Thursday session",units:"imperial"}));
    await db.query("update workouts set started_at=performed_at where id=$1",[offlineWorkout]);
    const closedPair=async()=>(await event(offlineRotation)).matches[0].pairs[0];
    expect(await closedPair()).toMatchObject({left:alex.name,right:cal.name,status:"Right wins"});
    await page.goto(`/train/session/${offlineWorkout}`);
    await expect(page.getByText("Offline logging ready",{exact:true})).toBeVisible();
    const confirmed=DateTime.fromISO(due,{zone:"America/Los_Angeles"}).set({hour:13}).toJSDate();
    await page.clock.setFixedTime(confirmed);
    const context=page.context();
    await context.setOffline(true);
    await page.getByRole("button",{name:"Complete set 1",exact:true}).click();
    await page.getByRole("button",{name:"Finish workout",exact:true}).click();
    await page.getByLabel("Workout visibility").selectOption("club");
    await page.getByRole("button",{name:"Confirm Finish"}).click();
    await expect(page.getByRole("heading",{name:"Finish queued"})).toBeVisible();
    await page.clock.setFixedTime(new Date());
    const synced=page.waitForResponse(response=>new URL(response.url()).pathname==="/api/finish"&&response.ok());
    await context.setOffline(false);
    expect((await (await synced).json()).finished_at).toBe(confirmed.toISOString());
    await expect(page.getByRole("heading",{name:"Session summary"})).toBeVisible();
    expect(await closedPair()).toMatchObject({status:"Draw"});

    const {id:futureWorkout}=await read<{id:string}>(post(owner,"start",{operation:randomUUID(),title:"Future finish clamp",
      units:"imperial",exercises}));
    const futureDraft=(await read<FullWorkout>(owner.get(`/api/workout?club=${club}&id=${futureWorkout}`)));
    const future=await read<{finished_at:string}>(post(owner,"finish",{id:futureWorkout,version:futureDraft.version,operation:randomUUID(),visibility:"private",
      draft:{...futureDraft.draft,rows:futureDraft.draft.rows.map(row=>({...row,done:true}))},finishedAt:"2099-01-01T00:00:00.000Z"}));
    expect(Date.parse(future.finished_at)).toBeLessThanOrEqual(Date.now());
    expect(futureDraft.started_at).not.toBeNull();
    expect(Date.parse(future.finished_at)).toBeGreaterThanOrEqual(Date.parse(futureDraft.started_at!));

    const {id:threshold}=await read<{id:string}>(post(owner,"club-event",{name:"Exact bench threshold",starts:today,ends:today,
      rules:{kind:"challenge",format:"solo",participants:[bea.id],measure:{mode:"conditions",
        conditions:[{metric:"bench-press",protocol:"tested-v1",target:225}]}}}));
    await read(action(bea.context,threshold,"enter"));
    await read(post(bea.context,"test",{metric:"bench-press",value:224.99,date:today,visibility:"club",units:"imperial",mode:"tested"}));
    expect((await event(threshold)).standings).toMatchObject([{athlete:bea.id,score:0}]);
    await read(post(bea.context,"test",{metric:"bench-press",value:225,date:today,visibility:"club",units:"imperial",mode:"tested"}));
    expect((await event(threshold)).standings).toMatchObject([{athlete:bea.id,score:100}]);

    const rankedEntrants=[bea,cal,actors[3]];
    const {id:rankedRow}=await read<{id:string}>(post(owner,"club-event",{name:"Ranked row",starts:today,ends:today,
      rules:{kind:"challenge",format:"head-to-head",participants:rankedEntrants.map(a=>a.id),measure:{mode:"best",metric:"2k-row",protocol:"ergometer-v1"}}}));
    for(const a of rankedEntrants)await read(action(a.context,rankedRow,"enter"));
    for(const [a,time] of [[bea,420],[cal,430]] as const)
      await read(post(a.context,"test",{metric:"2k-row",value:time,date:today,visibility:"club",units:"imperial"}));
    expect((await event(rankedRow)).standings.map(p=>[p.athlete,p.rank,p.score])).toEqual([
      [bea.id,1,100],[cal.id,2,50],[actors[3].id,null,0],
    ]);

    const saturday=monday.plus({days:5});
    const {id:combine}=await read<{id:string}>(post(owner,"club-event",{name:"Foundry combine test",starts:saturday.toISODate(),
      ends:saturday.plus({days:1}).toISODate(),rules:{kind:"combine",participants:[bea.id,cal.id],judges:[],alternatives:true,
        disciplines:[{name:"Mile",protocol:"measured-outdoor-v1",direction:-1,day:0,heat:"09:00",attempts:2,rest:15}]}}));
    for(const a of [bea,cal])await read(action(a.context,combine,"enter"));
    await db.query("update club_events set starts=$2,ends=$2 where id=$1",[combine,today]);
    const attempt={operation:randomUUID(),athlete:bea.id,discipline:"Mile",value:410};
    const invalid=await action(owner,combine,"attempt",{...attempt,operation:randomUUID(),value:0});
    expect(invalid.status()).toBe(400);
    expect(await invalid.json()).toMatchObject({error:"Timed results must be positive."});
    await read(action(owner,combine,"attempt",attempt));
    await read(action(owner,combine,"attempt",attempt));
    const second={...attempt,operation:randomUUID(),athlete:cal.id,value:425};
    await read(action(owner,combine,"attempt",second));
    await read(action(cal.context,combine,"confirm",{attempt:second.operation}));
    await read(action(bea.context,combine,"dispute",{attempt:attempt.operation}));
    const before=await event(combine);
    expect(before.standings.find(p=>p.athlete===cal.id)).toMatchObject({rank:1,score:100});
    expect(before.standings.find(p=>p.athlete===bea.id)).toMatchObject({rank:null,score:null});
    expect((await action(cal.context,combine,"resolve",{attempt:attempt.operation,accept:true,reason:"Verified result"})).status()).toBe(403);
    const decision={attempt:attempt.operation,accept:true,reason:"Verified published protocol"};
    await read(action(owner,combine,"resolve",decision));
    const after=await event(combine);
    expect(after.standings.map(p=>[p.athlete,p.rank,p.score])).toEqual([[bea.id,1,100],[cal.id,2,0]]);
    expect((await action(owner,combine,"resolve",decision)).status()).toBe(409);
    expect((await event(combine)).standings).toEqual(after.standings);
    expect(after.attempts).toHaveLength(2);

    const {id:route}=await read<{id:string}>(post(owner,"club-event",{name:"Coast relay test",starts:today,ends:today,
      rules:{kind:"challenge",format:"cooperative",participants:[bea.id],measure:{mode:"distance",miles:5,from:"Foundry",to:"Coast",milestones:[1,3]}}}));
    await read(action(bea.context,route,"enter"));
    await read(post(bea.context,"test",{metric:"bench-press",value:100,date:DateTime.fromISO(today).minus({days:2}).toISODate(),visibility:"club",units:"imperial"}));
    const {id:workoutId}=await read<{id:string}>(post(bea.context,"start",{operation:randomUUID(),date:today,title:"Private details test",
      units:"imperial",exercises:[{name:"Bench press",kind:"strength",sets:1,reps:5,load:200,rest:0},{name:"Run",kind:"cardio",sets:1,reps:1,distance:2,seconds:1200,rest:0}]}));
    const workout=await read<FullWorkout>(bea.context.get(`/api/workout?club=${club}&id=${workoutId}`));
    const payload={id:workoutId,version:workout.version,operation:randomUUID(),visibility:"club",
      draft:{...workout.draft,note:"Never include this note in share output.",rows:workout.draft.rows.map(row=>({...row,done:true}))}};
    const complete=await read<{milestones:string[];version:number}>(post(bea.context,"finish",payload));
    expect(complete.milestones).toEqual(["bench-press"]);
    expect(await read(post(bea.context,"finish",payload))).toEqual(complete);
    expect(await event(route)).toMatchObject({totalMiles:2,contributions:[{athlete:bea.id,miles:2}],standings:[{score:40}]});

    const award=(athlete:string)=>post(owner,"club-event-action",{op:"award",kind:"belt",name:"Coast belt",athlete});
    await read(award(bea.id));await read(award(cal.id));
    expect((await view()).awards.map(a=>a.recipient)).toEqual([cal.name,bea.name]);
    const share={id:workoutId,title:false,distance:true,note:true};
    expect((await post(owner,"workout-share-card",share)).status()).toBe(404);
    expect(await read(post(bea.context,"workout-share-card",share))).toEqual({distance:2});
    await read(post(bea.context,"edit",{...payload,version:complete.version,operation:randomUUID(),title:workout.title,visibility:"private"}));
    expect((await event(route)).totalMiles).toBe(0);
    expect(await read(post(bea.context,"workout-share-card",share))).toEqual({distance:2});

    await page.goto(`/home/club/${club}`);
    await page.getByRole("navigation",{name:"Primary",exact:true}).getByRole("link",{name:"Compete",exact:true}).click();
    await page.getByRole("button",{name:"Traditions",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Coast relay test"})).toBeVisible();
    await expect(page.getByRole("heading",{name:"Trophy cabinet"})).toBeVisible();
    await page.emulateMedia({media:"print"});
    await page.evaluate(()=>{window.print=()=>{
      const printed=[...document.querySelectorAll<HTMLElement>(".printed-scorecard")].filter(e=>e.getClientRects().length);
      document.body.dataset.printedScorecard=printed.map(e=>e.textContent).join(" ");
      document.body.dataset.printSidebars=String(document.querySelector(".sidebar")?.getClientRects().length);
    };});
    await page.getByRole("button",{name:"Print scorecard",exact:true}).click();
    await expect(page.locator("body")).toHaveAttribute("data-printed-scorecard",/Foundry combine test.*Schedule and protocols.*Valid results by athlete.*Bea Santos.*410/s);
    await expect(page.locator("body")).toHaveAttribute("data-print-sidebars","0");
    await page.emulateMedia({media:"screen"});
  }finally{
    await db.end();
    await Promise.all(clients.map(context=>context.dispose()));
  }
});

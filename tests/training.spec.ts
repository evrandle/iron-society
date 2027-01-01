import { expect,test,type APIRequestContext,type APIResponse } from "@playwright/test";
import pg from "pg";
import { createHash,randomUUID } from "node:crypto";
import type { Bootstrap,Dashboard,FullWorkout,WorkoutHistory } from "../lib/view";
import { planEntryId,type Draft } from "../lib/training";
import { autoMapping,csvTemplate,parseCSV } from "../lib/csv";
import { DateTime } from "luxon";

const alex="alex@iron.example",bea="bea@iron.example",eli="eli@iron.example";
async function auth(client:APIRequestContext,email:string){
  await ok(client.post("/api/demo-login",{data:{email}}));
  return await ok<Bootstrap>(client.get("/api/bootstrap"));
}
async function ok<T=unknown>(response:Promise<APIResponse>):Promise<T>{
  const result=await response;
  expect(result.ok(),`${result.status()} ${await result.text()}`).toBe(true);
  return await result.json() as T;
}
const mutation=(caller:APIRequestContext,action:string,club:string,data:object)=>caller.post(`/api/${action}?club=${club}`,{data});
const state=(caller:APIRequestContext,club:string)=>ok<Dashboard>(caller.get(`/api/dashboard?club=${club}`));
const workout=(caller:APIRequestContext,club:string,id:string)=>ok<FullWorkout&{performed_at:string}>(caller.get(`/api/workout?club=${club}&id=${id}`));
async function newClub(caller:APIRequestContext){
  return (await ok<{id:string}>(caller.post("/api/create-club",{data:{name:`Test Club ${randomUUID().slice(0,8)}`,timezone:"America/Los_Angeles"}}))).id;
}
test("lifting partners can log separately, opt out, and receive unstarted edits",async({page,playwright,baseURL})=>{
  const extraHTTPHeaders={"X-Forwarded-For":"192.0.2.17"};
  await page.context().setExtraHTTPHeaders(extraHTTPHeaders);
  await page.setViewportSize({width:360,height:800});
  const owner=page.request;
  const host=(await auth(owner,alex)).actor!;
  const guest=await playwright.request.newContext({baseURL,extraHTTPHeaders});
  try{
    const athlete=(await auth(guest,bea)).actor!;
    const club=await newClub(owner);
    const send=(name:string,data:object)=>mutation(owner,name,club,data);
    const {path}=await ok<{path:string}>(send("invite",{}));
    await ok(guest.post("/api/accept-invite",{data:{token:path.split("/").at(-1)}}));
    const {today}=await state(owner,club);
    const title="Training together";
    const lift={name:"Bench press",kind:"strength",sets:1,reps:5,load:95,rest:60};
    await page.goto(`/home/club/${club}`);
    await page.getByRole("main").getByRole("link",{name:"Start workout",exact:true}).press("Enter");
    await page.getByLabel("Workout name").fill(title);
    const picker=page.getByRole("group",{name:"Lifting with"});
    await picker.getByRole("checkbox",{name:athlete.name}).press("Space");
    await expect(picker.getByRole("checkbox",{name:athlete.name})).toBeChecked();
    await page.getByLabel("Fixed load (lb)").fill("95");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await page.getByRole("button",{name:"Place on calendar",exact:true}).press("Enter");
    const chip=page.locator(".mobile-agenda").getByRole("button",{name:title,exact:true});
    await expect(chip).toBeVisible();
    const scheduled=async(client:APIRequestContext)=>(await state(client,club)).occurrences.find(item=>item.mine&&item.title===title)!;
    const hostPlacement=await scheduled(owner);
    const db=new pg.Client({connectionString:process.env.DATABASE_URL??"postgresql://iron:iron_local@127.0.0.1:54328/iron_society"});
    await db.connect();
    try{
      await db.query("update occurrences set prescription=jsonb_set(prescription,'{exercises,0,repsMax}','1') where id=$1",[hostPlacement.id]);
    }finally{await db.end();}
    await page.reload();
    await chip.press("Enter");
    const preview=async(client:APIRequestContext,occurrence:string)=>ok<{id:string}>(mutation(client,"start",club,{occurrence,title,units:"imperial",operation:randomUUID(),deferStart:true}));
    const hostDraft=await preview(owner,(await scheduled(owner)).id);
    const guestDraft=await preview(guest,(await scheduled(guest)).id);
    const guestBeforeEdit=await workout(guest,club,guestDraft.id);
    await ok(mutation(guest,"draft",club,{id:guestDraft.id,version:guestBeforeEdit.version,draft:{...guestBeforeEdit.draft,note:"Keep this private note"}}));
    await page.getByRole("button",{name:"Edit workout and lifting partners"}).press("Enter");
    await expect(picker.getByRole("checkbox",{name:athlete.name})).toBeChecked();
    await expect(page.getByLabel("Maximum reps (optional)")).toHaveValue("");
    await page.getByLabel("Fixed load (lb)").fill("115");
    await page.getByRole("button",{name:"Save planned workout"}).press("Enter");
    const own=async(client:APIRequestContext)=>(await state(client,club)).occurrences.find(item=>item.mine&&item.title===title)!;
    await expect.poll(async()=> (await own(guest))?.prescription?.exercises[0].load).toBe(115);
    const planned=await own(owner), partner=await own(guest);
    for(const [client,opened,item] of [[owner,hostDraft,planned],[guest,guestDraft,partner]] as const){
      const refreshed=await workout(client,club,opened.id);
      expect(refreshed).toMatchObject({occurrence:item.id,started_at:null});
      expect(refreshed.draft.rows.map(row=>row.load)).toEqual([115,115,115]);
    }
    const guestPreview=await workout(guest,club,guestDraft.id);
    expect(guestPreview.draft.note).toBe("Keep this private note");
    const edited={...guestPreview.draft,note:"My setup",rows:guestPreview.draft.rows.map((row,index)=>index===0?{...row,load:105}:row)};
    await ok(mutation(guest,"draft",club,{id:guestDraft.id,version:guestPreview.version,draft:edited}));
    const newLoad={...lift,sets:3,load:125};
    await ok(send("placement-partners",{id:planned.id,version:planned.version,partners:[athlete.id],design:{name:title,exercises:[newLoad]}}));
    expect((await workout(guest,club,guestDraft.id))).toMatchObject({occurrence:partner.id,draft:edited});
    expect((await workout(owner,club,hostDraft.id)).draft.rows.map(row=>row.load)).toEqual([125,125,125]);
    expect(partner).toMatchObject({partners:{id:planned.partners!.id,host:host.name,mine:false},due:today});
    expect((await state(guest,club)).meetups.some(item=>item.id===planned.partners!.id)).toBe(false);
    await ok(mutation(guest,"rsvp",club,{id:planned.partners!.id,attending:false}));
    expect(await own(guest)).toBeUndefined();
    await ok(send("placement-partners",{id:planned.id,version:(await own(owner)).version,partners:[athlete.id]}));
    const open=async(client:APIRequestContext,occurrence:string)=>{
      const opened=await preview(client,occurrence);
      const current=await workout(client,club,opened.id);
      await ok(mutation(client,"draft",club,{id:opened.id,version:current.version,draft:current.draft,startedAt:new Date().toISOString()}));
      return opened;
    };
    const started=await open(guest,(await own(guest)).id);
    await ok(send("placement-partners",{id:planned.id,version:(await own(owner)).version,partners:[],design:{name:title,exercises:[lift]}}));
    expect((await own(guest)).started).toBe(started.id);
    const startedOwner=await open(owner,planned.id);
    async function finish(client:APIRequestContext,id:string,visibility:"private"|"club"){
      const current=await workout(client,club,id);
      const draft={...current.draft,rows:current.draft.rows.map(row=>({...row,done:true}))};
      return {draft,...await ok<{version:number}>(mutation(client,"finish",club,{id,version:current.version,visibility,draft,operation:randomUUID()}))};
    }
    await finish(owner,startedOwner.id,"club");
    const saved=await finish(guest,started.id,"private");
    expect((await workout(owner,club,startedOwner.id)).group?.results.map(row=>row.name)).toEqual([host.name]);
    expect((await state(owner,club)).activity.items[0].group?.results.map(row=>row.id)).toEqual([startedOwner.id]);
    await ok(mutation(guest,"edit",club,{...saved,id:started.id,title,visibility:"club",operation:randomUUID()}));
    expect((await workout(owner,club,startedOwner.id)).group?.results.map(row=>row.name)).toEqual([host.name,athlete.name]);
    expect((await state(owner,club)).activity.items[0].group?.results.map(row=>row.id)).toEqual([startedOwner.id,started.id]);
    const immediate=await ok<{id:string}>(send("start",{title:"Lift now",design:{name:"Lift now",exercises:[lift]},partners:[athlete.id],units:"imperial",operation:randomUUID(),deferStart:true}));
    expect(await workout(owner,club,immediate.id)).toMatchObject({started_at:null,group:{title:"Lift now"}});
    expect((await state(guest,club)).occurrences).toContainEqual(expect.objectContaining({mine:true,title:"Lift now",due:today}));
    await ok(send("discard",{id:immediate.id}));
    await ok(send("test",{metric:"mile",value:480,units:"imperial",date:today,visibility:"private"}));
    const run={name:"Run",kind:"cardio",sets:1,reps:1,distance:1,paceFraction:1,rest:0};
    for(const seconds of [undefined,600]){
      const name=`Scaled run ${seconds??"without fallback"}`;
      const pace=await ok<{id:string}>(send("place-workout",{due:today,source:{name,exercises:[{...run,seconds}]},partners:[athlete.id]}));
      const hostRun=(await state(owner,club)).occurrences.find(item=>item.id===pace.id)!;
      const scaled=hostRun.prescription!.exercises[0];
      expect(scaled.seconds).toBe(480);
      await ok(send("placement-partners",{id:pace.id,version:hostRun.version,partners:[athlete.id],design:{name:`Renamed ${name}`,exercises:[scaled]}}));
      const guestRun=(await state(guest,club)).occurrences.find(item=>item.mine&&item.title===`Renamed ${name}`)!;
      expect(guestRun.prescription?.exercises[0].seconds).toBe(seconds);
    }
    const library=(await state(owner,club)).templates.find(item=>item.library_key&&item.exercises.some(row=>row.repsMax&&row.instructions))!;
    const prescribed=library.exercises.find(row=>row.repsMax&&row.instructions)!;
    await ok(send("place-workout",{due:today,source:{template:library.id},partners:[athlete.id]}));
    const shared=(await state(guest,club)).occurrences.find(item=>item.mine&&item.title===library.name)!;
    const sharedDraft=await preview(guest,shared.id);
    expect((await workout(guest,club,sharedDraft.id)).draft.rows).toContainEqual(expect.objectContaining({
      exercise:prescribed.name,targetReps:[prescribed.reps,prescribed.repsMax],instructions:prescribed.instructions
    }));
  }finally{await guest.dispose();}
});
async function invite(caller:APIRequestContext,club:string){
  const result=await ok<{path:string,id:string}>(mutation(caller,"invite",club,{}));
  return {...result,token:result.path.split("/").at(-1)!};
}
const accept=(caller:APIRequestContext,token:string)=>caller.post("/api/accept-invite",{data:{token}});
const clock=new Date().toISOString();
test("M1.1: invitation preview, single use, expiry, revocation and saved links",async({page,browser,playwright,baseURL})=>{
  const [owner,outsider]=await Promise.all([1,2].map(()=>playwright.request.newContext({baseURL})));
  const member=page.request;
  const [a,b]=await Promise.all([auth(owner,alex),auth(member,bea),auth(outsider,eli)]);
  const club=await newClub(owner);
  expect((await outsider.get(`/api/dashboard?club=${club}`)).status()).toBe(403);
  const join=await invite(owner,club);
  expect((await ok<{name:string}>(outsider.get(`/api/invite?token=${join.token}`))).name).toContain("Test Club");
  expect((await ok<{id:string}>(accept(member,join.token))).id).toBe(club);
  expect((await ok<{id:string}>(accept(member,join.token))).id).toBe(club);
  expect((await accept(outsider,join.token)).status()).toBe(410);
  expect(await ok(outsider.get(`/api/invite?token=${join.token}`))).toBeNull();
  const signedOut=await browser.newContext({baseURL});
  try {
    const reopened=await signedOut.newPage();
    expect(await ok(reopened.request.get(`/api/invite?token=${join.token}`))).toBeNull();
    await reopened.goto(join.path);
    await expect(reopened.getByRole("heading",{name:"Your invitation",exact:true})).toBeVisible();
    await reopened.getByRole("button",{name:"Bea Santos",exact:true}).click();
    await expect(reopened).toHaveURL(`/home/club/${club}`);
    await expect(reopened.getByRole("combobox",{name:"Switch club"})).toHaveValue(club);
  } finally {
    await signedOut.close();
  }
  const wrongAccount=await browser.newContext({baseURL});
  try {
    await auth(wrongAccount.request,eli);
    const reopened=await wrongAccount.newPage();
    await reopened.goto(join.path);
    await expect(reopened.getByText(/unavailable or has already been used/)).toBeVisible();
    await expect(reopened.getByRole("button",{name:"Accept invitation",exact:true})).toHaveCount(0);
    await reopened.getByRole("button",{name:"Use a different account",exact:true}).click();
    await expect(reopened).toHaveURL(join.path);
    await reopened.getByRole("button",{name:"Bea Santos",exact:true}).click();
    await expect(reopened).toHaveURL(`/home/club/${club}`);
  } finally {
    await wrongAccount.close();
  }
  await page.goto(join.path);
  await expect(page.getByText("You're already a member.",{exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"Accept invitation",exact:true})).toHaveCount(0);
  await page.getByRole("link",{name:"Go to the club",exact:true}).click();
  await expect(page.getByRole("combobox",{name:"Switch club"})).toHaveValue(club);
  await page.reload();
  await expect(page.getByRole("combobox",{name:"Switch club"})).toHaveValue(club);
  const navigation=page.getByRole("navigation",{name:"Primary"});
  await navigation.getByRole("link",{name:"Train",exact:true}).click();
  await expect(page).toHaveURL(/\/train$/);
  await expect(page.getByRole("combobox",{name:"Switch club"})).toHaveValue(club);
  await navigation.getByRole("link",{name:"Calendar",exact:true}).click();
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(page.getByRole("combobox",{name:"Switch club"})).toHaveValue(club);
  const revoked=await invite(owner,club);
  await ok(mutation(owner,"revoke-invite",club,{id:revoked.id}));
  expect((await accept(outsider,revoked.token)).status()).toBe(410);
  const expired=await invite(owner,club);
  const db=new pg.Client({connectionString:process.env.DATABASE_URL??"postgresql://iron:iron_local@127.0.0.1:54328/iron_society"});
  await db.connect();
  try{await db.query("update invites set expires_at=$2 where id=$1",[expired.id,new Date(0)]);}finally{await db.end();}
  expect((await accept(outsider,expired.token)).status()).toBe(410);
  const started=await ok<{id:string}>(mutation(member,"start",club,{title:"Member's saved workout",units:"imperial",operation:randomUUID()}));
  await ok(mutation(owner,"member",club,{athlete:b.actor!.id,operation:"remove"}));
  expect(await ok(member.get(`/api/invite?token=${join.token}`))).toBeNull();
  expect((await member.get(`/api/workout?club=${club}&id=${started.id}`)).status()).toBe(403);
  expect((await member.get(`/api/workout-club?id=${started.id}`)).status()).toBe(403);
  expect((await state(owner,club)).members.map(m=>m.id)).toEqual([a.actor!.id]);
});
test("M1.2, M1.3, M1.5 and M1.6: scoped prescriptions, history, corrections and goals",async({playwright,baseURL})=>{
  const [owner,member]=await Promise.all([1,2].map(()=>playwright.request.newContext({baseURL})));
  const [a,b]=await Promise.all([auth(owner,alex),auth(member,bea)]);
  const club=await newClub(owner);
  await ok(accept(member,(await invite(owner,club)).token));
  const today=(await state(owner,club)).today;
  const baseline=(client:APIRequestContext,value:number)=>ok(mutation(client,"test",club,{value,metric:"bench-press",units:"imperial",date:today,visibility:"club"}));
  await baseline(owner,275);await baseline(member,225);
  const exercises=[{name:"Bench press",kind:"strength",sets:4,reps:5,fraction:.75,rest:90}];
  const input={title:"Shared 4×5",start:today,weeks:8,weekdays:[1,2,3,4,5,6,7],exercises};
  const version=await ok<{id:string}>(mutation(owner,"publish",club,input));
  type Schedule={id:string;due:string;prescription:{exercises:{load:number}[]}}[];
  const enrolled=await Promise.all([owner,member].map(client=>ok<Schedule>(mutation(client,"join-plan",club,{id:version.id}))));
  expect(enrolled.map(list=>list[0].prescription.exercises[0].load)).toEqual([205,170]);
  const top={...exercises[0],entryId:randomUUID()},backoff={...exercises[0],entryId:randomUUID(),reps:8};
  const repeated=await ok<{id:string}>(mutation(owner,"publish",club,{...input,title:"Top set and back-offs",exercises:[top,backoff]}));
  const [prescribed]=await ok<Schedule>(mutation(owner,"join-plan",club,{id:repeated.id,overrides:{"0":230,"1":175}}));
  expect(prescribed.prescription.exercises.map(row=>row.load)).toEqual([230,175]);
  const original=enrolled[0][0],memberToday=enrolled[1][0];
  await ok(mutation(owner,"move",club,{id:original.id,version:1,due:enrolled[0][1].due,allowOverlap:true}));
  const [o,m]=await Promise.all([state(owner,club),state(member,club)]);
  const repeatedPlan=o.plans.find(p=>p.id===repeated.id)!.plan;
  const repeatedV2=await ok<{id:string}>(mutation(owner,"publish",club,{...input,title:"Top set and back-offs",plan:repeatedPlan,expectedVersion:1,exercises:[top,{...backoff,reps:9}]}));
  const [preserved]=await ok<Schedule>(mutation(owner,"join-plan",club,{id:repeatedV2.id,replaceFuture:true}));
  expect(preserved.prescription.exercises.map(row=>row.load)).toEqual([230,175]);
  const repeatedV3=await ok<{id:string}>(mutation(owner,"publish",club,{...input,title:"Top set and back-offs",plan:repeatedPlan,expectedVersion:2,exercises:[{...backoff,reps:9},top]}));
  const [reordered]=await ok<Schedule>(mutation(owner,"join-plan",club,{id:repeatedV3.id,replaceFuture:true}));
  expect(reordered.prescription.exercises.map(row=>row.load)).toEqual([175,230]);
  const renamed=await ok<{id:string}>(mutation(owner,"publish",club,{...input,title:"Top set and back-offs",plan:repeatedPlan,expectedVersion:3,
    exercises:[{...backoff,reps:9},{...top,name:"Deadlift",fraction:undefined,load:100}]}));
  const [renamedSession]=await ok<Schedule>(mutation(owner,"join-plan",club,{id:renamed.id,replaceFuture:true}));
  expect(renamedSession.prescription.exercises.map(row=>row.load)).toEqual([175,100]);
  expect(o.occurrences.find(x=>x.id===original.id)?.original_due).toBe(today);
  expect(o.occurrences.find(x=>x.id===original.id)?.due).toBe(enrolled[0][1].due);
  expect(m.occurrences.find(x=>x.id===memberToday.id)?.due).toBe(today);
  expect(m.occurrences.find(x=>x.id===original.id)?.prescription).toBeNull();
  const updated=await ok<{id:string;version:number}>(mutation(owner,"publish",club,{...input,plan:o.plans.find(p=>p.id===version.id)!.plan,expectedVersion:1,exercises:[{...exercises[0],reps:6}]}));
  expect(updated.version).toBe(2);
  expect((await state(owner,club)).occurrences.find(x=>x.id===original.id)?.prescription?.exercises[0].reps).toBe(5);
  const started=await ok<{id:string}>(mutation(member,"start",club,{occurrence:memberToday.id,title:"Shared 4×5",units:"imperial",operation:randomUUID()}));
  const fresh=await workout(member,club,started.id);
  const performed:Draft={...fresh.draft,rows:fresh.draft.rows.map((s,i)=>({...s,load:i===3?135:225,reps:5,type:i===3?"warmup":"work",done:true})),note:"PRIVATE NOTE"};
  const finish={id:started.id,version:fresh.version,operation:randomUUID(),visibility:"club",draft:performed};
  const saved=await ok<{version:number;volume_g:string}>(mutation(member,"finish",club,finish));
  expect(+saved.volume_g/453.59237).toBeCloseTo(3375);
  expect(await ok(mutation(member,"finish",club,finish))).toEqual(saved);
  const sharing=await state(owner,club);
  expect(sharing.observations.filter(x=>x.athlete===b.actor!.id&&x.protocol==="tested-v1")).toHaveLength(0);
  expect(sharing.observations.some(x=>x.athlete===b.actor!.id&&Math.abs(+x.value/453.59237-262.5)<.001)).toBe(true);
  expect(sharing.activity.items.filter(x=>x.id===started.id)).toHaveLength(1);
  expect(JSON.stringify(sharing)).not.toContain("PRIVATE NOTE");
  const lift=async(load:number,visibility:string,version:number)=>await ok<{version:number}>(mutation(member,"edit",club,{id:started.id,version,operation:randomUUID(),title:"Shared 4×5",date:fresh.local_date,visibility,draft:{...performed,rows:performed.rows.map((s,i)=>({...s,load:i===3?135:load}))}}));
  const strong=await lift(275,"club",saved.version);
  expect((await workout(member,club,started.id)).performed_at).toBe(fresh.performed_at);
  const friend=await state(owner,club);
  expect(friend.records.find(x=>x.metric==="bench-press")?.athlete).toBe(b.actor!.id);
  expect(friend.activity.items.find(x=>x.id===started.id)?.prs).toContain("bench-press");
  await ok(mutation(owner,"react",club,{id:started.id,on:true}));
  expect((await state(member,club)).activity.items.find(x=>x.id===started.id)?.reactions).toBe(1);
  const corrected=await lift(205,"club",strong.version);
  expect((await state(owner,club)).records.find(x=>x.metric==="bench-press")?.athlete).toBe(a.actor!.id);
  await lift(275,"private",corrected.version);
  const privateState=await state(owner,club);
  expect(privateState.activity.items.find(x=>x.id===started.id)).toBeUndefined();
  expect(privateState.records.find(x=>x.metric==="bench-press")?.athlete).toBe(a.actor!.id);
  expect(privateState.observations.filter(x=>x.athlete===b.actor!.id)).toHaveLength(1);
  expect(Number(privateState.totals.volume)).toBe(0);
  expect(privateState.weekly.find(x=>x.name===b.actor!.name)?.prs).toBe(0);
  expect((await owner.get(`/api/workout?club=${club}&id=${started.id}`)).status()).toBe(404);
  await ok(mutation(member,"test",club,{value:425,metric:"mile",units:"imperial",date:today,visibility:"club"}));
  await ok(mutation(member,"goal",club,{title:"Six-thirty mile",metric:"mile",units:"imperial",baseline:465,target:390,baseline_on:today,deadline:null,visibility:"club",horizon:"annual"}));
  expect((await state(member,club)).goals.find(x=>x.title==="Six-thirty mile")?.progress).toBeCloseTo(.533333);
  const newer=privateState.plans.find(x=>x.id===updated.id)!;
  expect((await mutation(owner,"join-plan",club,{id:newer.id})).status()).toBe(409);
  await ok(mutation(owner,"join-plan",club,{id:newer.id,replaceFuture:true}));
  expect((await state(owner,club)).occurrences.find(x=>x.id===original.id)?.prescription?.exercises[0].reps).toBe(5);
  expect((await state(owner,club)).occurrences.some(x=>x.mine&&x.prescription?.exercises[0].reps===6)).toBe(true);
  expect((await state(member,club)).occurrences.filter(x=>x.mine).every(x=>x.prescription?.exercises[0].reps===5)).toBe(true);
});
test("a carried-over metric load stays loggable after switching to pounds",async({playwright,baseURL})=>{
  const owner=await playwright.request.newContext({baseURL});
  const {actor}=await auth(owner,alex);
  const updateUnits=(units:Draft["units"])=>ok(owner.post("/api/profile",{data:{...actor!,units}}));
  try {
    const club=await newClub(owner);
    const today=(await state(owner,club)).today;
    const input={title:"Heavy test",start:today,weeks:1,weekdays:[1,2,3,4,5,6,7],
      exercises:[{name:"Deadlift",kind:"strength",sets:1,reps:1,rest:90}]};
    await updateUnits("metric");
    const v1=await ok<{id:string}>(mutation(owner,"publish",club,input));
    await ok(mutation(owner,"join-plan",club,{id:v1.id,overrides:{"0":1000}}));
    const plan=(await state(owner,club)).plans.find(x=>x.id===v1.id)!.plan;
    await updateUnits("imperial");
    const v2=await ok<{id:string}>(mutation(owner,"publish",club,{...input,plan,expectedVersion:1}));
    const v3=await ok<{id:string}>(mutation(owner,"publish",club,{...input,plan,expectedVersion:2,
      exercises:[{...input.exercises[0],entryId:planEntryId(v2.id,0)}]}));
    const [occurrence]=await ok<{id:string}[]>(mutation(owner,"join-plan",club,{id:v3.id,replaceFuture:true}));
    const started=await ok<{id:string}>(mutation(owner,"start",club,{occurrence:occurrence.id,title:input.title,units:"imperial",operation:randomUUID()}));
    const fresh=await workout(owner,club,started.id);
    expect(fresh.draft.rows.map(row=>row.load)).toEqual([2000]);
    await ok(mutation(owner,"finish",club,{id:fresh.id,version:fresh.version,operation:randomUUID(),visibility:"private",
      draft:{...fresh.draft,rows:fresh.draft.rows.map(row=>({...row,done:true}))}}));
  } finally {
    await updateUnits(actor!.units);
    await owner.dispose();
  }
});
test("group workout RSVPs keep one scaled personal session and the feed groups only shared results",async({page,playwright,baseURL})=>{
  const owner=page.request,member=await playwright.request.newContext({baseURL});
  const [alexAccount,beaAccount]=await Promise.all([auth(owner,alex),auth(member,bea)]);
  const club=await newClub(owner);
  await ok(accept(member,(await invite(owner,club)).token));
  const today=(await state(owner,club)).today;
  const due=DateTime.fromISO(today).plus({days:1}).toISODate()!;
  const exercises=[{name:"Bench press",kind:"strength",sets:4,reps:5,fraction:.75,rest:90}];
  for(const [client,value] of [[owner,275],[member,225]] as const)await ok(mutation(client,"test",club,
    {value,metric:"bench-press",units:"imperial",date:today,visibility:"private"}));
  const template=await ok<{id:string}>(mutation(owner,"template",club,{name:"Crew template",exercises:[{...exercises[0],fraction:undefined,load:135}],visibility:"private"}));
  const plan=await ok<{id:string}>(mutation(owner,"publish",club,{title:"Crew 4×5",start:today,weeks:4,weekdays:[1,2,3,4,5,6,7],exercises}));
  const source={kind:"plan",id:plan.id};
  const title="Crew group session";
  await page.goto(`/home/club/${club}`);
  await expect(page.getByRole("combobox",{name:"Switch club"})).toHaveValue(club);
  await page.getByRole("navigation",{name:"Primary"}).getByRole("link",{name:"Calendar"}).click();
  await page.getByRole("button",{name:"Schedule a meetup"}).click();
  await page.getByLabel("Meetup title").fill(title);
  await page.getByLabel("Date",{exact:true}).fill(due);
  await page.getByRole("combobox",{name:"Attached workout",exact:true}).selectOption(`template:${template.id}`);
  await page.getByRole("button",{name:"Invite the club"}).click();
  const dayInWeek=DateTime.fromISO(today).weekday;
  if(dayInWeek===7){
    await page.getByRole("button",{name:"Schedule a meetup"}).waitFor();
    await page.getByRole("button",{name:"Next week"}).click();
  }
  const card=page.getByRole("region",{name:title});
  await expect(card.getByText("Group workout: Crew template")).toBeVisible();
  const meetupState=(client:APIRequestContext)=>ok<Dashboard>(client.get(`/api/dashboard?club=${club}&start=${due}&end=${due}`));
  const {id}=(await meetupState(owner)).meetups.find(x=>x.title===title)!;
  const respond=(client:APIRequestContext,attending:boolean)=>ok(mutation(client,"rsvp",club,{id,attending}));
  const scheduled=async(client:APIRequestContext)=>(await meetupState(client)).occurrences.filter(x=>x.mine&&x.title===title);
  await Promise.all([respond(owner,true),respond(member,true),respond(member,true)]);
  const [before]=await scheduled(member);
  expect(before.prescription?.exercises[0].load).toBe(135);
  expect((await mutation(member,"meetup-workout",club,{id,workout:source})).status()).toBe(403);
  await card.getByText("Change attached workout",{exact:true}).click();
  await card.getByRole("combobox",{name:"Attached workout",exact:true}).selectOption(`plan:${plan.id}`);
  await card.getByRole("button",{name:"Save attached workout"}).click();
  await expect(card.getByText("Group workout: Crew 4×5")).toBeVisible();
  const opened=await ok<{id:string}>(mutation(member,"start",club,{occurrence:before.id,title,units:"imperial",operation:randomUUID(),deferStart:true}));
  expect((await workout(member,club,opened.id)).started_at).toBeNull();
  const beforeChange=await workout(member,club,opened.id);
  await ok(mutation(owner,"meetup-workout",club,{id,workout:{kind:"plan",id:plan.id}}));
  expect(await workout(member,club,opened.id)).toMatchObject({occurrence:null,version:beforeChange.version,draft:beforeChange.draft});
  await respond(member,false);
  expect(await scheduled(member)).toHaveLength(0);
  await ok(mutation(member,"discard",club,{id:opened.id}));
  await Promise.all([respond(member,true),respond(member,true)]);
  const [alexSession,beaSession]=await Promise.all([scheduled(owner),scheduled(member)]);
  expect(alexSession).toHaveLength(1);
  expect(beaSession).toHaveLength(1);
  expect(beaSession[0].id).toBe(before.id);
  expect(alexSession[0].id).not.toBe(beaSession[0].id);
  expect([alexSession[0],beaSession[0]].map(x=>x.prescription?.exercises[0].load)).toEqual([205,170]);
  const finish=async(client:APIRequestContext,occurrence:string,visibility:"private"|"club",load:number)=>{
    const start=await ok<{id:string}>(mutation(client,"start",club,{occurrence,title,units:"imperial",operation:randomUUID()}));
    const logged=await workout(client,club,start.id);
    const draft={...logged.draft,rows:logged.draft.rows.map((s,i)=>({...s,load,done:i===0})),note:"Not a club note"};
    const saved=await ok<{version:number}>(mutation(client,"finish",club,{id:start.id,version:logged.version,visibility,draft,operation:randomUUID()}));
    return {id:start.id,draft,version:saved.version};
  };
  const a=await finish(owner,alexSession[0].id,"club",205);
  const b=await finish(member,beaSession[0].id,"private",170);
  await respond(member,false);
  await respond(member,true);
  expect(await scheduled(member)).toMatchObject([{id:beaSession[0].id,completed:b.id}]);
  const getMeetup=async(client:APIRequestContext)=>(await meetupState(client)).meetups.find(x=>x.id===id);
  expect((await getMeetup(owner))?.attendees).toMatchObject([{id:alexAccount.actor!.id,result:{id:a.id}},{id:beaAccount.actor!.id,result:null}]);
  expect((await getMeetup(member))?.attendees[1].result).toMatchObject({id:b.id,visibility:"private"});
  expect((await state(owner,club)).activity.items).toMatchObject([{id,group:{results:[{id:a.id}]}}]);
  await ok(mutation(member,"edit",club,{...b,title,visibility:"club",operation:randomUUID()}));
  const shared=(await state(owner,club)).activity.items;
  expect(shared).toHaveLength(1);
  expect(shared[0].group?.results.map(result=>result.id).sort()).toEqual([a.id,b.id].sort());
  const sharedMeetup=await getMeetup(owner);
  expect(sharedMeetup?.attendees[1].result).toMatchObject({id:b.id,visibility:"club"});
  expect(sharedMeetup?.attendees[1].result).not.toHaveProperty("rows");
  expect((await getMeetup(member))?.attendees[1].result).toMatchObject({rows:[{exercise:"Bench press",load:170,reps:5}]});
  expect(JSON.stringify(sharedMeetup)).not.toContain("Not a club note");
  await page.goto(`/home/club/${club}`);
  const post=page.getByRole("article").filter({has:page.getByRole("heading",{name:title})});
  await expect(post).toHaveCount(1);
  await expect(post.getByText("Alex Morgan",{exact:true})).toBeVisible();
  await expect(post.getByText("Bea Santos",{exact:true})).toBeVisible();
  await member.dispose();
});
test("group sessions stop showing unstartable calendar slots when the host leaves or is removed",async({playwright,baseURL})=>{
  const [owner,host]=await Promise.all([1,2].map(()=>playwright.request.newContext({baseURL})));
  try{
    const [,account]=await Promise.all([auth(owner,alex),auth(host,bea)]);
    for(const operation of ["leave","remove"]){
      const club=await newClub(owner);
      await ok(accept(host,(await invite(owner,club)).token));
      const today=(await state(owner,club)).today;
      const {id:template}=await ok<{id:string}>(mutation(host,"template",club,{name:"Host template",visibility:"club",
        exercises:[{name:"Deadlift",kind:"strength",sets:1,reps:5,load:100,rest:0}]}));
      const title="Hosted training",savedTitle="Already logged";
      for(const name of [title,savedTitle]){
        const {id}=await ok<{id:string}>(mutation(host,"meetup",club,{title:name,due:today,workout:{kind:"template",id:template}}));
        await ok(mutation(owner,"rsvp",club,{id,attending:true}));
      }
      const before=await state(owner,club);
      const unstarted=before.occurrences.find(o=>o.mine&&o.title===title)!;
      const completed=before.occurrences.find(o=>o.mine&&o.title===savedTitle)!;
      const start=(occurrence:string)=>mutation(owner,"start",club,{occurrence,title,units:"imperial",operation:randomUUID()});
      const {id}=await ok<{id:string}>(start(completed.id));
      const logged=await workout(owner,club,id);
      await ok(mutation(owner,"finish",club,{id,version:logged.version,visibility:"club",operation:randomUUID(),
        draft:{...logged.draft,rows:logged.draft.rows.map(row=>({...row,done:true}))}}));
      const {id:opened}=await ok<{id:string}>(mutation(owner,"start",club,{occurrence:unstarted.id,title,units:"imperial",operation:randomUUID(),deferStart:true}));
      const openedWorkout=await workout(owner,club,opened);
      if(operation==="leave")await ok(mutation(host,"leave",club,{}));
      else await ok(mutation(owner,"member",club,{operation,athlete:account.actor!.id}));
      const after=await state(owner,club);
      expect(after.meetups).toHaveLength(0);
      expect(after.occurrences.filter(o=>o.mine)).toEqual([expect.objectContaining({id:completed.id,completed:id})]);
      await ok(mutation(owner,"finish",club,{id:opened,version:openedWorkout.version,visibility:"club",operation:randomUUID(),
        startedAt:new Date().toISOString(),draft:{...openedWorkout.draft,rows:openedWorkout.draft.rows.map(row=>({...row,done:true}))}}));
      expect(await workout(owner,club,opened)).toMatchObject({occurrence:null,status:"completed"});
      expect((await start(unstarted.id)).status()).toBe(404);
    }
  }finally{
    await Promise.all([owner.dispose(),host.dispose()]);
  }
});
test("saving an unavailable meetup attachment keeps it unless the host chooses to detach it",async({page,playwright,baseURL})=>{
  const owner=page.request,author=await playwright.request.newContext({baseURL});
  try{
    await Promise.all([auth(owner,alex),auth(author,bea)]);
    const club=await newClub(owner);
    await ok(accept(author,(await invite(owner,club)).token));
    const today=(await state(owner,club)).today;
    const due=DateTime.fromISO(today).plus({days:1}).toISODate()!;
    const {id:template}=await ok<{id:string}>(mutation(author,"template",club,{name:"Departed author template",visibility:"club",
      exercises:[{name:"Deadlift",kind:"strength",sets:1,reps:5,load:100,rest:0}]}));
    const title="Keep the saved attachment";
    const {id}=await ok<{id:string}>(mutation(owner,"meetup",club,{title,due,workout:{kind:"template",id:template}}));
    await ok(mutation(author,"leave",club,{}));
    expect((await state(owner,club)).templates.some(t=>t.id===template)).toBe(false);
    await page.goto(`/home/club/${club}`);
    await expect(page.getByRole("combobox",{name:"Switch club"})).toHaveValue(club);
    await page.getByRole("navigation",{name:"Primary"}).getByRole("link",{name:"Calendar"}).click();
    if(DateTime.fromISO(today).weekday===7)await page.getByRole("button",{name:"Next week"}).click();
    const card=page.getByRole("region",{name:title,exact:true});
    await card.getByText("Change attached workout",{exact:true}).click();
    const source=card.getByRole("combobox",{name:"Attached workout",exact:true});
    await expect(source).toHaveValue(`template:${template}`);
    const save=card.getByRole("button",{name:"Save attached workout"});
    await save.click();
    await expect(save).toBeEnabled();
    expect((await state(owner,club)).meetups.find(m=>m.id===id)?.workout?.id).toBe(template);
    await source.selectOption("");
    await save.click();
    await expect(card.getByText("Group workout: Departed author template",{exact:true})).toHaveCount(0);
    expect((await state(owner,club)).meetups.find(m=>m.id===id)?.workout).toBeNull();
  }finally{
    await author.dispose();
  }
});
test("scheduled team RSVP, privacy-safe CSV import, and account deletion",async({playwright,baseURL})=>{
  const [owner,member,outsider]=await Promise.all([1,2,3].map(()=>playwright.request.newContext({baseURL})));
  await Promise.all([auth(owner,alex),auth(outsider,eli)]);
  const email=`athlete-${randomUUID()}@iron.example`,code="613907";
  const db=new pg.Client({connectionString:process.env.DATABASE_URL??"postgresql://iron:iron_local@127.0.0.1:54328/iron_society"});
  await db.connect();
  try {
    const hash=createHash("sha256").update(email+":"+code).digest("hex");
    await db.query("insert into email_codes(email,digest,expires_at) values($1,$2,$3)",[email,hash,new Date(Date.now()+60000)]);
  }finally{await db.end();}
  expect((await member.post("/api/verify",{data:{email,code:"000000"}})).status()).toBe(403);
  await ok(member.post("/api/verify",{data:{email,code}}));
  expect((await outsider.post("/api/verify",{data:{email,code}})).status()).toBe(403);
  const club=await newClub(owner);
  await ok(accept(member,(await invite(owner,club)).token));
  const today=(await state(owner,club)).today;
  const meetup=await ok<{id:string}>(mutation(owner,"meetup",club,{title:"Friday Crew",due:today}));
  expect((await mutation(outsider,"rsvp",club,{id:meetup.id,attending:true})).status()).toBe(403);
  await ok(mutation(member,"rsvp",club,{id:meetup.id,attending:true}));
  expect((await state(owner,club)).meetups.find(x=>x.id===meetup.id)?.attending).toBe(1);
  const mapping=autoMapping(parseCSV(csvTemplate)[0]);
  const importInput={csv:csvTemplate,mapping};
  expect((await ok<{workouts:unknown[]}>(mutation(member,"csv-preview",club,importInput))).workouts).toHaveLength(2);
  expect((await ok<{imported:number}>(mutation(member,"csv-import",club,importInput))).imported).toBe(2);
  expect((await ok<{imported:number}>(mutation(member,"csv-import",club,importInput))).imported).toBe(0);
  const imported=(await state(member,club)).history;
  expect(imported).toHaveLength(2);
  expect(imported.every(item=>item.visibility==="private")).toBe(true);
  expect((await state(owner,club)).observations).toHaveLength(0);
  await ok(member.post("/api/delete-account",{data:{confirmation:"DELETE"}}));
  expect((await member.get(`/api/workout-club?id=${imported[0].id}`)).status()).toBe(401);
  expect((await state(owner,club)).meetups.find(x=>x.id===meetup.id)?.attending).toBe(0);
});
test("M1.4: offline sets survive browser reload and the finish operation is idempotent",async({browser,page,baseURL})=>{
  await page.goto("/home");
  await page.getByRole("button",{name:"Frankie Jones"}).click();
  await expect(page.getByRole("heading",{name:"Welcome back, Frankie."})).toBeVisible();
  await page.getByRole("navigation",{name:"Primary",exact:true}).getByRole("link",{name:"Train",exact:true}).click();
  await page.getByRole("button",{name:"Quick log"}).click();
  await page.getByLabel("Workout name").fill(`Offline recovery ${clock}`);
  await page.getByRole("button",{name:"Start quick workout"}).click();
  await expect(page.getByText("Offline logging ready")).toBeVisible();
  const context=page.context();
  await page.getByRole("button",{name:"Add lift"}).click();
  const draftSaved=page.waitForResponse(response=>new URL(response.url()).pathname==="/api/draft"&&response.ok());
  await page.getByLabel("Load (lb)").fill("225");
  await draftSaved;
  await expect(page.getByText("ELAPSED TIME",{exact:true})).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel("Load (lb)")).toHaveValue("225");
  await expect(page.getByText("ELAPSED TIME",{exact:true})).toHaveCount(0);
  await expect(page.getByText("Offline logging ready")).toBeVisible();
  await context.setOffline(true);
  await page.getByRole("button",{name:"Start",exact:true}).click();
  await page.getByRole("button",{name:"Complete set 1",exact:true}).click();
  await page.getByRole("button",{name:"Details for set 1",exact:true}).click();
  await page.getByRole("button",{name:"Duplicate set"}).click();
  await page.getByRole("button",{name:"Complete set 2",exact:true}).click();
  await expect(page.getByRole("button",{name:"Uncheck set 2",exact:true})).toBeVisible();
  await expect(page.getByText("Offline logging ready",{exact:true})).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button",{name:"Uncheck set 1",exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"Uncheck set 2",exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Finish workout",exact:true}).click();
  await page.getByRole("button",{name:"Confirm Finish"}).click();
  await expect(page.getByRole("heading",{name:"Finish queued"})).toBeVisible();
  const finishedRequest=page.waitForRequest(req=>req.url().includes("/api/finish?"));
  await context.setOffline(false);
  await expect(page.getByRole("heading",{name:"Session summary"})).toBeVisible();
  const request=await finishedRequest;
  const url=new URL(request.url());
  const club=url.searchParams.get("club")!;
  const operation=request.postDataJSON();
  const performedNow=await workout(page.request,club,operation.id);
  expect(performedNow.started_at).toBe(operation.startedAt);
  expect(performedNow.performed_at).toBe(performedNow.started_at);
  const first=await ok(page.request.post(url.href,{data:operation}));
  expect(await ok(page.request.post(url.href,{data:operation}))).toEqual(first);
  const fresh=await browser.newContext({baseURL});
  await auth(fresh.request,"frankie@iron.example");
  const stored=await state(fresh.request,club);
  expect(stored.history.filter(item=>item.id===operation.id)).toHaveLength(1);
  expect(stored.observations.filter(item=>item.workout===operation.id)).toHaveLength(1);
  expect(stored.activity.items.filter(item=>item.id===operation.id)).toHaveLength(1);
  await fresh.close();
});

test("Finish queued during draft autosave is sent when the save completes",async({page})=>{
  await page.context().setExtraHTTPHeaders({"X-Forwarded-For":"192.0.2.148"});
  await auth(page.request,eli);
  const club=await newClub(page.request);
  const {id}=await ok<{id:string}>(mutation(page.request,"start",club,{title:"Finish during autosave",units:"imperial",
    operation:randomUUID(),deferStart:true,exercises:[{name:"Bench press",kind:"strength",sets:1,reps:1,load:95,rest:90}]}));
  await page.addInitScript(()=>{
    const descriptor=Object.getOwnPropertyDescriptor(IDBTransaction.prototype,"oncomplete")!;
    Object.defineProperty(IDBTransaction.prototype,"oncomplete",{...descriptor,set(this:IDBTransaction,callback:EventListener){
      descriptor.set!.call(this,(event:Event)=>{
        if(this.mode==="readwrite")setTimeout(()=>callback.call(this,event),300);
        else callback.call(this,event);
      });
    }});
  });
  let releaseDraft!:()=>void;
  const draftGate=new Promise<void>(resolve=>{releaseDraft=resolve;});
  await page.route("**/api/draft?*",async route=>{
    const response=await route.fetch();
    await draftGate;
    await route.fulfill({response});
  });
  try{
    await page.goto(`/train/session/${id}`);
    const autosave=page.waitForRequest(request=>request.url().includes("/api/draft?"));
    await page.getByRole("button",{name:"Start",exact:true}).click();
    await autosave;
    await page.getByRole("button",{name:"Complete set 1",exact:true}).click();
    await page.getByRole("button",{name:"Finish workout",exact:true}).click();
    await page.getByRole("button",{name:"Confirm Finish"}).click();
    await expect(page.getByRole("heading",{name:"Finish queued"})).toBeVisible();
    releaseDraft();
    await expect(page.getByRole("heading",{name:"Session summary"})).toBeVisible();
    const saved=await workout(page.request,club,id);
    expect(saved.status).toBe("completed");
    expect(saved.draft.rows[0].done).toBe(true);
  }finally{
    releaseDraft();
    if((await workout(page.request,club,id)).status==="active")await ok(mutation(page.request,"discard",club,{id}));
  }
});

for(const choice of ["Keep my draft","Use server version"] as const)
test(`${choice} ${choice==="Keep my draft"?"preserves":"discards"} the offline Start and Finish times after a version conflict`,async({page})=>{
  await auth(page.request,eli);
  const club=await newClub(page.request);
  const draft=await ok<{id:string}>(mutation(page.request,"start",club,{title:"Offline timing conflict",units:"imperial",
    operation:randomUUID(),deferStart:true,exercises:[{name:"Bench press",kind:"strength",sets:1,reps:1,load:95,rest:90}]}));
  try {
    await page.goto(`/train/session/${draft.id}`);
    await expect(page.getByText("Offline logging ready")).toBeVisible();
    await page.context().setOffline(true);
    const startedAt=new Date(Date.now()-120_000);
    const finishedAt=new Date(+startedAt+60_000);
    await page.clock.setFixedTime(startedAt);
    await page.getByRole("button",{name:"Start",exact:true}).click();
    await page.getByRole("button",{name:"Complete set 1",exact:true}).click();
    await page.clock.setFixedTime(finishedAt);
    await page.getByRole("button",{name:"Finish workout",exact:true}).click();
    await page.getByRole("button",{name:"Confirm Finish"}).click();
    await expect(page.getByRole("heading",{name:"Finish queued"})).toBeVisible();
    const server=await workout(page.request,club,draft.id);
    await ok(mutation(page.request,"draft",club,{id:draft.id,version:server.version,draft:{...server.draft,note:"Another device"}}));
    await page.context().setOffline(false);
    await expect(page.getByRole("heading",{name:"Draft conflict"})).toBeVisible();
    await page.getByRole("button",{name:choice}).click();
    if(choice==="Keep my draft"){
      await expect(page.getByRole("heading",{name:"Session summary"})).toBeVisible();
      const saved=await workout(page.request,club,draft.id);
      expect(saved.started_at).toBe(startedAt.toISOString());
      expect(saved.finished_at).toBe(finishedAt.toISOString());
      expect(saved.draft.rows[0].done).toBe(true);
    }else{
      await expect(page.getByRole("button",{name:"Start",exact:true})).toBeEnabled();
      await expect(page.getByRole("heading",{name:"Finish queued"})).toHaveCount(0);
      await expect(page.getByLabel("Private notes")).toHaveValue("Another device");
      await page.getByLabel("Private notes").fill("New edit after discarding");
      await expect.poll(async()=>(await workout(page.request,club,draft.id)).draft.note).toBe("New edit after discarding");
      const saved=await workout(page.request,club,draft.id);
      expect(saved.started_at).toBeNull();
      expect(saved.finished_at).toBeNull();
      expect(saved.draft.rows[0].done).toBe(false);
    }
  } finally {
    await page.context().setOffline(false);
    if((await workout(page.request,club,draft.id)).status==="active")await ok(mutation(page.request,"discard",club,{id:draft.id}));
  }
});

test("unsynced Finish survives cancelled sign-out and can correct a conflicting completion",async({page,browser,baseURL})=>{
  const second=await browser.newContext({baseURL});
  const actor=await auth(second.request,eli);
  const club=actor.clubs.find(c=>c.name==="Summit Athletics")!.id;
  const started=await ok<{id:string}>(mutation(second.request,"start",club,{title:"Two-device conflict",units:"imperial",operation:randomUUID(),
    exercises:[{name:"Bench press",kind:"strength",sets:1,reps:1,load:95,rest:90}]}));
  await auth(page.request,eli);
  await page.goto(`/train/session/${started.id}`);
  await expect(page.getByRole("heading",{name:"Two-device conflict"})).toBeVisible();
  await expect(page.getByText("Offline logging ready")).toBeVisible();
  await page.context().setOffline(true);
  await page.getByLabel("Load (lb)").fill("135");
  await page.getByLabel("Private notes").fill("Offline note");
  await page.getByRole("button",{name:"Complete set 1",exact:true}).click();
  await page.getByRole("button",{name:"Finish workout",exact:true}).click();
  await page.getByRole("button",{name:"Confirm Finish"}).click();
  await expect(page.getByRole("heading",{name:"Finish queued"})).toBeVisible();
  await page.getByRole("navigation",{name:"Primary",exact:true}).getByRole("link",{name:"Settings",exact:true}).click();
  await page.context().setOffline(false);
  const warning=page.waitForEvent("dialog");
  const signingOut=page.getByRole("button",{name:"Sign out",exact:true}).click();
  const dialog=await warning;
  expect(dialog.message()).toContain("have not synced");
  await dialog.dismiss();
  await signingOut;
  const server=await workout(second.request,club,started.id);
  await ok(mutation(second.request,"finish",club,{id:started.id,version:server.version,draft:{...server.draft,note:"Server note",rows:server.draft.rows.map(s=>({...s,done:true}))},
    operation:randomUUID(),visibility:"club"}));
  await page.goto(`/train/session/${started.id}`);
  await expect(page.getByRole("heading",{name:"Draft conflict"})).toBeVisible();
  await page.getByRole("button",{name:"Review local sets as a correction"}).click();
  await expect(page.getByLabel("Load (lb)")).toHaveValue("135");
  await expect(page.getByLabel("Private notes")).toHaveValue("Server note");
  await page.getByRole("button",{name:"Save changes"}).click();
  await expect(page.getByRole("heading",{name:"Session summary"})).toBeVisible();
  const corrected=await workout(second.request,club,started.id);
  expect(corrected.draft.rows[0].load).toBe(135);
  expect(corrected.draft.note).toBe("Server note");
  await second.close();
});

test("Progress separates tested singles from estimated history",async({page})=>{
  const state=await auth(page.request,alex);
  const club=state.clubs.find(c=>c.name==="Foundry Athletics")!.id;
  const today=(await ok<Dashboard>(page.request.get(`/api/dashboard?club=${club}`))).today;
  await ok(mutation(page.request,"test",club,{metric:"bench-press",value:224.5,units:"imperial",date:today,visibility:"private",mode:"tested"}));
  await page.goto("/progress");
  await expect(page.getByRole("heading",{name:"Benchmark history"})).toBeVisible();
  await page.getByLabel("History protocol").selectOption("tested-v1");
  await page.getByText("Show results table").click();
  await expect(page.getByRole("cell",{name:"224.5 lb",exact:true}).first()).toBeVisible();
});

test("Train loads older private imports without duplicates or crossing athlete scope",async({page,playwright,baseURL})=>{
  await auth(page.request,alex);
  const club=await newClub(page.request);
  const other=await playwright.request.newContext({baseURL});
  await auth(other,bea);
  await ok(accept(other,(await invite(page.request,club)).token));
  const header=csvTemplate.split("\n")[0];
  const csv=[header,"2025-01-01,Oldest effort,Run,cardio,mi,,,3,1800,work",
    ...Array.from({length:34},(_,i)=>`2025-01-02,Import ${i},Run,cardio,mi,,,3,1800,work`)].join("\n");
  expect((await ok<{imported:number}>(mutation(page.request,"csv-import",club,{csv,mapping:autoMapping(parseCSV(csv)[0])}))).imported).toBe(35);
  const first=await ok<WorkoutHistory>(page.request.get(`/api/workout-history?club=${club}`));
  expect(first.items).toHaveLength(32);
  const next=`/api/workout-history?club=${club}&cursor=${first.next}`;
  const older=await ok<WorkoutHistory>(page.request.get(next));
  expect(older.items).toHaveLength(3);
  expect(new Set([...first.items,...older.items].map(row=>row.id)).size).toBe(35);
  expect(await ok<WorkoutHistory>(other.get(next))).toEqual({items:[],next:null});
  expect((await page.request.get(`/api/workout-history?club=${club}&cursor=broken`)).status()).toBe(400);
  await page.goto("/train");
  await page.getByRole("combobox",{name:"Switch club"}).selectOption(club);
  await expect(page.getByRole("heading",{name:"Welcome back, Alex."})).toBeVisible();
  await page.getByRole("navigation",{name:"Primary",exact:true}).getByRole("link",{name:"Train",exact:true}).click();
  await page.getByRole("button",{name:"History",exact:true}).click();
  await expect(page.getByText("Oldest effort",{exact:true})).toHaveCount(0);
  await page.getByRole("button",{name:"Load older",exact:true}).click();
  await expect(page.getByText("Oldest effort",{exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"Load older",exact:true})).toHaveCount(0);
  await page.getByText("Import historical workouts from CSV",{exact:true}).click();
  await page.getByLabel("Workout CSV").setInputFiles({
    name:"new-run.csv",mimeType:"text/csv",buffer:Buffer.from(`${header}\n2025-01-03,Newest effort,Run,cardio,mi,,,3,1800,work`),
  });
  await page.getByRole("button",{name:"Preview import",exact:true}).click();
  await page.getByRole("button",{name:"Import valid workouts",exact:true}).click();
  await expect(page.getByText("Newest effort",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Load older",exact:true}).click();
  await expect(page.locator(".list-row").filter({has:page.getByRole("link",{name:"View",exact:true})})).toHaveCount(36);
  await page.locator(".list-row").filter({hasText:"Oldest effort"}).getByRole("link",{name:"View",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Oldest effort",exact:true})).toBeVisible();
  await other.dispose();
});

test("live workout logging: blank inputs, paused rest timer, offline reconnect, edit and delete",async({page,browser})=>{
  const apiErrors:string[]=[];
  page.on("response",res=>{if(res.url().includes("/api/")&&res.status()>=400)apiErrors.push(`${res.status()} ${res.url()}`);});
  await page.goto("/home");
  await page.getByRole("button",{name:"Frankie Jones"}).click();
  await expect(page.getByRole("heading",{name:"Welcome back, Frankie."})).toBeVisible();
  await page.getByRole("navigation",{name:"Primary",exact:true}).getByRole("link",{name:"Train",exact:true}).click();
  await page.getByRole("button",{name:"Quick log"}).click();
  await page.getByLabel("Workout name").fill(`Logging audit ${clock}`);
  await page.getByRole("button",{name:"Start quick workout"}).click();
  await expect(page.getByText("Offline logging ready")).toBeVisible();
  await page.getByRole("button",{name:"Add lift"}).click();
  const draftSync=page.waitForResponse(response=>new URL(response.url()).pathname==="/api/draft"&&response.ok());
  await page.getByLabel("Load (lb)").fill("");
  await draftSync;
  const other=await browser.newContext({storageState:await page.context().storageState()});
  try{
    const secondPage=await other.newPage();
    await secondPage.goto(page.url());
    await expect(secondPage.getByLabel("Load (lb)")).toHaveValue("");
  }finally{await other.close();}
  expect(apiErrors).toEqual([]);
  await expect(page.locator(".workout-footer")).not.toContainText("NaN");
  await page.getByLabel("Load (lb)").fill("205");
  await page.getByLabel("Reps",{exact:true}).fill("5.5");
  await page.getByRole("button",{name:"Start",exact:true}).click();
  await page.getByRole("button",{name:"Add lift"}).click();
  const addedLift=page.locator(".set-row").last();
  for(const label of ["Load (lb)","Reps"]){
    const input=addedLift.getByLabel(label,{exact:true});
    await input.fill("1");
    await input.press("Backspace");
    await expect(input).toHaveValue("");
    await input.press("2");
    await expect(input).toHaveValue("2");
  }
  await addedLift.getByRole("button",{name:"Remove set"}).click();
  await page.getByRole("button",{name:"Complete set 1",exact:true}).click();
  await page.getByRole("button",{name:"Finish workout",exact:true}).click();
  await page.getByRole("button",{name:"Confirm Finish"}).click();
  await expect(page.getByText("Completed sets must have whole-number reps.")).toBeVisible();
  await page.getByRole("button",{name:"Cancel",exact:true}).click();
  await page.getByLabel("Reps",{exact:true}).fill("5");
  await page.getByRole("button",{name:"Pause"}).click();
  const restAtPause=await page.locator(".workout-strip strong").nth(2).textContent();
  await page.waitForTimeout(1600);
  expect(await page.locator(".workout-strip strong").nth(2).textContent()).toBe(restAtPause);
  await page.getByRole("button",{name:"Resume"}).click();
  await expect(page.getByRole("button",{name:"Pause"})).toBeVisible();
  await expect(page.getByText("Offline logging ready",{exact:true})).toBeVisible();
  const context=page.context();
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("button",{name:"Uncheck set 1",exact:true})).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByRole("navigation",{name:"Primary",exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Add cardio"}).click();
  await page.getByLabel("Distance (mi)").fill("2.5");
  await page.getByLabel("Time (sec)").fill("1200");
  await page.getByLabel("Private notes").fill("Felt solid");
  await page.getByRole("button",{name:"Complete set 2",exact:true}).click();
  await page.getByRole("button",{name:"Finish workout",exact:true}).click();
  await page.getByRole("button",{name:"Confirm Finish"}).click();
  await expect(page.getByRole("heading",{name:"Session summary"})).toBeVisible();
  await expect(page.getByText("Felt solid")).toBeVisible();
  await page.getByRole("button",{name:"Edit workout"}).click();
  await page.getByLabel("Workout title").fill(`Logging audit edited ${clock}`);
  await page.getByLabel("Workout visibility").selectOption("private");
  await page.getByRole("button",{name:"Save changes"}).click();
  await expect(page.getByRole("heading",{name:"Session summary"})).toBeVisible();
  await expect(page.locator("h1")).toHaveText(`Logging audit edited ${clock}`);
  await page.getByRole("button",{name:"Edit workout"}).click();
  page.once("dialog",d=>d.accept());
  await page.getByRole("button",{name:"Delete workout"}).click();
  await page.waitForURL("**/train");
  expect(apiErrors).toEqual([]);
});

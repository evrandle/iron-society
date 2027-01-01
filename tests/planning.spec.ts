import { expect,test,type APIResponse } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DateTime } from "luxon";
import pg from "pg";
import type { Bootstrap,Dashboard,FullWorkout } from "../lib/view";
import { exercises,strengthMovements } from "../lib/training";

async function read<T>(response:Promise<APIResponse>):Promise<T>{
  const result=await response;
  expect(result.ok(),await result.text()).toBe(true);
  return await result.json() as T;
}

test("existing and new clubs have twelve editable starter lifting templates",async({page})=>{
  const request=page.request;
  await read(request.post("/api/demo-login",{data:{email:"alex@iron.example"}}));
  const {clubs}=await read<Bootstrap>(request.get("/api/bootstrap"));
  const existing=clubs.find(club=>club.name==="Foundry Athletics")!;
  const {id:club}=await read<{id:string}>(request.post("/api/create-club",{data:{name:`Library ${randomUUID().slice(0,8)}`,timezone:"UTC"}}));
  const state=(id:string)=>read<Dashboard>(request.get(`/api/dashboard?club=${id}`));
  expect((await state(existing.id)).templates.filter(row=>row.library_key)).toHaveLength(12);
  const dashboard=await state(club);
  expect(dashboard.templates).toHaveLength(12);
  for(const template of dashboard.templates){
    expect(template).toMatchObject({athlete:null,visibility:"club"});
    expect(exercises.safeParse(template.exercises).success).toBe(true);
    for(const row of template.exercises){
      expect(strengthMovements).toContain(row.name);
      expect(row.load).toBeUndefined();
      expect(row.effort).toBeGreaterThanOrEqual(7);
    }
  }
  await page.goto(`/home/club/${club}`);
  await page.getByRole("link",{name:"Train",exact:true}).click();
  await page.getByRole("button",{name:"Templates",exact:true}).click();
  const push=page.locator("details").filter({hasText:"Push · Chest, Shoulders & Triceps"});
  await push.locator("summary").click();
  await expect(push.getByText(/Iron Society library/)).toBeVisible();
  await push.getByRole("button",{name:"Edit",exact:true}).click();
  const editor=page.locator(".editor-panel");
  await editor.getByLabel("Template name").fill("Club push");
  const minReps=editor.getByLabel("Minimum reps").first();
  const maxReps=editor.getByLabel("Maximum reps (optional)").first();
  const originalMax=await maxReps.inputValue();
  await maxReps.fill(String(Number(await minReps.inputValue())-1));
  await editor.getByRole("button",{name:"Save template"}).click();
  expect(await maxReps.evaluate((input:HTMLInputElement)=>input.validity.rangeUnderflow)).toBe(true);
  await maxReps.fill(originalMax);
  await editor.getByRole("button",{name:"Add lift"}).click();
  const added=editor.getByRole("group",{name:/Strength exercise/}).last();
  for(const label of ["Sets","Minimum reps",/Fixed load/,"Rest (seconds)"]){
    const input=added.getByLabel(label,{exact:typeof label==="string"});
    await input.fill("1");
    await input.press("Backspace");
    await expect(input).toHaveValue("");
    await input.press("2");
    await expect(input).toHaveValue("2");
  }
  await added.getByLabel("Sets",{exact:true}).fill("");
  await added.getByLabel("Sets",{exact:true}).press("Tab");
  await expect(added.getByLabel("Sets",{exact:true})).toHaveValue("1");
  await added.getByRole("button",{name:"Remove",exact:true}).click();
  await editor.getByRole("button",{name:"Save template"}).click();
  await expect(editor).toHaveCount(0);
  const updated=page.locator("details").filter({hasText:"Club push"});
  await updated.getByRole("button",{name:"Duplicate"}).click();
  await editor.getByRole("button",{name:"Save template"}).click();
  await expect(editor).toHaveCount(0);
  expect((await state(club)).templates.filter(row=>row.name.startsWith("Club push"))).toEqual(expect.arrayContaining([
    expect.objectContaining({name:"Club push",library_key:"push",version:2}),
    expect.objectContaining({name:"Club push (copy)",library_key:null,visibility:"private"})
  ]));
  const lower=page.locator("details").filter({hasText:"Lower A · Squat & Single-Leg"});
  await lower.locator("summary").click();
  const cue="Reps per leg; rest after both sides.";
  await expect(lower.getByText(`Bulgarian split squat · 3 × 8–10 · ${cue}`)).toBeVisible();
  await lower.getByRole("button",{name:"Start now"}).click();
  const splitSquat=page.locator(".set-row").filter({has:page.getByText("Bulgarian split squat",{exact:true})});
  await expect(splitSquat.getByText("Target: 8–10 reps")).toBeVisible();
  await expect(splitSquat.getByText(cue)).toBeVisible();
  await expect(splitSquat.getByLabel("Reps",{exact:true})).toHaveValue("8");
  const details=splitSquat.getByRole("button",{name:/Details for set/});
  const setLabel=(await details.getAttribute("aria-label"))!;
  await details.click();
  await splitSquat.getByLabel("Exercise",{exact:true}).fill("Reverse lunge");
  const substituted=page.locator(".set-row").filter({has:page.getByRole("button",{name:setLabel,exact:true})});
  await expect(substituted.getByText("Reverse lunge",{exact:true})).toBeVisible();
  await expect(substituted.getByText("Target: 8–10 reps")).toHaveCount(0);
  await expect(substituted.getByText(cue)).toHaveCount(0);
  await expect(splitSquat.getByText(cue)).toBeVisible();
});

test("the template library does not hide saved member templates",async({request})=>{
  await read(request.post("/api/demo-login",{data:{email:"alex@iron.example"}}));
  const {id:club}=await read<{id:string}>(request.post("/api/create-club",{data:{name:`Template count ${randomUUID().slice(0,8)}`,timezone:"UTC"}}));
  const prescription=[{name:"Bench press",kind:"strength",sets:1,reps:5,rest:90}];
  const names=Array.from({length:61},(_,i)=>`Personal template ${i+1}`);
  for(const name of names)await read(request.post(`/api/template?club=${club}`,{data:{name,exercises:prescription,visibility:"private"}}));
  const {templates}=await read<Dashboard>(request.get(`/api/dashboard?club=${club}`));
  expect(templates.filter(row=>row.library_key)).toHaveLength(12);
  expect(templates.filter(row=>!row.library_key).map(row=>row.name).sort()).toEqual(names.sort());
});

test("same-title previews stay bound to their placement and record the week of Start",async({page})=>{
  const request=page.request;
  await read(request.post("/api/demo-login",{data:{email:"alex@iron.example"}}));
  const {id:club}=await read<{id:string}>(request.post("/api/create-club",{data:{name:`Preview identity ${randomUUID().slice(0,8)}`,timezone:"UTC"}}));
  const post=(action:string,data:object)=>request.post(`/api/${action}?club=${club}`,{data});
  const get=(id:string)=>read<FullWorkout&{performed_at:string}>(request.get(`/api/workout?club=${club}&id=${id}`));
  const {today}=await read<Dashboard>(request.get(`/api/dashboard?club=${club}`));
  const title="Same title";
  const place=(load:number,due:string)=>read<{id:string}>(post("place-workout",{due,source:{name:title,exercises:[{name:"Bench press",kind:"strength",sets:1,reps:5,load,rest:0}]}}));
  const [first,second]=await Promise.all([place(95,today),place(135,DateTime.fromISO(today).plus({days:1}).toISODate()!)]);
  const open=(occurrence:string)=>post("start",{occurrence,title,operation:randomUUID(),units:"imperial",deferStart:true});
  const a=await read<{id:string}>(open(first.id));
  const b=await read<{id:string}>(open(second.id));
  try{
    expect(a.id).not.toBe(b.id);
    expect(await read(open(first.id))).toMatchObject({id:a.id});
    expect(await get(b.id)).toMatchObject({occurrence:second.id,started_at:null,draft:{rows:[{load:135}]}});
    const db=new pg.Client({connectionString:process.env.DATABASE_URL??"postgresql://iron:iron_local@127.0.0.1:54328/iron_society"});
    await db.connect();
    try{await db.query("update workouts set local_date=local_date-7,performed_at=performed_at-interval '7 days' where id=$1",[b.id]);}
    finally{await db.end();}
    const preview=await get(b.id);
    const startedAt=new Date().toISOString();
    await page.goto(`/train/session/${b.id}`);
    await expect(page.getByRole("button",{name:"Start",exact:true})).toBeVisible();
    expect(preview.local_date).not.toBe(today);
    await page.clock.setFixedTime(new Date(startedAt));
    await page.getByRole("button",{name:"Start",exact:true}).click();
    await expect.poll(async()=>(await get(b.id)).started_at).toBe(startedAt);
    expect(await get(b.id)).toMatchObject({local_date:today,performed_at:startedAt,started_at:startedAt,occurrence:second.id});
    const blocked=await open(first.id);
    expect(blocked.status()).toBe(409);
    expect(await blocked.json()).toMatchObject({error:"Finish or resume your active workout first.",details:{activeWorkout:b.id}});
    await page.getByRole("button",{name:"Complete set 1",exact:true}).click();
    await page.getByRole("button",{name:"Finish workout",exact:true}).click();
    await page.getByRole("button",{name:"Confirm Finish",exact:true}).click();
    await page.getByRole("button",{name:"Edit workout",exact:true}).click();
    await expect(page.getByLabel("Workout date")).toHaveValue(today);
    await page.getByLabel("Workout title").fill("Corrected title");
    const correction=page.waitForRequest(req=>new URL(req.url()).pathname==="/api/edit");
    await page.getByRole("button",{name:"Save changes",exact:true}).click();
    expect((await correction).postDataJSON()).not.toHaveProperty("date");
    await expect.poll(async()=>await get(b.id)).toMatchObject({title:"Corrected title",local_date:today,performed_at:startedAt});
  }finally{
    await Promise.all([read(post("discard",{id:a.id})),read(post("discard",{id:b.id}))]);
  }
});

test("refreshing the dashboard after Start does not reload the workout or lose a checked set",async({page})=>{
  const request=page.request;
  await read(request.post("/api/demo-login",{data:{email:"alex@iron.example"}}));
  const {id:club}=await read<{id:string}>(request.post("/api/create-club",{data:{name:`Start refresh ${randomUUID().slice(0,8)}`,timezone:"UTC"}}));
  const post=(action:string,data:object)=>request.post(`/api/${action}?club=${club}`,{data});
  const {id}=await read<{id:string}>(post("start",{title:"Refresh while logging",units:"imperial",operation:randomUUID(),
    deferStart:true,exercises:[{name:"Bench press",kind:"strength",sets:1,reps:5,load:95,rest:0}]}));
  try{
    await page.goto(`/train/session/${id}`);
    const start=page.getByRole("button",{name:"Start",exact:true});
    await expect(start).toBeEnabled();
    let reloads=0;
    page.on("request",req=>{if(new URL(req.url()).pathname==="/api/workout")reloads++;});
    const refreshed=page.waitForResponse(async response=>new URL(response.url()).pathname==="/api/dashboard"&&
      response.ok()&&(await response.json() as Dashboard).running?.started===true);
    await start.click();
    await page.getByRole("button",{name:"Complete set 1",exact:true}).click();
    await refreshed;
    const load=()=>read<FullWorkout>(request.get(`/api/workout?club=${club}&id=${id}`));
    await expect.poll(async()=>(await load()).draft.rows[0].done).toBe(true);
    await expect(page.getByRole("button",{name:"Uncheck set 1",exact:true})).toBeVisible();
    expect(reloads).toBe(0);
  }finally{
    await read(post("discard",{id}));
  }
});

test("a rejected Start in another club does not restart the draft on reopen",async({page})=>{
  const request=page.request;
  await read(request.post("/api/demo-login",{data:{email:"alex@iron.example"}}));
  const {clubs}=await read<Bootstrap>(request.get("/api/bootstrap"));
  const other=clubs.find(item=>item.name==="Foundry Athletics")!.id;
  const {id:club}=await read<{id:string}>(request.post("/api/create-club",{data:{name:`Start retry ${randomUUID().slice(0,8)}`,timezone:"UTC"}}));
  const post=(clubId:string,name:string,data:object)=>request.post(`/api/${name}?club=${clubId}`,{data});
  const open=(clubId:string,title:string,deferStart:boolean)=>read<{id:string}>(post(clubId,"start",{title,units:"imperial",operation:randomUUID(),deferStart}));
  const draft=await open(club,"Waiting workout",true);
  const active=await open(other,"Active elsewhere",false);
  try{
    await page.goto(`/train/session/${draft.id}`);
    const start=page.getByRole("button",{name:"Start",exact:true});
    await start.click();
    await expect(page.locator(".workout").getByRole("alert")).toHaveText("Finish or resume your active workout first.");
    await expect(page.getByText("ELAPSED TIME",{exact:true})).toHaveCount(0);
    await read(post(other,"discard",{id:active.id}));
    await page.reload();
    await expect(start).toBeEnabled();
    const load=()=>read<FullWorkout>(request.get(`/api/workout?club=${club}&id=${draft.id}`));
    expect((await load()).started_at).toBeNull();
    await start.click();
    await expect.poll(async()=>(await load()).started_at).not.toBeNull();
  }finally{
    await post(other,"discard",{id:active.id});
    await read(post(club,"discard",{id:draft.id}));
  }
});

test("Train offers Resume for both standalone drafts",async({page})=>{
  await read(page.request.post("/api/demo-login",{data:{email:"alex@iron.example"}}));
  const {id:club}=await read<{id:string}>(page.request.post("/api/create-club",{data:{name:`Quick log drafts ${randomUUID().slice(0,8)}`,timezone:"UTC"}}));
  const post=(name:string,data:object)=>page.request.post(`/api/${name}?club=${club}`,{data});
  const drafts=await Promise.all(["Draft A","Draft B"].map(async title=>({title,...await read<{id:string}>(post("start",{title,units:"imperial",operation:randomUUID(),deferStart:true}))})));
  try{
    await page.goto(`/home/club/${club}`);
    await expect(page.getByRole("heading",{name:"Welcome back, Alex."})).toBeVisible();
    await page.getByRole("navigation",{name:"Primary",exact:true}).getByRole("link",{name:"Train",exact:true}).click();
    const list=page.getByRole("region",{name:"Unfinished workouts"});
    for(const draft of drafts)await expect(list.getByRole("link",{name:`Resume ${draft.title}`,exact:true})).toHaveAttribute("href",`/train/session/${draft.id}`);
    await list.getByRole("link",{name:"Resume Draft A",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Draft A",exact:true})).toBeVisible();
    await expect(page.getByRole("button",{name:"Start",exact:true})).toBeVisible();
  }finally{
    await Promise.all(drafts.map(draft=>read(post("discard",{id:draft.id}))));
  }
});

test("Home designer saves a template and places flexible workouts with safe calendar edits",async({page,playwright,baseURL})=>{
  await page.setViewportSize({width:360,height:800});
  const client=page.request;
  await read(client.post("/api/demo-login",{data:{email:"alex@iron.example"}}));
  const clubName=`Designer ${randomUUID().slice(0,8)}`;
  const {id:club}=await read<{id:string}>(client.post("/api/create-club",{data:{name:clubName,timezone:"UTC"}}));
  const endpoint=(name:string)=>`/api/${name}?club=${club}`;
  const dashboard=()=>read<Dashboard>(client.get(endpoint("dashboard")));
  const post=(name:string,data:object)=>client.post(endpoint(name),{data});
  const {today}=await dashboard();
  const tuesday=DateTime.fromISO(today).startOf("week").plus({weeks:1,days:1}).toISODate()!;
  const thursday=DateTime.fromISO(tuesday).plus({days:2}).toISODate()!;
  const title="Bench and intervals";
  await page.goto("/home");
  await page.getByRole("button",{name:"More",exact:true}).click();
  await page.locator(".more-menu").getByRole("combobox").selectOption({label:clubName});
  const launch=page.locator(".hero").getByRole("link",{name:"Start workout",exact:true});
  await launch.focus();
  await page.keyboard.press("Enter");
  const designer=page.locator(".editor-panel");
  await expect(designer.getByRole("heading",{name:"Design a workout"})).toBeFocused();
  await designer.getByLabel("Workout name").fill(title);
  await designer.getByLabel("Fixed load (lb)").fill("115");
  await designer.getByRole("button",{name:"Add cardio"}).click();
  const cardio=designer.getByRole("group",{name:/Cardio prescription/});
  await cardio.getByLabel("Movement").fill("Run");
  await cardio.getByLabel("Distance (mi)").fill("1");
  await cardio.getByLabel("Duration (seconds)").fill("600");
  await cardio.getByLabel("Target pace").fill("10:00/mi");
  await cardio.getByLabel("Rest (seconds)").fill("30");
  const other=await read<{id:string}>(post("start",{title:"Already active",operation:randomUUID(),units:"imperial"}));
  try{
    await designer.getByRole("button",{name:"Start now",exact:true}).click();
    await expect(designer.getByRole("alert")).toContainText("Finish or resume your active workout first.");
    await expect(designer.getByRole("alert").getByRole("link",{name:"Resume workout"})).toHaveAttribute("href",`/train/session/${other.id}`);
    await expect(page).toHaveURL(/\/design$/);
    await expect(designer.getByLabel("Workout name")).toHaveValue(title);
    await expect(cardio.getByLabel("Duration (seconds)")).toHaveValue("600");
  }finally{await read(post("discard",{id:other.id}));}
  const bootstrap=await read<Bootstrap>(client.get("/api/bootstrap"));
  const differentClub=bootstrap.clubs.find(c=>c.name==="Foundry Athletics")!;
  const inOtherClub=(name:string,data:object)=>client.post(`/api/${name}?club=${differentClub.id}`,{data});
  const remote=await read<{id:string}>(inOtherClub("start",{title:"Active in another club",operation:randomUUID(),units:"imperial"}));
  try{
    await designer.getByLabel("Workout date").fill(tuesday);
    await designer.getByRole("button",{name:"Start now",exact:true}).click();
    await designer.getByRole("alert").getByRole("link",{name:"Resume workout"}).click();
    await expect(page.getByRole("heading",{name:"Active in another club"})).toBeVisible();
    await page.goto(`/home/club/${differentClub.id}`);
    await page.goto("/design");
    await expect(designer.getByLabel("Workout name")).toHaveValue("");
    await page.goto(`/home/club/${club}`);
    await launch.click();
    await expect(designer.getByLabel("Workout name")).toHaveValue(title);
    await expect(designer.getByLabel("Workout date")).toHaveValue(tuesday);
    await expect(cardio.getByLabel("Duration (seconds)")).toHaveValue("600");
  }finally{await read(inOtherClub("discard",{id:remote.id}));}
  await designer.getByLabel("Template visibility").selectOption("club");
  await designer.getByRole("button",{name:"Save template"}).click();
  await expect(designer.getByRole("status")).toHaveText("Template saved.");
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(360);
  let template=(await dashboard()).templates.find(t=>t.name===title)!;
  expect(template).toMatchObject({visibility:"club",exercises:[{load:115},{distance:1,seconds:600,pace:"10:00/mi",rest:30}]});
  await cardio.getByLabel("Duration (seconds)").fill("620");
  await page.reload();
  await expect(designer.getByRole("heading",{name:"Edit template"})).toBeVisible();
  await expect(cardio.getByLabel("Duration (seconds)")).toHaveValue("620");
  await designer.getByRole("button",{name:"Save template"}).click();
  await expect(designer.getByRole("status")).toHaveText("Template saved.");
  const templates=(await dashboard()).templates.filter(t=>t.name===title);
  expect(templates).toMatchObject([{id:template.id,version:template.version+1,exercises:[{load:115},{seconds:620}]}]);
  template=templates[0];
  const outsider=await playwright.request.newContext({baseURL});
  try{
    await read(outsider.post("/api/demo-login",{data:{email:"bea@iron.example"}}));
    const {path}=await read<{path:string}>(post("invite",{}));
    await read(outsider.post("/api/accept-invite",{data:{token:path.split("/").at(-1)}}));
    expect((await read<Dashboard>(outsider.get(endpoint("dashboard")))).templates.filter(row=>!row.library_key)).toMatchObject([{id:template.id}]);
  }finally{await outsider.dispose();}
  await designer.getByLabel("Workout date").fill(tuesday);
  await designer.getByRole("button",{name:"Place on calendar"}).click();
  const chip=page.locator(".mobile-agenda").getByRole("button",{name:title,exact:true});
  await expect(chip).toBeVisible();
  await chip.click();
  const details=page.locator(".edit-occurrence");
  await details.getByLabel("New date").fill(thursday);
  await details.getByRole("button",{name:"Reschedule"}).click();
  await expect(chip.locator("xpath=ancestor::section").getByRole("heading")).toContainText("Thu");
  let placed=(await dashboard()).occurrences.find(o=>o.title===title)!;
  expect(placed).toMatchObject({due:thursday,original_due:thursday,flexible:true});
  await chip.click();
  await details.getByRole("button",{name:"Remove from calendar"}).click();
  await expect(chip).toHaveCount(0);
  await page.getByRole("link",{name:"Browse templates"}).click();
  const row=page.locator("details").filter({has:page.getByText(title,{exact:true})});
  await row.locator("summary").click();
  await row.getByRole("button",{name:"Edit",exact:true}).click();
  await page.locator(".editor-panel").getByLabel("Template name").fill("Unsaved edit");
  await row.getByRole("button",{name:"Duplicate",exact:true}).click();
  const copy=page.locator(".editor-panel");
  await expect(copy.getByLabel("Template name")).toHaveValue(`${title} (copy)`);
  await copy.getByRole("button",{name:"Save template"}).click();
  await expect(page.getByText(`${title} (copy)`,{exact:true})).toBeVisible();
  expect((await dashboard()).templates.find(t=>t.id===template.id)).toMatchObject({name:title,version:template.version});
  await row.getByLabel("Workout date").fill(tuesday);
  await row.getByRole("button",{name:"Place on calendar"}).click();
  await chip.click();
  await details.getByRole("button",{name:"Start workout",exact:true}).click();
  await expect(page).toHaveURL(/\/train\/session\//);
  const id=page.url().split("/").at(-1)!;
  const loadWorkout=()=>read<FullWorkout>(client.get(`${endpoint("workout")}&id=${id}`));
  const draft=await loadWorkout();
  expect(draft.started_at).toBeNull();
  await expect(page.getByText("ELAPSED TIME",{exact:true})).toHaveCount(0);
  placed=(await dashboard()).occurrences.find(o=>o.title===title)!;
  expect(placed.started).toBeNull();
  await read(post("move",{id:placed.id,version:placed.version,due:thursday}));
  await page.reload();
  await expect(page.getByRole("button",{name:"Start",exact:true})).toBeVisible();
  await expect(page.getByText("ELAPSED TIME",{exact:true})).toHaveCount(0);
  await page.getByRole("button",{name:"Start",exact:true}).click();
  await expect(page.getByText("ELAPSED TIME",{exact:true})).toBeVisible();
  await expect.poll(async()=>(await loadWorkout()).started_at).not.toBeNull();
  const active=await loadWorkout();
  expect(active.draft.rows.map(r=>r.exercise)).toContain("Run");
  const blocked=async()=>{
    placed=(await dashboard()).occurrences.find(o=>o.title===title)!;
    expect((await post("remove-placement",{id:placed.id,version:placed.version})).status()).toBe(409);
    expect((await post("move",{id:placed.id,version:placed.version,due:thursday})).status()).toBe(404);
  };
  await blocked();
  await read(post("finish",{id,version:active.version,operation:randomUUID(),visibility:"private",
    draft:{...active.draft,rows:active.draft.rows.map((r,i)=>({...r,done:i===0}))}}));
  await blocked();
  await read(post("delete-template",{id:template.id,version:template.version}));
  expect((await dashboard()).occurrences.find(o=>o.id===placed.id)?.completed).toBe(id);
  await page.goto("/design");
  await expect(designer.getByLabel("Workout name")).toHaveValue("");
  await designer.getByLabel("Workout name").fill("Design to discard");
  await designer.getByRole("button",{name:"Discard design"}).click();
  await page.reload();
  await expect(designer.getByLabel("Workout name")).toHaveValue("");
});

for(const viewport of [{width:360,height:800,name:"mobile"},{width:1440,height:900,name:"desktop"}]){
  test(`planning and calendar regressions · ${viewport.name}`,async({page,playwright,baseURL})=>{
    await page.setViewportSize({width:viewport.width,height:viewport.height});
    const author=await playwright.request.newContext({baseURL});
    const member=page.request;
    await read(author.post("/api/demo-login",{data:{email:"alex@iron.example"}}));
    await read(member.post("/api/demo-login",{data:{email:"bea@iron.example"}}));
    const {actor}=await read<Bootstrap>(member.get("/api/bootstrap"));
    const profile=actor!;
    const updateUnits=(units:typeof profile.units)=>read(member.post("/api/profile",{data:{...profile,units}}));
    const clubName=`Planning ${randomUUID().slice(0,8)}`;
    const {id:club}=await read<{id:string}>(author.post("/api/create-club",{data:{name:clubName,timezone:"America/Los_Angeles"}}));
    const post=(path:string,data:object,isAuthor=false)=>(isAuthor?author:member).post(`/api/${path}?club=${club}`,{data});
    const {path}=await read<{path:string}>(post("invite",{},true));
    await read(member.post("/api/accept-invite",{data:{token:path.split("/").at(-1)}}));
    const dashboard=()=>read<Dashboard>(member.get(`/api/dashboard?club=${club}`));
    const initial=await dashboard();
    const monday=DateTime.fromISO(initial.today).startOf("week").plus({weeks:1});
    const tuesday=monday.plus({days:1}).toISODate()!;
    const wednesday=monday.plus({days:2}).toISODate()!;
    const title="Three-day strength";
    const lift=(name:string,load?:number)=>({kind:"strength",name,sets:3,reps:5,rest:75,load});
    const exercises=[lift("Bench press"),lift("Deadlift",110),lift("Overhead press",100)];
    const input={title,start:monday.toISODate(),weeks:2,weekdays:[1,2,3],exercises};
    const {id:v1}=await read<{id:string}>(post("publish",input,true));
    const capture=async(name:string)=>{
      const folder=process.env.IRON_FIXED_SCREENSHOTS;
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(viewport.width);
      if(folder)await page.screenshot({path:join(folder,`${viewport.name}-${name}.png`),animations:"disabled"});
    };
    const button=(name:string)=>page.getByRole("button",{name,exact:true});
    const nav=page.getByRole("navigation",{name:viewport.name==="mobile"?"Mobile navigation":"Primary",exact:true});
    const go=async(name:string)=>nav.getByRole("link",{name,exact:true}).click();
    try{
      await updateUnits("imperial");
      await read(post("join-plan",{id:v1,overrides:{"bench-press":135,deadlift:150}}));
      await updateUnits("metric");
      await page.goto("/train");
      if(viewport.name==="mobile")await button("More").click();
      const switcher=viewport.name==="mobile"?page.locator(".more-menu").getByRole("combobox"):page.getByLabel("Switch club",{exact:true});
      await switcher.selectOption({label:clubName});
      await go("Train");await button("Templates").click();await button("New template").click();
      const editor=page.locator(".editor-panel");
      await expect(editor.getByRole("heading",{name:"New template"})).toBeFocused();
      await expect(editor.getByRole("heading",{name:"New template"})).toBeInViewport();
      await editor.getByLabel("Template name").fill("Validation check");
      const sets=editor.getByLabel("Sets",{exact:true});
      await sets.fill("1.5");
      await button("Save template").click();
      expect(await sets.evaluate(input=>(input as HTMLInputElement).validity.stepMismatch)).toBe(true);
      await expect(sets).toBeFocused();
      await capture("template-validation");
      const rejected=await post("template",{name:"Validation check",visibility:"private",exercises:[{...exercises[0],sets:1.5}]});
      expect(rejected.status()).toBe(400);
      expect(await rejected.json()).toEqual({error:"Exercise 1: Sets or repeats must be a whole number."});
      await sets.fill("1");
      await editor.getByLabel("Rest (seconds)",{exact:true}).fill("0");
      const saved=page.waitForResponse(response=>new URL(response.url()).pathname==="/api/template"&&response.ok());
      await button("Save template").click();
      await saved;
      await expect.poll(async()=>(await dashboard()).templates.find(row=>row.name==="Validation check")?.exercises[0].rest).toBe(0);
      await go("Calendar");await button("Next week").click();
      const grid=page.locator(viewport.name==="mobile"?".mobile-agenda":".week-grid");
      const sessions=grid.getByRole("button",{name:title,exact:true});
      const details=page.locator(".edit-occurrence");
      const date=details.getByLabel("New date");
      const copy=details.locator("details");
      await expect(sessions).toHaveCount(3);
      await sessions.first().click();
      await expect(details.getByRole("heading",{name:title})).toBeFocused();
      await expect(details.getByRole("heading",{name:title})).toBeInViewport();
      await date.fill(tuesday);
      await button("Reschedule").click();
      await expect(details.getByRole("alert")).toContainText("overlaps");
      await copy.locator("summary").click();
      await copy.getByLabel("Copy date").fill(tuesday);
      await sessions.last().click();
      await expect(date).toHaveValue(wednesday);
      await expect(details.getByRole("alert")).toHaveCount(0);
      await expect(details.getByLabel("Schedule despite overlap")).toHaveCount(0);
      await expect(copy).toHaveJSProperty("open",false);
      await copy.locator("summary").click();
      await expect(copy.getByLabel("Copy date")).toHaveValue("");
      await button("Today").click();
      await expect(details).toHaveCount(0);
      await button("Next week").click();
      await sessions.last().click();
      await button("Skip session").click();
      const skipped=grid.getByRole("button",{name:`${title} Skipped`,exact:true});
      await expect(skipped).toHaveClass(/skipped/);
      await skipped.scrollIntoViewIfNeeded();
      await capture("skipped-chip");
      await skipped.click();
      await expect(details.getByText("Skipped",{exact:true})).toBeVisible();
      await expect(details.getByRole("heading",{name:title})).toBeInViewport();
      await capture("skipped-details");
      const current=await dashboard();
      const plan=current.plans.find(row=>row.id===v1)!;
      await read(post("publish",{...input,plan:plan.plan,expectedVersion:1,lighter:[2],exercises:[{...exercises[0],sets:4,rest:90},...exercises.slice(1)]},true));
      await go("Train");
      await page.getByText("Existing club plans",{exact:true}).click();
      const v2=page.locator("details.plan-row").filter({hasText:`${title} · v2`});
      await v2.locator(":scope > summary").click();
      const diff=v2.locator(".plan-diff");
      await expect(diff).toContainText("Rest: 75s");
      await expect(diff).toContainText("Rest: 90s");
      await expect(diff).toContainText("Lighter weeks: None");
      await expect(diff).toContainText("Lighter weeks: 2");
      await diff.scrollIntoViewIfNeeded();
      await capture("v2-diff");
      await v2.getByText("Set personal loads",{exact:true}).click();
      await expect(v2.getByLabel("1. Bench press (kg)",{exact:true})).toHaveValue("61.235");
      const deadlift=v2.getByLabel("2. Deadlift (kg)",{exact:true});
      await expect(deadlift).not.toHaveValue("");
      await deadlift.scrollIntoViewIfNeeded();
      await capture("v2-prefilled");
      await deadlift.clear();
      await v2.getByLabel(/Replace my unmodified future sessions/).check();
      await button("Switch to v2").click();
      await expect(v2).toContainText("Joined");
      await go("Calendar");
      if(await page.locator(".calendar-toolbar h2").textContent()!==`${monday.toFormat("LLLL d")} – ${monday.plus({days:6}).toFormat("LLL d")}`)await button("Next week").click();
      await sessions.first().click();
      await expect(details).toContainText("Bench press · 4 × 5 at 61.2 kg · Manual override");
      await expect(details).toContainText("Deadlift · 3 × 5 at 49.9 kg");
      await expect(details).toContainText("Overhead press · 3 × 5 at 45.4 kg");
      await expect(details.getByRole("heading",{name:title})).toBeInViewport();
      await capture("v2-preserved-loads");
      await skipped.click();
      await expect(details).toContainText("Bench press · 3 × 5 at 135 lb · Manual override");
    }finally{
      await updateUnits(profile.units);
      await author.dispose();
    }
  });
}

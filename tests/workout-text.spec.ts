import { expect,test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import type { Bootstrap,FullWorkout } from "../lib/view";

test("plan and log with plain text, keyboard review and confirmation at 360px",async({page})=>{
  await page.setViewportSize({width:360,height:800});
  const request=page.request;
  expect((await request.post("/api/demo-login",{data:{email:"eli@iron.example"}})).ok()).toBe(true);
  const {workoutText}=await (await request.get("/api/bootstrap")).json() as Bootstrap;
  expect(workoutText).toBe(true);
  const create=await request.post("/api/create-club",{data:{name:`Text entry ${randomUUID().slice(0,8)}`,timezone:"UTC"}});
  expect(create.ok()).toBe(true);
  const {id:club}=await create.json() as {id:string};
  await page.goto(`/home/club/${club}`);
  await page.getByRole("main").getByRole("link",{name:"Start workout",exact:true}).press("Enter");
  const conversion=page.getByRole("region",{name:"Conversion preview"});
  await page.getByLabel("Workout plan notes").fill("bench 2x5 @185, rows 3x10, 2 mi easy run; unclear");
  await page.getByRole("button",{name:"Convert notes"}).press("Enter");
  await expect(conversion).toContainText("unclear");
  await expect(conversion).toContainText("Run");
  await expect(page.getByLabel("Movement")).toHaveCount(1);
  await conversion.getByRole("button",{name:"Replace exercises with preview"}).press("Enter");
  await expect(page.getByLabel("Workout plan notes")).toHaveValue("unclear");
  await expect(page.getByLabel("Movement")).toHaveCount(3);
  await expect(page.getByLabel("Fixed load (lb)").first()).toHaveValue("185");
  await expect(page.getByLabel("Distance (mi)")).toHaveValue("2");
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.getByLabel("Workout name").fill("Plain text workout");
  await page.getByRole("button",{name:"Start now"}).press("Enter");
  await expect(page.getByRole("button",{name:"Start",exact:true})).toBeEnabled();
  const id=new URL(page.url()).pathname.split("/").at(-1)!;
  const load=async()=>(await (await request.get(`/api/workout?club=${club}&id=${id}`)).json()) as FullWorkout;
  try{
    await page.getByRole("button",{name:"Start",exact:true}).press("Enter");
    await page.getByLabel("Workout result notes").fill("bench 185x5,4; deadlift 205x3; 2 mi easy run");
    await page.getByRole("button",{name:"Convert notes"}).press("Enter");
    await expect(conversion).toContainText("Deadlift");
    await expect(conversion).toContainText("missing or ambiguous");
    expect((await load()).draft.rows.some(row=>row.done)).toBe(false);
    await expect(page.getByRole("button",{name:"Uncheck set 1",exact:true})).toHaveCount(0);
    await conversion.getByRole("button",{name:"Apply results to workout"}).press("Enter");
    await expect(page.getByLabel("Workout result notes")).toHaveValue("2 mi easy run");
    await expect(page.getByRole("button",{name:"Uncheck set 1",exact:true})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await expect.poll(async()=>(await load()).draft.rows.filter(row=>row.done).map(row=>[row.exercise,row.reps]))
      .toEqual([["Bench press",5],["Bench press",4],["Deadlift",3]]);
    await page.getByLabel("Workout result notes").press("End");
    await page.keyboard.type(" in 20 min");
    await page.getByRole("button",{name:"Convert notes"}).press("Enter");
    await conversion.getByRole("button",{name:"Apply results to workout"}).press("Enter");
    await expect(page.getByLabel("Workout result notes")).toHaveValue("");
    await expect.poll(async()=>(await load()).draft.rows.filter(row=>row.done).map(row=>[row.exercise,row.kind==="cardio"?row.seconds:row.reps]))
      .toEqual([["Bench press",5],["Bench press",4],["Run",1200],["Deadlift",3]]);
    expect((await load()).status).toBe("active");
    await page.getByRole("button",{name:"Finish workout",exact:true}).press("Enter");
    await page.getByRole("button",{name:"Confirm Finish"}).press("Enter");
    await expect(page.getByRole("heading",{name:"Session summary"})).toBeVisible();
  }finally{await request.post(`/api/discard?club=${club}`,{data:{id}});}
});

test("clarification replies preserve original notes and update both previews before applying at 360px",async({page})=>{
  await page.setViewportSize({width:360,height:800});
  await page.context().setExtraHTTPHeaders({"X-Forwarded-For":"192.0.2.93"});
  const request=page.request;
  expect((await request.post("/api/demo-login",{data:{email:"eli@iron.example"}})).ok()).toBe(true);
  const create=await request.post("/api/create-club",{data:{name:`Clarifications ${randomUUID().slice(0,8)}`,timezone:"UTC"}});
  expect(create.ok()).toBe(true);
  const {id:club}=await create.json() as {id:string};
  await page.goto(`/home/club/${club}`);
  await page.getByRole("main").getByRole("link",{name:"Start workout",exact:true}).press("Enter");
  const preview=page.getByRole("region",{name:"Conversion preview"});
  const reply=page.getByLabel("Clarification reply");
  const clarify=async(text:string)=>{
    await reply.fill(text);
    await page.getByRole("button",{name:"Send clarification"}).press("Enter");
  };
  const planNotes=page.getByLabel("Workout plan notes"),plan="bench 2x5 @185; some rows; overhead";
  await planNotes.fill(plan);
  await page.getByRole("button",{name:"Convert notes"}).press("Enter");
  await clarify("some rows means barbell row 3x10 @95");
  await expect(preview).toContainText("Could not read: overhead");
  await expect(preview).not.toContainText("Could not read: some rows");
  await expect(planNotes).toHaveValue(plan);
  await expect(page.getByLabel("Movement")).toHaveCount(1);
  await preview.getByRole("button",{name:"Replace exercises with preview"}).press("Enter");
  await expect(page.getByLabel("Movement")).toHaveCount(2);
  await expect(preview.getByRole("list",{name:"Clarification replies"})).toContainText("some rows means barbell row 3x10 @95");
  await clarify("overhead means strict overhead press 3x8 @65");
  await expect(preview.getByRole("list",{name:"Clarification replies"}).getByRole("listitem")).toHaveCount(2);
  await expect(preview).toContainText("Clarifications resolved");
  await expect(preview).toContainText("Bench press");
  await expect(planNotes).toHaveValue(plan);
  await expect(page.getByLabel("Movement")).toHaveCount(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await preview.getByRole("button",{name:"Replace exercises with preview"}).press("Enter");
  await expect(page.getByLabel("Movement")).toHaveCount(3);
  await page.getByLabel("Workout name").fill("Clarified workout");
  await page.getByRole("button",{name:"Start now"}).press("Enter");
  await expect(page.getByRole("button",{name:"Start",exact:true})).toBeEnabled();
  const id=new URL(page.url()).pathname.split("/").at(-1)!;
  const load=async()=>(await (await request.get(`/api/workout?club=${club}&id=${id}`)).json()) as FullWorkout;
  try{
    await page.getByRole("button",{name:"Start",exact:true}).press("Enter");
    const logNotes=page.getByLabel("Workout result notes"),log="bench 185x5; 2 mi easy run";
    await logNotes.fill(log);
    await page.getByRole("button",{name:"Convert notes"}).press("Enter");
    await expect(preview).toContainText("Needs clarification");
    const context="The run was on the track.";
    await clarify(context);
    await expect(preview.getByRole("list",{name:"Clarification replies"})).toContainText(context);
    await expect(logNotes).toHaveValue(log);
    expect((await load()).draft.rows.some(row=>row.done)).toBe(false);
    await reply.fill("The run took 20 minutes.");
    await preview.getByRole("button",{name:"Apply results to workout"}).press("Enter");
    await expect(reply).toHaveValue("The run took 20 minutes.");
    await expect(preview.getByRole("list",{name:"Clarification replies"})).toContainText(context);
    await expect(logNotes).toHaveValue("2 mi easy run");
    await expect(preview.getByRole("button",{name:"Apply results to workout"})).toHaveCount(0);
    const sent=page.waitForRequest(r=>r.method()==="POST"&&new URL(r.url()).pathname==="/api/workout-text");
    await clarify("The run took 20 minutes.");
    expect((await sent).postDataJSON()).toMatchObject({text:"2 mi easy run",clarification:{replies:[context,"The run took 20 minutes."],previous:{exercises:[]}}});
    await expect(preview).toContainText("1200s");
    await expect(logNotes).toHaveValue("2 mi easy run");
    await expect.poll(async()=>(await load()).draft.rows.filter(row=>row.done).map(row=>row.exercise)).toEqual(["Bench press"]);
    await preview.getByRole("button",{name:"Apply results to workout"}).press("Enter");
    await expect.poll(async()=>(await load()).draft.rows.filter(row=>row.done).map(row=>[row.exercise,row.kind==="cardio"?row.seconds:row.reps]))
      .toEqual([["Bench press",5],["Run",1200]]);
  }finally{await request.post(`/api/discard?club=${club}`,{data:{id}});}
});

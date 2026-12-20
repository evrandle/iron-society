import { expect,test } from "@playwright/test";
import { spawn } from "node:child_process";
import { createHmac,randomBytes,randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import type { Bootstrap,FullWorkout } from "../lib/view";

test("verify a phone with the keyboard and log signed workout texts at 360px",async({page})=>{
  const origin="http://localhost:3100",token="sms-test-token",to="+12025550100",phone="+12025550183";
  const server=spawn(process.execPath,[require.resolve("next/dist/bin/next"),"start","--hostname","127.0.0.1","--port","0"],{
    env:{...process.env,IRON_DEMO:"1",IRON_EMAIL_MODE:"sandbox",IRON_SMS_MODE:"fake",IRON_LLM_MODE:"fake",IRON_PUBLIC_URL:origin,TWILIO_AUTH_TOKEN:token,TWILIO_FROM_NUMBER:to},
    stdio:["ignore","pipe","pipe"],
  });
  let output="";
  server.stdout.on("data",chunk=>{output+=chunk;});
  const base=async()=>{
    await expect.poll(()=>output.includes("Ready in")).toBe(true);
    return output.match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)/)![1];
  };
  try{
    const url=await base();
    await page.setViewportSize({width:360,height:800});
    const post=(action:string,data:unknown)=>page.request.post(`${url}/api/${action}`,{data,headers:{"X-Forwarded-For":"192.0.2.31"}});
    expect((await post("demo-login",{email:"eli@iron.example"})).status()).toBe(200);
    const openClub=async(name:string)=>{
      const created=await post("create-club",{name:`${name} ${randomUUID().slice(0,8)}`,timezone:"Pacific/Honolulu"});
      expect(created.status()).toBe(200);
      return (await created.json() as {id:string}).id;
    };
    const otherClub=await openClub("Other SMS Club");
    const club=await openClub("SMS Club");
    const startElsewhere=()=>page.request.post(`${url}/api/start?club=${otherClub}`,{data:{
      operation:randomUUID(),title:"Running in another club",units:"imperial",
      exercises:[{name:"Bench press",kind:"strength",sets:1,reps:5}]
    }});
    const send=async(body:string,{from=phone,sid="SM"+randomBytes(16).toString("hex"),valid=true}={})=>{
      const form={Body:body,From:from,MessageSid:sid,To:to};
      const signed=origin+"/api/sms/inbound"+Object.entries(form).map(([key,value])=>key+value).join("");
      const signature=createHmac("sha1",token).update(signed).digest("base64");
      return page.request.post(url+"/api/sms/inbound",{
        form,headers:{"X-Twilio-Signature":valid?signature:"bad"}
      });
    };
    expect((await send("bench 185x5",{valid:false})).status()).toBe(403);
    expect(await (await send("bench 185x5")).text()).toContain("Add and verify your number");
    expect(await (await send("HELP")).text()).toContain("Reply STOP");
    expect(await (await send("STOP")).text()).not.toContain("<Message>");
    await page.goto(`${url}/home/club/${club}`);
    await expect(page.getByRole("heading",{name:"Welcome back, Eli."})).toBeVisible();
    await page.getByRole("button",{name:"More",exact:true}).press("Enter");
    await page.getByRole("link",{name:"Settings",exact:true}).press("Enter");
    const region=page.locator("section").filter({has:page.getByRole("heading",{name:"Log workouts by text"})});
    await expect(region.getByRole("link",{name:"Privacy Policy"})).toHaveAttribute("href","/privacy");
    await expect(region.getByRole("link",{name:"Terms of Service"})).toHaveAttribute("href","/terms");
    await region.getByLabel("Phone number").fill(phone);
    await region.getByRole("button",{name:"Send verification text"}).press("Enter");
    const verification=region.getByLabel("Verification code");
    await expect(verification).toBeFocused();
    await expect.poll(()=>output.match(/Verification code: (\d{6})/)?.[1]).toMatch(/^\d{6}$/);
    const code=output.match(/Verification code: (\d{6})/)![1];
    expect(output).not.toContain(phone);
    await verification.fill(code);
    await verification.press("Enter");
    await expect(region).toContainText("Verified number: •••• 0183");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    const runningResponse=await startElsewhere();
    expect(runningResponse.status()).toBe(200);
    const running=await runningResponse.json() as {id:string};
    const sid="SM"+randomBytes(16).toString("hex");
    const response=await send("bench 185x5x3; unclear <&",{sid});
    expect(response.status()).toBe(200);
    const message=await response.text();
    expect(message).toContain("Logged 3 set(s)");
    expect(message).toContain("unclear &lt;&amp;");
    const id=message.match(/\/train\/session\/([\w-]+)/)![1];
    const load=async(id:string)=>(await (await page.request.get(`${url}/api/workout?club=${club}&id=${id}`)).json()) as FullWorkout&{performed_at:string};
    const {actor}=await (await page.request.get(url+"/api/bootstrap")).json() as Bootstrap;
    const completed=await load(id);
    expect(completed).toMatchObject({status:"completed",visibility:actor?.sharing});
    expect(completed).toMatchObject({started_at:completed.performed_at,finished_at:completed.performed_at});
    expect(completed.local_date).toBe(DateTime.fromISO(completed.performed_at,{zone:"Pacific/Honolulu"}).toISODate());
    expect(completed.draft.rows.filter(row=>row.done)).toHaveLength(3);
    expect(await (await send("bench 185x5x3; unclear <&",{sid})).text()).not.toContain("<Message>");
    const discardElsewhere=()=>page.request.post(`${url}/api/discard?club=${otherClub}`,{data:{id:running.id}});
    expect((await discardElsewhere()).status()).toBe(200);
    const draftResponse=await page.request.post(`${url}/api/start?club=${club}`,{data:{
      operation:randomUUID(),title:"Draft for SMS",units:"imperial",deferStart:true,
      exercises:[{name:"Bench press",kind:"strength",sets:2,reps:5}]
    }});
    expect(draftResponse.status()).toBe(200);
    const draft=await draftResponse.json() as {id:string};
    expect(await (await send("bench 155x5; barbell row 95x8")).text()).toContain("Added to unfinished workout: 2 set(s)");
    expect(await load(draft.id)).toMatchObject({status:"active",started_at:null,draft:{rows:[
      {exercise:"Bench press",done:true,load:155},{exercise:"Bench press",done:false},{exercise:"Barbell row",done:true,load:95}
    ]}});
    expect((await page.request.post(`${url}/api/discard?club=${club}`,{data:{id:draft.id}})).status()).toBe(200);
    const placed=await page.request.post(`${url}/api/place-workout?club=${club}`,{data:{
      due:completed.local_date,source:{name:"Planned for SMS",exercises:[{name:"Bench press",kind:"strength",sets:2,reps:5}]}
    }});
    expect(placed.status()).toBe(200);
    const planned=await placed.json() as {id:string};
    const nextRunningResponse=await startElsewhere();
    expect(nextRunningResponse.status()).toBe(200);
    const nextRunning=await nextRunningResponse.json() as {id:string};
    const plannedMessage=await (await send("bench 165x5")).text();
    expect(plannedMessage).toContain("Added to unfinished workout: 1 set(s)");
    const plannedId=plannedMessage.match(/\/train\/session\/([\w-]+)/)![1];
    expect(await load(plannedId)).toMatchObject({status:"active",started_at:null,occurrence:planned.id,draft:{rows:[
      {exercise:"Bench press",done:true,load:165},{exercise:"Bench press",done:false}
    ]}});
    expect((await page.request.post(`${url}/api/discard?club=${otherClub}`,{data:{id:nextRunning.id}})).status()).toBe(200);
    await region.getByRole("button",{name:"Remove phone number"}).press("Enter");
    await expect(region.getByLabel("Phone number")).toBeVisible();
    expect(await (await send("bench 185x5")).text()).toContain("Add and verify your number");
    const beforeReview=await load(plannedId);
    const nextDay=DateTime.fromISO(beforeReview.local_date,{zone:"Pacific/Honolulu"}).plus({days:1}).toUTC().toISO()!;
    const reviewer=spawn(process.execPath,[require.resolve("next/dist/bin/next"),"start","--hostname","127.0.0.1","--port","0"],{
      env:{...process.env,IRON_DEMO:"1",IRON_CLOCK:nextDay},stdio:["ignore","pipe","pipe"]
    });
    let reviewerOutput="";
    reviewer.stdout.on("data",chunk=>{reviewerOutput+=chunk;});
    try{
      await expect.poll(()=>reviewerOutput.includes("Ready in")).toBe(true);
      const reviewUrl=reviewerOutput.match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)/)![1];
      const started=await page.request.post(`${reviewUrl}/api/draft?club=${club}`,{data:{
        id:plannedId,version:beforeReview.version,draft:beforeReview.draft,startedAt:nextDay
      }});
      expect(started.status()).toBe(200);
      expect(await started.json()).toMatchObject({local_date:beforeReview.local_date,occurrence:planned.id});
      expect((await load(plannedId)).performed_at).toBe(beforeReview.performed_at);
    }finally{reviewer.kill();}
  }finally{server.kill();}
});

import { expect,test } from "@playwright/test";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { Pool } from "pg";
import sharp from "sharp";

test("links Telegram, clarifies and logs notes, attaches photos and sends recap cards",async({page})=>{
  const secret="synthetic_telegram_webhook_secret_44";
  const chat=12_000_000+Math.floor(Math.random()*1_000_000_000);
  let updateId=2_000_000+Math.floor(Math.random()*1_000_000_000);
  const db=new Pool({connectionString:process.env.DATABASE_URL??"postgresql://iron:iron_local@127.0.0.1:54328/iron_society"});
  const phone="+12025550184";
  const deliveries:{method:string;body:Buffer}[]=[];
  const photo=await sharp({create:{width:1700,height:900,channels:3,background:"green"}})
    .withMetadata({orientation:1}).jpeg().toBuffer();
  const provider=createServer(async(req,res)=>{
    const chunks:Buffer[]=[];
    for await(const chunk of req)chunks.push(Buffer.from(chunk));
    if(req.url==="/file/bot123:fake/photos/test.jpg"){res.end(photo);return;}
    const method=req.url?.split("/").at(-1)??"";
    deliveries.push({method,body:Buffer.concat(chunks)});
    res.setHeader("Content-Type","application/json");
    res.end(JSON.stringify({ok:true,result:method==="getFile"?{file_path:"photos/test.jpg",file_size:photo.length}:true}));
  });
  await new Promise<void>(resolve=>provider.listen(0,"127.0.0.1",resolve));
  const addr=provider.address() as {port:number};
  const app=spawn(process.execPath,[require.resolve("next/dist/bin/next"),"start","--hostname","127.0.0.1","--port","0"],{
    env:{...process.env,IRON_DEMO:"1",IRON_EMAIL_MODE:"sandbox",IRON_LLM_MODE:"fake",
      IRON_TELEGRAM_BOT_TOKEN:"123:fake",IRON_TELEGRAM_WEBHOOK_SECRET:secret,
      IRON_TELEGRAM_TEST_ORIGIN:`http://127.0.0.1:${addr.port}`,IRON_PUBLIC_URL:"http://127.0.0.1:3100"},
    stdio:["ignore","pipe","pipe"]
  });
  let output="";
  app.stdout.on("data",chunk=>{output+=chunk;});
  app.stderr.on("data",chunk=>{output+=chunk;});
  try{
    await expect.poll(()=>output.includes("Ready in")).toBe(true);
    const base=output.match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)/)![1];
    const post=(action:string,data:object)=>page.request.post(base+"/api/"+action,{data,headers:{"X-Forwarded-For":"192.0.2.83"}});
    const message=(data:object)=>({message:{chat:{id:chat,type:"private"},from:{id:chat},...data}});
    const send=(data:object,id=++updateId,key=secret)=>page.request.post(base+"/api/telegram/webhook",{
      data:{update_id:id,...data},headers:{"X-Telegram-Bot-Api-Secret-Token":key}
    });
    const messages=()=>deliveries.filter(({method})=>method==="sendMessage").map(({body})=>JSON.parse(body.toString()));
    expect((await send(message({text:"bench 185x5"}),++updateId,"bad")).status()).toBe(401);
    expect((await send(message({text:"bench 185x5"}))).status()).toBe(200);
    expect(messages().at(-1).text).toContain("Connect Telegram");
    expect((await post("demo-login",{email:"eli@iron.example"})).status()).toBe(200);
    const club=(await (await post("create-club",{name:"Telegram "+randomUUID().slice(0,8),timezone:"UTC"})).json()).id;
    await page.route("https://t.me/IronSocietyBot?*",r=>r.fulfill({body:"Telegram test app link"}));
    const openConnections=async()=>{
      await page.goto(base+"/home/club/"+club);
      await page.getByRole("navigation",{name:"Primary",exact:true}).getByRole("link",{name:"Connections",exact:true}).click();
    };
    await openConnections();
    await page.getByRole("button",{name:"Connect Telegram"}).click();
    await page.waitForURL("https://t.me/IronSocietyBot?*");
    const code=new URL(page.url()).searchParams.get("start");
    expect(code).toMatch(/^[\w-]{43}$/);
    expect((await send(message({text:"/start "+code}))).status()).toBe(200);
    expect(messages().at(-1).text).toContain("Telegram is connected");
    await send(message({text:"/start "+code}));
    expect(messages().at(-1).text).toContain("expired, used, or unavailable");
    await openConnections();
    await expect(page.getByRole("button",{name:"Unlink Telegram"})).toBeVisible();

    await send(message({text:"bench 185x5; 2 mi run"}));
    const prompt=messages().at(-1);
    expect(prompt.text).toContain("Nothing logged yet");
    expect(prompt.reply_markup.inline_keyboard.flat().map((b:{text:string})=>b.text)).toContain("Log understood results");
    const final=++updateId;
    expect((await send(message({text:"run took 18 min"}),final)).status()).toBe(200);
    const logged=messages().at(-1).text as string;
    expect(logged).toContain("Logged 2 set(s)");
    const id=logged.match(/\/train\/session\/([\w-]+)/)![1];
    expect((await send(message({text:"run took 18 min"}),final)).status()).toBe(200);
    expect(messages().at(-1).text).toBe(logged);
    await expect.poll(()=>deliveries.filter(d=>d.method==="sendDocument").length).toBe(1);
    expect(deliveries.find(d=>d.method==="sendDocument")!.body.includes(Buffer.from([137,80,78,71,13,10,26,10]))).toBe(true);
    expect(deliveries.find(d=>d.method==="sendDocument")!.body.toString()).toContain("name=\"caption\"");
    const previewResponse=await post("start?club="+club,{operation:randomUUID(),title:"Unstarted preview",units:"imperial",deferStart:true,
      exercises:[{name:"Bench press",kind:"strength",sets:1,reps:5}]});
    expect(previewResponse.status()).toBe(200);
    const preview=await previewResponse.json();
    expect((await send(message({photo:[{file_id:"test",width:1700,height:900}]}))).status()).toBe(200);
    expect(messages().at(-1).text).toContain("/train/session/"+id);
    expect((await post("discard?club="+club,{id:preview.id})).status()).toBe(200);
    expect((await send(message({caption:"After the run",photo:[{file_id:"test",width:1700,height:900}]}))).status()).toBe(200);
    const result=await (await page.request.get(base+`/api/workout-photos?club=${club}&id=${id}`)).json();
    expect(result.photos.map((p:{caption:string})=>p.caption)).toEqual(["","After the run"]);
    const pixels=await (await page.request.get(new URL(result.photos[0].url,base).href)).body();
    expect(await sharp(pixels).metadata()).toMatchObject({width:1600,format:"jpeg"});
    expect((await sharp(pixels).metadata()).exif).toBeUndefined();

    const started=await (await post("start?club="+club,{operation:randomUUID(),title:"Web finish",units:"imperial",deferStart:true,
      exercises:[{name:"Bench press",kind:"strength",sets:1,reps:5}]})).json();
    await send(message({text:"bench 185x5; unclear"}));
    const choice=messages().at(-1).reply_markup.inline_keyboard[0][0].callback_data;
    expect((await send({callback_query:{id:"choice",data:choice,from:{id:chat},message:{chat:{id:chat,type:"private"}}}})).status()).toBe(200);
    expect(messages().at(-1).text).toContain("Added to unfinished workout: 1");
    const workout=await (await page.request.get(base+`/api/workout?club=${club}&id=${started.id}`)).json();
    expect(workout.started_at).toBeNull();
    expect((await send(message({photo:[{file_id:"test",width:1700,height:900}]}))).status()).toBe(200);
    expect(messages().at(-1).text).toContain("/train/session/"+started.id);
    workout.draft.rows[0]={...workout.draft.rows[0],done:true,load:185};
    const finish={id:started.id,version:workout.version,draft:workout.draft,visibility:"private",operation:randomUUID(),startedAt:new Date().toISOString()};
    expect((await post("finish?club="+club,finish)).status()).toBe(200);
    await expect.poll(()=>deliveries.filter(d=>d.method==="sendDocument").length).toBe(2);
    expect((await post("finish?club="+club,finish)).status()).toBe(200);
    const [earlier,later]=[id,started.id].sort();
    await db.query(`update workouts set performed_at='2025-01-01T12:00:00Z',local_date='2025-01-01',
      finished_at=case when id=$2 then '2025-01-02T20:00:00Z'::timestamptz else '2025-01-02T19:00:00Z'::timestamptz end
      where id in ($1,$2)`,[earlier,later]);
    expect((await send(message({photo:[{file_id:"test",width:1700,height:900}]}))).status()).toBe(200);
    expect(messages().at(-1).text).toContain("/train/session/"+later);
    await page.getByRole("button",{name:"Unlink Telegram"}).click();
    await expect(page.getByRole("button",{name:"Connect Telegram"})).toBeVisible();
    await send(message({text:"bench 185x5"}));
    expect(messages().at(-1).text).toContain("Connect Telegram");
    expect(deliveries.filter(d=>d.method==="sendDocument")).toHaveLength(2);

    await db.query("insert into sms_phones(athlete,phone) select id,$1 from athletes where email='eli@iron.example'",[phone]);
    const share=(phone_number:string,user_id?:number)=>send(message({contact:{phone_number,user_id}}));
    await send(message({text:"/start"}));
    expect(messages().at(-1).reply_markup.keyboard).toEqual([[{text:"Share my phone number",request_contact:true}]]);
    for(const outcome of [()=>share(phone,chat+1),()=>share(phone),()=>share("+12025550185",chat)]){
      expect((await outcome()).status()).toBe(200);
      expect(messages().at(-1)).toMatchObject({text:expect.stringContaining("No match was found"),reply_markup:{remove_keyboard:true}});
    }
    expect(await (await page.request.get(base+"/api/telegram-status")).json()).toMatchObject({linked:false});
    expect((await share("1 (202) 555-0184",chat)).status()).toBe(200);
    expect(messages().at(-1)).toMatchObject({text:expect.stringContaining("Telegram is connected"),reply_markup:{remove_keyboard:true}});
    await openConnections();
    await page.getByRole("button",{name:"Unlink Telegram"}).click();
    await expect(page.getByRole("button",{name:"Connect Telegram"})).toBeVisible();
  }finally{
    app.kill();
    provider.closeAllConnections();
    provider.close();
    try{await db.query("delete from sms_phones where phone=$1",[phone]);}finally{await db.end();}
  }
});

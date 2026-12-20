import { expect,test,type APIRequestContext,type APIResponse } from "@playwright/test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import sharp from "sharp";
import type { FullWorkout,RecapView } from "../lib/view";

async function read<T>(pending:Promise<APIResponse>):Promise<T>{
  const response=await pending;
  expect(response.ok(),`${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
}

test("finish, share and regenerate a recap at 360px without leaking private workout context",async({page,browser,baseURL})=>{
  const headers={"X-Forwarded-For":"192.0.2.89"};
  await page.context().setExtraHTTPHeaders(headers);
  await page.setViewportSize({width:360,height:900});
  const guestContext=await browser.newContext({baseURL,viewport:{width:360,height:900},extraHTTPHeaders:headers});
  try{
    const owner=page.request,guest=guestContext.request,guestPage=await guestContext.newPage();
    await read(owner.post("/api/demo-login",{data:{email:"dani@iron.example"}}));
    await read(guest.post("/api/demo-login",{data:{email:"cal@iron.example"}}));
    const {id:club}=await read<{id:string}>(owner.post("/api/create-club",{data:{name:"Ledger Test Club",timezone:"UTC"}}));
    const post=(client:APIRequestContext,action:string,data:object)=>client.post(`/api/${action}?club=${club}`,{data});
    const get=(client:APIRequestContext,action:string,id:string)=>client.get(`/api/${action}?club=${club}&id=${id}`);
    const invite=await read<{path:string}>(post(owner,"invite",{}));
    await read(guest.post("/api/accept-invite",{data:{token:invite.path.split("/").at(-1)}}));

    const start=(title:string,load:number)=>read<{id:string}>(post(owner,"start",{title,units:"imperial",operation:randomUUID(),
      exercises:[{name:"Bench press",kind:"strength",sets:1,reps:5,load}]}));
    const load=(id:string)=>read<FullWorkout>(get(owner,"workout",id));
    const finish=async(id:string,visibility:"club"|"private")=>{
      const {draft,version}=await load(id);
      return read<{version:number}>(post(owner,"finish",{id,version,visibility,operation:randomUUID(),
        draft:{...draft,note:"No private notes on cards",rows:draft.rows.map(row=>({...row,done:true}))}}));
    };
    const prior=await start("Club opener",100);
    await finish(prior.id,"club");
    const privateWorkout=await start("Secret session",170);
    await finish(privateWorkout.id,"private");
    await expect.poll(async()=>(await read<RecapView>(get(owner,"workout-recap",privateWorkout.id))).recap?.analysis).toContain("850 lb");
    expect((await get(guest,"workout-recap",privateWorkout.id)).status()).toBe(404);
    expect((await get(guest,"workout-recap-card",privateWorkout.id)).status()).toBe(404);
    await read(post(owner,"test",{metric:"bench-press",value:200,units:"imperial",date:"2020-01-01",visibility:"club"}));
    const present=await start("Tuesday Bench Club",110);
    await page.goto(`/train/session/${present.id}`);
    await page.getByRole("button",{name:"Complete set 1",exact:true}).press("Enter");
    await page.getByRole("button",{name:"Finish workout",exact:true}).press("Enter");
    await page.getByLabel("Workout visibility").selectOption("club");
    await page.getByRole("button",{name:"Confirm Finish",exact:true}).press("Enter");
    await expect(page.getByRole("heading",{name:"Session summary"})).toBeVisible();
    const quip="The bench press made it onto the clubhouse ledger. No paperwork required.";
    await expect(page.getByText(quip,{exact:true})).toBeVisible();
    await expect(page.getByText("The previous session logged 500 lb.",{exact:false})).toBeVisible();
    await expect(page.getByText("New best",{exact:false})).toHaveCount(0);
    await expect(page.getByText("850 lb",{exact:false})).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

    const download=page.waitForEvent("download");
    await page.getByRole("button",{name:"Share workout"}).press("Enter");
    expect((await download).suggestedFilename()).toBe("iron-society-workout.png");
    const png=await get(guest,"workout-recap-card",present.id);
    expect(png.headers()["cache-control"]).toBe("private, no-store");
    const image=await sharp(await png.body()).metadata();
    expect(image).toMatchObject({format:"png",width:1000});
    expect(image.height).toBeLessThan(820);
    await page.evaluate(()=>{
      Object.defineProperty(navigator,"canShare",{value:({files}:ShareData)=>files?.[0].type==="image/png"});
      Object.defineProperty(navigator,"share",{value:async({files}:ShareData)=>{
        document.documentElement.dataset.sharedFile=files?.[0].name;
      }});
    });
    const share=page.getByRole("button",{name:"Share workout"});
    await share.press("Enter");
    const send=page.getByRole("button",{name:"Send image"});
    await expect(send).toBeFocused();
    await send.press("Enter");
    await expect(page.locator("html")).toHaveAttribute("data-shared-file","iron-society-workout.png");
    await expect(share).toBeFocused();
    expect((await post(guest,"workout-recap",{id:present.id})).status()).toBe(404);
    await guestPage.goto(`/train/session/${present.id}`);
    await expect(guestPage.getByText(quip,{exact:true})).toBeVisible();
    await expect(guestPage.getByRole("button",{name:"Regenerate recap"})).toHaveCount(0);
    await guestPage.goto(`/home/club/${club}`);
    await expect(guestPage.getByText("The previous session logged 500 lb.",{exact:false})).toBeVisible();
    await expect(guestPage.getByText("Secret session")).toHaveCount(0);

    // Hiding the comparison source also removes its text from the already-generated public recap.
    const previous=await load(prior.id);
    await read(post(owner,"edit",{id:previous.id,version:previous.version,operation:randomUUID(),draft:previous.draft,
      title:previous.title,visibility:"private"}));
    expect((await read<RecapView>(get(guest,"workout-recap",present.id))).recap).toBeNull();
    const exported=await read<{workouts:{id:string;recap:unknown}[]}>(owner.get(`/api/export?club=${club}`));
    expect(exported.workouts.find(workout=>workout.id===present.id)).toMatchObject({
      recap:null,volume_g:expect.any(String),distance_mm:"0"
    });
    expect(JSON.stringify(exported)).not.toContain("recap_dependencies");
    const statsCard=await get(guest,"workout-recap-card",present.id);
    const fallback=await sharp(await statsCard.body()).metadata();
    expect(fallback).toMatchObject({format:"png",width:1000});
    expect(fallback.height).toBeLessThan(image.height!);
    await page.reload();
    await expect(page.getByText("No written recap available.",{exact:false})).toBeVisible();
    const requested=page.waitForResponse(response=>response.url().includes("/api/workout-recap?")&&response.request().method()==="POST");
    await page.getByRole("button",{name:"Generate recap",exact:true}).press("Enter");
    expect((await requested).status()).toBe(202);
    await expect(page.getByText(quip,{exact:true})).toBeVisible();
    await expect(page.getByText("The previous session",{exact:false})).toHaveCount(0);
    for(let i=0;i<4;i++)expect((await post(owner,"workout-recap",{id:present.id})).status()).toBe(202);
    expect((await post(owner,"workout-recap",{id:present.id})).status()).toBe(429);

    await read(post(owner,"discard",{id:privateWorkout.id}));
    const afterDiscard=await read<typeof exported>(owner.get(`/api/export?club=${club}`));
    expect(afterDiscard.workouts.find(workout=>workout.id===privateWorkout.id)).toMatchObject({status:"discarded",recap:null});

    const card=async()=>{
      const response=await get(guest,"workout-recap-card",present.id);
      expect(response.status()).toBe(200);
      return response.body();
    };
    const db=new pg.Client({connectionString:process.env.DATABASE_URL??"postgresql://iron:iron_local@127.0.0.1:54328/iron_society"});
    await db.connect();
    try{
      const addRecords=(metrics:string[])=>db.query(`insert into observations(club,athlete,workout,metric,protocol,attempt,value,performed_at,visibility,source)
        select w.club,w.athlete,case when is_best then w.id end,metric,'estimated-v1','best',case when is_best then 100 else 50 end,
          case when is_best then w.performed_at else w.performed_at-interval '1 day' end,'club','manual'
        from workouts w cross join unnest($2::text[]) metric cross join (values (true),(false)) as attempts(is_best) where w.id=$1`,
      [present.id,metrics]);
      const noBadge=await card();
      await addRecords(["back-squat"]);
      const visibleBadge=await card();
      expect(visibleBadge.equals(noBadge)).toBe(false);
      await addRecords(["a-custom","aa-custom","aaa-custom","aaaa-custom"]);
      expect((await card()).equals(visibleBadge)).toBe(true);
    }finally{await db.end();}
  }finally{await guestContext.close();}
});

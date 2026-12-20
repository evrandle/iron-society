import { expect,test,type APIRequestContext,type APIResponse } from "@playwright/test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import sharp from "sharp";
import type { PhotoPage } from "../lib/server/club-history";
import type { TraditionsView } from "../lib/server/traditions";
import type { Bootstrap,Dashboard,FullWorkout } from "../lib/view";

async function read<T>(pending:Promise<APIResponse>):Promise<T>{
  const r=await pending;
  expect(r.ok(),`${r.status()} ${await r.text()}`).toBe(true);
  return r.json() as Promise<T>;
}

test("team dispute, private recap and signed photo vault, and installable quick view",async({page,playwright,baseURL})=>{
  const other=await playwright.request.newContext({baseURL});
  try{
    const owner=page.request;
    await read(owner.post("/api/demo-login",{data:{email:"eli@iron.example"}}));
    await read(other.post("/api/demo-login",{data:{email:"cal@iron.example"}}));
    const cal=(await read<Bootstrap>(other.get("/api/bootstrap"))).actor!;
    const {id:club}=await read<{id:string}>(owner.post("/api/create-club",{data:{name:`Team ${randomUUID().slice(0,8)}`,timezone:"UTC"}}));
    const post=(context:APIRequestContext,action:string,data:object)=>context.post(`/api/${action}?club=${club}`,{data});
    const get=(context:APIRequestContext,action:string,query="")=>context.get(`/api/${action}?club=${club}${query}`);
    const invite=await read<{path:string}>(post(owner,"invite",{}));
    await read(other.post("/api/accept-invite",{data:{token:invite.path.split("/").at(-1)}}));
    const {today}=await read<Dashboard>(get(owner,"dashboard"));
    const {id:event}=await read<{id:string}>(post(owner,"club-event",{name:"Forge team relay",starts:today,ends:today,
      rules:{kind:"challenge",format:"team",teams:["Forge","Anvil"],participants:[],measure:{mode:"distance",miles:5}}}));
    const act=(c:APIRequestContext,op:string,fields:object)=>post(c,"club-event-action",{id:event,op,...fields});
    expect((await act(other,"enter",{team:"Unpublished"})).status()).toBe(400);
    await read(act(owner,"enter",{team:"Forge"}));
    await read(act(other,"enter",{team:"Forge"}));
    const view=async(c=owner)=>(await read<TraditionsView>(get(c,"traditions"))).events.find(e=>e.id===event)!;
    const workout=async(c:APIRequestContext,distance:number,visibility:string)=>{
      const {id}=await read<{id:string}>(post(c,"start",{operation:randomUUID(),title:"Relay session",units:"imperial",
        exercises:[{name:"Run",kind:"cardio",sets:1,reps:1,distance,seconds:1200,rest:0}]}));
      const w=await read<FullWorkout>(get(c,"workout",`&id=${id}`));
      const payload={id,operation:randomUUID(),version:w.version,visibility,draft:{...w.draft,rows:w.draft.rows.map(row=>({...row,done:true}))}};
      const result=await read<{version:number}>(post(c,"finish",payload));
      expect(await read(post(c,"finish",payload))).toEqual(result);
      return {...payload,version:result.version};
    };
    await workout(owner,1,"club");
    const shared=await workout(other,2,"club");
    await workout(other,9,"private");
    expect((await view()).teams).toMatchObject([{team:"Forge",members:2,distance:3,score:60,rank:1},{team:"Anvil",score:null,rank:null}]);
    const reason="Only staff and the claimant see this text";
    await read(act(other,"challenge-dispute",{reason}));
    expect((await view()).teams[0]).toMatchObject({distance:1,score:20});
    expect((await view()).disputes).toMatchObject([{athlete:cal.id,reason,outcome:null}]);
    const decision={athlete:cal.id,accept:true,reason:"Shared session verified"};
    expect((await act(other,"challenge-decision",decision)).status()).toBe(403);
    await read(act(owner,"challenge-decision",decision));
    expect((await act(owner,"challenge-decision",decision)).status()).toBe(409);
    expect((await view()).teams[0]).toMatchObject({distance:3,score:60});

    const year=Number(today.slice(0,4));
    expect(await read(get(other,"annual-recap",`&year=${year}`))).toEqual({year,workouts:1,miles:2,awards:[]});
    const recap={year,fields:{workouts:false,miles:true,awards:false}};
    expect(await read(post(other,"recap-share-card",recap))).toEqual({year,miles:2});
    await read(post(other,"edit",{...shared,operation:randomUUID(),visibility:"private",title:"Relay session"}));
    expect(await read(post(other,"recap-share-card",recap))).toEqual({year,miles:0});
    expect((await view()).teams[0]).toMatchObject({distance:1,score:20});

    const image=await sharp({create:{width:12,height:12,channels:3,background:"#123b30"}})
      .jpeg().withExif({IFD0:{Artist:"EXIF should not survive"}}).toBuffer();
    const upload={takenOn:today,caption:"Test progress photo",data:image.toString("base64")};
    expect((await post(other,"upload-photo",{...upload,data:"dGV4dA=="})).status()).toBe(400);
    const {id:photo}=await read<{id:string}>(post(other,"upload-photo",upload));
    expect(await read(get(owner,"progress-photos"))).toEqual({items:[],next:null});
    const {items:[owned]}=await read<PhotoPage>(get(other,"progress-photos"));
    expect(owned).toMatchObject({id:photo,visibility:"private"});
    expect((await owner.get(owned.url)).status()).toBe(404);
    expect((await post(owner,"change-photo",{id:photo,visibility:"club"})).status()).toBe(404);
    const ownPixels=await other.get(owned.url);
    expect(ownPixels.ok()).toBe(true);
    expect(ownPixels.headers()["cache-control"]).toBe("private, no-cache");
    expect((await sharp(await ownPixels.body()).metadata()).exif).toBeUndefined();
    await read(post(other,"change-photo",{id:photo,visibility:"club"}));
    const {items:[clubPhoto]}=await read<PhotoPage>(get(owner,"progress-photos"));
    expect((await owner.get(clubPhoto.url)).ok()).toBe(true);
    await read(post(other,"change-photo",{id:photo,visibility:"private"}));
    expect((await owner.get(clubPhoto.url)).status()).toBe(404);
    await read(post(other,"change-photo",{id:photo,visibility:null}));
    expect((await other.get(owned.url)).status()).toBe(404);

    expect(await read(owner.get("/manifest.webmanifest"))).toMatchObject({shortcuts:[{url:"/quick"}]});
    await page.goto(`/home/club/${club}`);
    await page.getByRole("navigation",{name:"Primary",exact:true}).getByRole("link",{name:"Compete",exact:true}).click();
    await page.getByRole("button",{name:"Traditions",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Progress photo vault"})).toBeVisible();
    await page.getByRole("button",{name:"Show annual recap"}).click();
    await page.getByLabel("Include number of workouts").check();
    await page.getByRole("button",{name:"Preview recap card"}).click();
    await expect(page.getByRole("heading",{name:"Share card preview"})).toBeVisible();
    const download=page.waitForEvent("download");
    await page.getByRole("button",{name:"Download share card"}).click();
    expect((await download).suggestedFilename()).toBe(`iron-society-${year}.svg`);
    await page.getByRole("link",{name:"Open quick view"}).click();
    await expect(page.getByRole("heading",{name:"Quick view"})).toBeVisible();
    await expect(page.getByRole("heading",{name:"Today’s workout"})).toBeVisible();
    await expect(page.getByRole("heading",{name:"Standings"})).toBeVisible();
    await expect(page.getByRole("heading",{name:"Next milestone"})).toBeVisible();
    await expect(page.getByText(/Forge team relay/)).toBeVisible();
  }finally{await other.dispose();}
});

test("owner can find, privatize and delete a photo beyond the first page",async({page})=>{
  const owner=page.request;
  await read(owner.post("/api/demo-login",{data:{email:"eli@iron.example"}}));
  const {id:club}=await read<{id:string}>(owner.post("/api/create-club",{data:{name:`Photos ${randomUUID().slice(0,8)}`,timezone:"UTC"}}));
  const {today}=await read<Dashboard>(owner.get(`/api/dashboard?club=${club}`));
  const image=await sharp({create:{width:2,height:2,channels:3,background:"#123b30"}}).jpeg().toBuffer();
  const upload=(caption:string,takenOn:string)=>read<{id:string}>(owner.post(`/api/upload-photo?club=${club}`,{data:{caption,takenOn,data:image.toString("base64")}}));
  const old=await upload("Old progress photo","2020-01-01");
  await read(owner.post(`/api/change-photo?club=${club}`,{data:{id:old.id,visibility:"club"}}));
  const db=new pg.Client({connectionString:process.env.DATABASE_URL??"postgresql://iron:iron_local@127.0.0.1:54328/iron_society"});
  await db.connect();
  try{
    await db.query(`insert into progress_photos(club,athlete,caption,pixels,taken_on)
      select p.club,p.athlete,'Newer photo '||n,p.pixels,$3
      from progress_photos p cross join generate_series(1,61) n where p.club=$1 and p.id=$2`,[club,old.id,today]);
  }finally{await db.end();}
  const url=`/api/progress-photos?club=${club}`;
  expect((await owner.get(`${url}&cursor=invalid`)).status()).toBe(400);
  const first=await read<PhotoPage>(owner.get(url));
  expect(first.items).toHaveLength(60);
  const next=await read<PhotoPage>(owner.get(`${url}&cursor=${first.next}`));
  expect(new Set([...first.items,...next.items].map(p=>p.id)).size).toBe(62);
  expect(next.items.at(-1)?.id).toBe(old.id);
  expect(next.next).toBeNull();
  await page.goto(`/home/club/${club}`);
  await page.getByRole("navigation",{name:"Primary",exact:true}).getByRole("link",{name:"Compete",exact:true}).click();
  await page.getByRole("button",{name:"Traditions",exact:true}).click();
  const photo=page.locator("figure").filter({has:page.getByText(/^Old progress photo ·/)});
  await expect(photo).toHaveCount(0);
  await page.getByRole("button",{name:"Load older photos"}).click();
  await photo.getByRole("button",{name:"Make photo private"}).click();
  await expect(photo.getByRole("button",{name:"Share to club"})).toBeVisible();
  page.once("dialog",dialog=>dialog.accept());
  await photo.getByRole("button",{name:"Delete photo"}).click();
  await expect(photo).toHaveCount(0);
  expect((await read<PhotoPage>(owner.get(`${url}&cursor=${first.next}`))).items.map(p=>p.id)).not.toContain(old.id);
});

test("team averages and rankings omit pending and excluded challenge results",async({request,playwright,baseURL})=>{
  const other=await playwright.request.newContext({baseURL});
  try{
    await read(request.post("/api/demo-login",{data:{email:"eli@iron.example"}}));
    await read(other.post("/api/demo-login",{data:{email:"cal@iron.example"}}));
    const {actor:eli}=await read<Bootstrap>(request.get("/api/bootstrap"));
    const {actor:cal}=await read<Bootstrap>(other.get("/api/bootstrap"));
    const {id:club}=await read<{id:string}>(request.post("/api/create-club",{data:{name:`Results ${randomUUID().slice(0,8)}`,timezone:"UTC"}}));
    const post=(c:APIRequestContext,action:string,data:object)=>read(c.post(`/api/${action}?club=${club}`,{data}));
    const {path}=await post(request,"invite",{}) as {path:string};
    await read(other.post("/api/accept-invite",{data:{token:path.split("/").at(-1)}}));
    const {today}=await read<Dashboard>(request.get(`/api/dashboard?club=${club}`));
    const {id}=await post(request,"club-event",{name:"Team checklist",starts:today,ends:today,
      rules:{kind:"challenge",format:"team",teams:["Forge","Anvil"],participants:[],measure:{mode:"checklist",items:["Warm up"]}}}) as {id:string};
    const act=(c:APIRequestContext,op:string,fields:object)=>post(c,"club-event-action",{id,op,...fields});
    const teams=async()=>(await read<TraditionsView>(request.get(`/api/traditions?club=${club}`))).events.find(e=>e.id===id)!.teams;
    await act(request,"enter",{team:"Forge"});
    await act(other,"enter",{team:"Forge"});
    await act(request,"attempt",{operation:randomUUID(),athlete:eli!.id,discipline:"Warm up",value:1});
    expect((await teams())[0]).toMatchObject({team:"Forge",members:2,score:50,rank:1});
    await act(other,"challenge-dispute",{reason:"Please review my result"});
    expect((await teams())[0]).toMatchObject({team:"Forge",members:2,score:100,rank:1});
    await act(request,"challenge-decision",{athlete:cal!.id,accept:false,reason:"Exclude the result"});
    expect((await teams())[0]).toMatchObject({team:"Forge",members:2,score:100,rank:1});
    await act(request,"challenge-dispute",{reason:"Review my result too"});
    expect((await teams())[0]).toMatchObject({team:"Forge",members:2,score:null,rank:null});
  }finally{await other.dispose();}
});

test("published distance milestones appear in every challenge format",async({page})=>{
  const request=page.request;
  await read(request.post("/api/demo-login",{data:{email:"eli@iron.example"}}));
  const {id:club}=await read<{id:string}>(request.post("/api/create-club",{data:{name:`Milestones ${randomUUID().slice(0,8)}`,timezone:"UTC"}}));
  const {today}=await read<Dashboard>(request.get(`/api/dashboard?club=${club}`));
  const formats=["solo","head-to-head","team","cooperative"];
  for(const format of formats)await read(request.post(`/api/club-event?club=${club}`,{data:{name:`Distance ${format}`,starts:today,ends:today,
    rules:{kind:"challenge",format,teams:format==="team"?["Forge","Anvil"]:undefined,participants:[],measure:{mode:"distance",miles:20,milestones:[5,15]}}}}));
  await page.goto(`/home/club/${club}`);
  await page.getByRole("navigation",{name:"Primary",exact:true}).getByRole("link",{name:"Compete",exact:true}).click();
  await page.getByRole("button",{name:"Traditions",exact:true}).click();
  for(const format of formats){
    const card=page.locator("section.card").filter({has:page.getByRole("heading",{name:`Distance ${format}`,exact:true})});
    await expect(card.getByText(format==="cooperative"?"5 mi: upcoming · 15 mi: upcoming":"Milestones: 5 mi · 15 mi",{exact:true})).toBeVisible();
  }
});

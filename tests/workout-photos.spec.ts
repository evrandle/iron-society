import { expect,test,type APIRequestContext,type APIResponse } from "@playwright/test";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import type { PhotoPage } from "../lib/server/club-history";
import type { Bootstrap,Dashboard,Feed,FullWorkout,PhotoWorkout } from "../lib/view";

async function read<T>(request:Promise<APIResponse>):Promise<T>{
  const response=await request;
  expect(response.ok(),`${response.status()} ${await response.text()}`).toBe(true);
  return response.json() as Promise<T>;
}

test("workout photos resize on upload and follow group, feed and vault privacy",async({page,browser,baseURL})=>{
  const headers={"X-Forwarded-For":"192.0.2.88"};
  await page.context().setExtraHTTPHeaders(headers);
  await page.setViewportSize({width:360,height:900});
  const guestContext=await browser.newContext({baseURL,viewport:{width:360,height:900},extraHTTPHeaders:headers});
  try{
    const owner=page.request,guest=guestContext.request,guestPage=await guestContext.newPage();
    await read(owner.post("/api/demo-login",{data:{email:"alex@iron.example"}}));
    await read(guest.post("/api/demo-login",{data:{email:"bea@iron.example"}}));
    const {actor}=await read<Bootstrap>(guest.get("/api/bootstrap"));
    const {id:club}=await read<{id:string}>(owner.post("/api/create-club",{data:{name:`Photo club ${randomUUID().slice(0,8)}`,timezone:"UTC"}}));
    const post=(client:APIRequestContext,action:string,data:object)=>client.post(`/api/${action}?club=${club}`,{data});
    const get=(client:APIRequestContext,action:string,query="")=>client.get(`/api/${action}?club=${club}${query}`);
    const invite=await read<{path:string}>(post(owner,"invite",{}));
    await read(guest.post("/api/accept-invite",{data:{token:invite.path.split("/").at(-1)}}));
    const {today}=await read<Dashboard>(get(owner,"dashboard"));
    const title="Photo day",lift={name:"Bench press",kind:"strength",sets:1,reps:5,load:95};
    const {id:placement}=await read<{id:string}>(post(owner,"place-workout",{due:today,source:{name:title,exercises:[lift]},partners:[actor!.id]}));
    const otherPlacement=(await read<Dashboard>(get(guest,"dashboard"))).occurrences.find(item=>item.mine&&item.title===title)!.id;
    const start=(client:APIRequestContext,occurrence:string)=>read<{id:string}>(post(client,"start",{occurrence,title,units:"imperial",operation:randomUUID()}));
    const mine=await start(owner,placement),partner=await start(guest,otherPlacement);
    const original=await sharp({create:{width:2400,height:2000,channels:3,background:"#123b30"}}).withMetadata().jpeg().toBuffer();
    expect((await sharp(original).metadata()).exif).toBeDefined();
    await page.goto(`/train/session/${mine.id}`);
    const upload=page.getByRole("button",{name:"Add photo",exact:true});
    await page.getByLabel("Workout photo",{exact:true}).setInputFiles({name:"training.jpg",mimeType:"image/jpeg",buffer:original});
    await page.getByLabel("Caption (optional)").fill("The first set");
    const outgoing=page.waitForRequest(request=>request.url().includes("/api/upload-photo?"));
    await upload.press("Enter");
    const sent=Buffer.from((await outgoing).postDataJSON().data,"base64");
    const metadata=await sharp(sent).metadata();
    expect(metadata).toMatchObject({width:1600,height:1333,format:"jpeg"});
    expect(metadata.exif).toBeUndefined();
    const preview=page.getByRole("button",{name:"View photo: The first set"});
    await preview.press("Enter");
    const viewer=page.getByRole("dialog",{name:"Photo viewer"});
    await expect(viewer.getByRole("img",{name:"The first set"})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await page.keyboard.press("Escape");
    await expect(viewer).not.toBeVisible();
    await expect(preview).toBeFocused();

    const galleries=(client:APIRequestContext,id:string)=>get(client,"workout-photos",`&id=${id}`);
    const minePhoto=(await read<PhotoWorkout>(galleries(owner,mine.id))).photos[0];
    expect((await galleries(guest,mine.id)).status()).toBe(404);
    expect((await read<PhotoPage>(get(guest,"progress-photos"))).items).toEqual([]);
    expect((await post(guest,"change-photo",{id:minePhoto.id,visibility:null})).status()).toBe(404);
    expect((await post(owner,"change-photo",{id:minePhoto.id,visibility:"club"})).status()).toBe(404);

    const partnerPhoto=await read<{id:string}>(post(guest,"upload-photo",{workout:partner.id,caption:"Partner set",data:sent.toString("base64")}));
    const finish=async(client:APIRequestContext,id:string,visibility:"private"|"club")=>{
      const workout=await read<FullWorkout>(get(client,"workout",`&id=${id}`));
      const draft={...workout.draft,note:"Private training note",rows:workout.draft.rows.map(row=>({...row,done:true}))};
      const result=await read<{version:number}>(post(client,"finish",{id,draft,visibility,version:workout.version,operation:randomUUID()}));
      return {id,draft,title,version:result.version};
    };
    await finish(owner,mine.id,"club");
    const savedPartner=await finish(guest,partner.id,"club");
    expect((await read<PhotoWorkout>(galleries(owner,mine.id))).photos.map(p=>p.id)).toEqual([minePhoto.id,partnerPhoto.id]);
    const visibleFeed=async()=> (await read<Feed>(get(owner,"feed"))).items.find(item=>item.group)!.group!.results.flatMap(r=>r.photos??[]);
    expect((await visibleFeed()).map(p=>p.id)).toEqual(expect.arrayContaining([minePhoto.id,partnerPhoto.id]));
    const sharedPartner=(await visibleFeed()).find(p=>p.id===partnerPhoto.id)!;
    const image=await owner.get(sharedPartner.url);
    expect(image.status()).toBe(200);
    const cached={headers:{"If-None-Match":image.headers().etag}};
    expect((await owner.get(sharedPartner.url,cached)).status()).toBe(304);

    await guestPage.goto(`/home/club/${club}`);
    await guestPage.getByRole("navigation",{name:"Mobile navigation"}).getByRole("link",{name:"Compete",exact:true}).press("Enter");
    await guestPage.getByRole("button",{name:"Traditions",exact:true}).press("Enter");
    const filter=guestPage.getByLabel("Filter photos by member");
    await filter.selectOption({label:"Alex Morgan"});
    await expect(guestPage.getByRole("button",{name:"View photo: The first set"})).toBeVisible();
    await expect(guestPage.getByRole("button",{name:"View photo: Partner set"})).toHaveCount(0);
    await guestPage.getByRole("link",{name:"View workout",exact:true}).press("Enter");
    await expect(guestPage.getByRole("heading",{name:title})).toBeVisible();
    await expect(guestPage.getByText("Private training note")).toHaveCount(0);
    await expect(guestPage.getByRole("button",{name:"View photo: The first set"})).toBeVisible();
    await expect(guestPage.getByRole("button",{name:"Add photo"})).toHaveCount(0);

    await read(post(guest,"edit",{...savedPartner,visibility:"private",operation:randomUUID()}));
    expect((await owner.get(sharedPartner.url)).status()).toBe(404);
    expect((await owner.get(sharedPartner.url,cached)).status()).toBe(404);
    expect((await galleries(owner,partner.id)).status()).toBe(404);
    expect((await read<PhotoWorkout>(galleries(owner,mine.id))).photos.map(p=>p.id)).toEqual([minePhoto.id]);
    expect((await visibleFeed()).map(p=>p.id)).toEqual([minePhoto.id]);
    expect((await read<PhotoPage>(get(owner,"progress-photos",`&member=${actor!.id}`))).items).toEqual([]);

    const extras=await Promise.all(Array.from({length:6},()=>post(owner,"upload-photo",{workout:mine.id,data:sent.toString("base64")})));
    expect(extras.map(result=>result.status()).sort()).toEqual([201,201,201,201,201,409]);
    await page.reload();
    const figure=page.locator("figure").filter({has:preview});
    page.once("dialog",dialog=>dialog.accept());
    await figure.getByRole("button",{name:"Delete photo"}).press("Enter");
    await expect(preview).toHaveCount(0);
    expect((await owner.get(minePhoto.url)).status()).toBe(404);
  }finally{await guestContext.close();}
});

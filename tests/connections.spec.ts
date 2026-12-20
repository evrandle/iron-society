import { expect,test,type APIRequestContext,type APIResponse } from "@playwright/test";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import pg from "pg";
import sharp from "sharp";
import { autoMapping } from "../lib/csv";
import type { PhotoPage } from "../lib/server/club-history";
import type { ConnectionsView } from "../lib/server/connections";
import type { Dashboard,FullWorkout,WorkoutHistory } from "../lib/view";

const database=process.env.DATABASE_URL??"postgresql://iron:iron_local@127.0.0.1:54328/iron_society";
async function read<T>(pending:Promise<APIResponse>){
  const r=await pending;
  expect(r.ok(),`${r.status()} ${await r.text()}`).toBe(true);
  return r.json() as Promise<T>;
}
async function clubFor(request:APIRequestContext){
  await read(request.post("/api/demo-login",{data:{email:"eli@iron.example"}}));
  const {id:club}=await read<{id:string}>(request.post("/api/create-club",{data:{name:`Sync ${randomUUID().slice(0,8)}`,timezone:"UTC"}}));
  return {club,post:(action:string,data:object)=>request.post(`/api/${action}?club=${club}`,{data}),
    get:(action:string)=>request.get(`/api/${action}${action.includes("?")?"&":"?"}club=${club}`)};
}

test("M5.1: replay, refresh, overlapping CSV merge, exact distance, and revocation",async({playwright})=>{
  const activity={id:42,name:"Provider run",sport_type:"Run",start_date:"2026-12-17T09:30:00Z",moving_time:1800,distance:4828.032};
  let refreshes=0,details=0,pages=0,revokes=0,revoked=false,additionalPage=false,failRevoke=false;
  const provider=createServer((req,res)=>{
    const reply=(data:unknown,status=200)=>{
      res.writeHead(status,{"Content-Type":"application/json"});res.end(JSON.stringify(data));
    };
    const url=new URL(req.url??"/","http://127.0.0.1");
    if(url.pathname==="/oauth/token"&&req.method==="POST"){
      let data="";req.on("data",chunk=>{data+=chunk;});
      req.on("end",()=>{
        const form=new URLSearchParams(data);
        if(form.get("grant_type")==="authorization_code"&&["test-code","second-owner"].includes(form.get("code")??"")){
          reply({access_token:"expired-access",refresh_token:"initial-refresh",expires_at:1,athlete:{id:form.get("code")==="second-owner"?39:29}});return;
        }
        if(form.get("grant_type")==="refresh_token"&&form.get("refresh_token")==="initial-refresh"){
          refreshes++;reply({access_token:"current-access",refresh_token:"rotated-refresh",expires_at:2_000_000_000});return;
        }
        if(form.get("grant_type")==="refresh_token"&&form.get("refresh_token")==="rotated-refresh"){
          refreshes++;reply({access_token:"new-access",refresh_token:"last-refresh",expires_at:2_000_000_000});return;
        }
        reply({},400);
      });
      return;
    }
    if(!["Bearer current-access","Bearer new-access"].includes(req.headers.authorization??"")||revoked){reply({},401);return;}
    if(url.pathname==="/oauth/deauthorize"&&req.method==="POST"){
      if(req.headers.authorization!=="Bearer new-access"){reply({},400);return;}
      if(failRevoke){reply({},503);return;}
      revokes++;revoked=true;reply({});return;
    }
    if(failRevoke){reply({},401);return;}
    if(url.pathname==="/api/v3/activities/42"){details++;reply(activity);return;}
    if(url.pathname==="/api/v3/athlete/activities"){
      pages++;
      const page=url.searchParams.get("page");
      reply(page==="1"?[activity]:page==="2"&&additionalPage?[{...activity,id:43,name:"Second page run"}]:[]);return;
    }
    reply({},404);
  });
  await new Promise<void>(resolve=>provider.listen(0,"127.0.0.1",resolve));
  const address=provider.address();
  if(!address||typeof address==="string")throw new Error("Expected TCP listener.");
  const server=spawn(process.execPath,[require.resolve("next/dist/bin/next"),"start","--hostname","127.0.0.1","--port","0"],{
    env:{...process.env,DATABASE_URL:database,IRON_DEMO:"1",IRON_CLOCK:"2026-12-21T19:00:00Z",
      IRON_STRAVA_CLIENT_ID:"test-client",IRON_STRAVA_CLIENT_SECRET:"test-secret",
      IRON_CONNECTION_KEY:"aa".repeat(32),IRON_STRAVA_CALLBACK:"http://127.0.0.1/api/strava-callback",
      IRON_STRAVA_TEST_ORIGIN:`http://127.0.0.1:${address.port}`,IRON_STRAVA_SUBSCRIPTION:"12",IRON_STRAVA_VERIFY_TOKEN:"verify-fixture",
      IRON_STRAVA_HOOK_SECRET:"hook-fixture",IRON_CONNECTION_JOB_TOKEN:"job-fixture"},stdio:["ignore","pipe","pipe"],
  });
  const db=new pg.Client({connectionString:database});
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
      server.once("error",reject);server.once("exit",code=>reject(new Error(`Connections preview exited (${code}): ${output}`)));
    });
    await db.connect();
    const request=await playwright.request.newContext({baseURL}),other=await playwright.request.newContext({baseURL});
    contexts.push(request,other);
    const {club,post,get}=await clubFor(request);
    await read(other.post("/api/demo-login",{data:{email:"cal@iron.example"}}));
    const {path}=await read<{path:string}>(post("invite",{}));
    await read(other.post("/api/accept-invite",{data:{token:path.split("/").at(-1)}}));
    const {url}=await read<{url:string}>(post("strava-connect",{}));
    const auth=new URL(url),state=auth.searchParams.get("state")!;
    expect(auth.searchParams.get("scope")).toBe("read,activity:read");
    const callback=`/api/strava-callback?state=${state}&code=test-code&scope=read,activity:read`;
    expect((await other.get(callback,{maxRedirects:0})).status()).toBe(400);
    expect((await request.get(callback,{maxRedirects:0})).status()).toBe(303);
    expect((await request.get(callback,{maxRedirects:0})).status()).toBe(400);
    const hook="/api/strava-hook/hook-fixture";
    expect(await read(request.get(`${hook}?hub.mode=subscribe&hub.verify_token=verify-fixture&hub.challenge=challenge`))).toEqual({"hub.challenge":"challenge"});
    const event={subscription_id:12,owner_id:29,object_id:42,object_type:"activity",aspect_type:"create",event_time:1797557400,updates:{}};
    expect((await request.post("/api/strava-hook/wrong",{data:event})).status()).toBe(404);
    expect(await read(request.post(hook,{data:event}))).toEqual({queued:true});
    expect(await read(request.post(hook,{data:event}))).toEqual({queued:false});
    const job=()=>request.post("/api/connection-job",{headers:{authorization:"Bearer job-fixture"}});
    expect(await read(job())).toMatchObject({processed:1});
    expect({refreshes,details,pages}).toEqual({refreshes:1,details:1,pages:2});
    const {rows:[saved]}=await db.query("select credentials from training_connections where club=$1 and provider='strava'",[club]);
    expect(saved.credentials).not.toMatch(/expired-access|current-access|initial-refresh|rotated-refresh/);
    expect(await read(other.get(`/api/connections?club=${club}`))).toMatchObject({connections:[],reviews:[]});
    const history=()=>read<WorkoutHistory>(get("workout-history"));
    const first=(await history()).items;
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({title:"Provider run",visibility:"private"});
    expect((await other.get(`/api/workout?club=${club}&id=${first[0].id}`)).status()).toBe(404);
    expect((await post("workout-share-card",{id:first[0].id,title:true,distance:true})).status()).toBe(404);
    const row="date,title,exercise,kind,units,load,reps,distance,seconds,type,started_at";
    const csv=`${row}\n2026-12-17,Manual route,Run,cardio,mi,,,3,1800,work,2026-12-17T09:31:00Z`;
    const body={csv,mapping:autoMapping(row.split(","))};
    expect(await read(post("csv-import",body))).toMatchObject({imported:1});
    expect(await read(post("csv-import",body))).toMatchObject({imported:0});
    const {reviews}=await read<ConnectionsView>(get("connections"));
    expect(reviews).toHaveLength(1);
    const pair={imported:reviews[0].imported,candidate:reviews[0].candidate};
    const {rows:[observation]}=await db.query<{id:string}>(`insert into observations(club,athlete,workout,metric,protocol,attempt,value,performed_at,visibility,source,local_date,timezone)
      select club,athlete,id,'mile','measured-outdoor-v1','best',540,performed_at,'private','manual',local_date,timezone
      from workouts where id=$1 returning id`,[pair.imported]);
    const observations=async()=>(await read<Dashboard>(get("dashboard"))).observations.map(o=>o.id);
    expect(await observations()).toContain(observation.id);
    expect(await read(post("activity-review",{...pair,decision:"separate"}))).toEqual({saved:true});
    expect((await history()).items).toHaveLength(2);
    await read(post("activity-review",{...pair,decision:"merge"}));
    const merged=(await history()).items;
    expect(merged).toHaveLength(1);
    expect(merged[0].title).toBe("Manual route");
    expect(Number(merged[0].distance_mm)).toBe(4_828_032);
    expect(await observations()).not.toContain(observation.id);
    await read(post("activity-review",{...pair,decision:"undo"}));
    expect((await history()).items).toHaveLength(2);
    expect(await observations()).toContain(observation.id);
    await read(post("activity-review",{...pair,decision:"merge"}));
    await db.query("update training_connections set expires_at='2000-01-01' where club=$1",[club]);
    failRevoke=true;
    expect((await post("connection-action",{provider:"strava",operation:"revoke"})).status()).toBe(502);
    const {rows:[pending]}=await db.query("select credentials,expires_at from training_connections where club=$1",[club]);
    expect(pending.credentials).not.toBe(saved.credentials);
    expect(pending.expires_at.getFullYear()).toBeGreaterThan(2026);
    expect(await read(job())).toEqual({processed:0});
    expect(await read(post("connection-action",{provider:"strava",operation:"retry"}))).toEqual({status:"revoke-pending"});
    expect((await db.query("select status from workouts where id=$1",[pair.imported])).rows).toEqual([{status:"discarded"}]);
    failRevoke=false;
    await read(post("connection-action",{provider:"strava",operation:"revoke"}));
    expect(revokes).toBe(1);
    expect(await read(request.post(hook,{data:{...event,aspect_type:"update"}}))).toEqual({queued:false});
    expect(await read(job())).toEqual({processed:0});
    expect(await read(post("connection-action",{provider:"strava",operation:"retry"}))).toEqual({status:"inactive"});
    expect({refreshes,details,pages}).toEqual({refreshes:2,details:1,pages:2});
    expect((await history()).items).toEqual(merged);
    const connect=async(code:string)=>{
      const {url}=await read<{url:string}>(post("strava-connect",{}));
      const state=new URL(url).searchParams.get("state");
      expect((await request.get(`/api/strava-callback?state=${state}&code=${code}&scope=read,activity:read`,{maxRedirects:0})).status()).toBe(303);
    };
    revoked=false;
    await connect("test-code");
    await read(post("connection-action",{provider:"strava",operation:"retry"}));
    const old=(await history()).items.find(w=>w.title==="Provider run")!;
    const stale=await read<FullWorkout>(get(`workout?id=${old.id}`));
    activity.name="Provider revision";
    await read(post("connection-action",{provider:"strava",operation:"retry"}));
    const original=await read<FullWorkout>(get(`workout?id=${old.id}`));
    expect(original).toMatchObject({title:"Provider revision",version:stale.version+1});
    expect((await post("edit",{id:old.id,version:stale.version,operation:randomUUID(),title:"Stale correction",visibility:"private",draft:stale.draft})).status()).toBe(409);
    await read(post("connection-action",{provider:"strava",operation:"retry"}));
    expect((await read<FullWorkout>(get(`workout?id=${old.id}`))).version).toBe(original.version);
    await read(post("edit",{id:old.id,version:original.version,operation:randomUUID(),title:"Corrected first account run",visibility:"private",
      draft:{...original.draft,note:"My private correction"}}));
    await read(post("connection-action",{provider:"strava",operation:"disconnect"}));
    activity.name="Provider run";
    await connect("second-owner");
    additionalPage=true;
    const previousPages=pages;
    expect(await read(post("connection-action",{provider:"strava",operation:"retry"}))).toEqual({status:"synced"});
    expect(pages-previousPages).toBe(3);
    expect(await read<FullWorkout>(get(`workout?id=${old.id}`))).toMatchObject({title:"Corrected first account run",note:"My private correction"});
    expect((await history()).items.map(w=>w.title)).toEqual(expect.arrayContaining(["Corrected first account run","Provider run","Second page run"]));
  }finally{
    await Promise.all(contexts.map(c=>c.dispose()));
    server.kill();provider.close();await db.end();
  }
});

test("Apple Health token scopes, replay and revoke are enforced without device hardware",async({page})=>{
  const request=page.request,{club,post,get}=await clubFor(request);
  await page.goto(`/home/club/${club}`);
  await page.getByRole("navigation",{name:"Primary",exact:true}).getByRole("link",{name:"Connections",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Connections",exact:true})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Apple Health"})).toBeVisible();
  const {code}=await read<{code:string}>(post("apple-pair-code",{}));
  const {token}=await read<{token:string}>(request.post("/api/health-pair",{data:{code}}));
  expect((await request.post("/api/health-pair",{data:{code}})).status()).toBe(400);
  const {today}=await read<Dashboard>(get("dashboard"));
  const payload={scope:"workouts",workouts:[{id:randomUUID(),sport:"Run",start:new Date(new Date(`${today}T00:00:00Z`).getTime()-3600_000).toISOString(),seconds:300,meters:1000}],deleted:[]};
  const sync=(key:string,data:object)=>request.post("/api/health-sync",{headers:{authorization:`Bearer ${key}`},data});
  expect((await sync("wrong",payload)).status()).toBe(401);
  expect((await sync(token,{...payload,scope:"body-mass"})).status()).toBe(400);
  expect(await read(sync(token,payload))).toEqual({received:1,deleted:0});
  expect(await read(sync(token,payload))).toEqual({received:1,deleted:0});
  const history=()=>read<WorkoutHistory>(get("workout-history"));
  expect((await history()).items).toHaveLength(1);
  expect((await history()).items[0]).toMatchObject({title:"Apple Health · Run",visibility:"private"});
  const workout=(await history()).items[0].id;
  const image=await sharp({create:{width:2,height:2,channels:3,background:"#123b30"}}).jpeg().toBuffer();
  const photo=await read<{id:string}>(post("upload-photo",{workout,data:image.toString("base64")}));
  await read(sync(token,{scope:"workouts",workouts:[],deleted:[payload.workouts[0].id]}));
  expect((await history()).items).toHaveLength(0);
  const vault=await read<PhotoPage>(get("progress-photos"));
  expect(vault.items).toMatchObject([{id:photo.id,workout:null,visibility:"private"}]);
  expect((await request.get(vault.items[0].url)).status()).toBe(200);
  await read(sync(token,payload));
  expect((await history()).items).toHaveLength(0);
  const replacement=await read<{code:string}>(post("apple-pair-code",{}));
  await read(post("connection-action",{provider:"apple-health",operation:"revoke"}));
  expect((await sync(token,payload)).status()).toBe(401);
  expect((await request.post("/api/health-pair",{data:{code:replacement.code}})).status()).toBe(400);
});

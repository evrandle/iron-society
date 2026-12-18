import { expect,test,type APIRequestContext } from "@playwright/test";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import pg from "pg";

test("Resend replacements preserve usable codes without making any of them reusable",async({playwright})=>{
  const deliveries=new Map<string,string[]>();
  const provider=createServer(async(req,res)=>{
    let raw="";
    for await(const chunk of req)raw+=chunk;
    const {to:[email],text}=JSON.parse(raw) as {to:string[];text:string};
    const codes=deliveries.get(email)??[];
    codes.push(text.match(/\b\d{6}\b/)![0]);
    deliveries.set(email,codes);
    const status=codes.length===1?200:email.startsWith("reject-")?422:
      email.startsWith("dns-")?503:email.startsWith("timeout-")?504:200;
    res.writeHead(status,{"Content-Type":"application/json"});
    res.end(JSON.stringify(status===503?{name:"dns_lookup_failed"}:{}));
  });
  await new Promise<void>(resolve=>provider.listen(0,"127.0.0.1",resolve));
  const address=provider.address();
  if(!address||typeof address==="string")throw new Error("Expected TCP listener.");
  const mock=`
const network=globalThis.fetch;
globalThis.fetch=async(input,init)=>{
  if(String(input)!=="https://api.resend.com/emails")return network(input,init);
  const response=await network("http://127.0.0.1:${address.port}",init);
  if(response.status===504)throw new DOMException("Timed out after sending","TimeoutError");
  return response;
};`;
  const server=spawn(process.execPath,["--import=data:text/javascript;base64,"+Buffer.from(mock).toString("base64"),
    require.resolve("next/dist/bin/next"),"start","--hostname","127.0.0.1","--port","0"],{
    env:{...process.env,IRON_DEMO:"0",IRON_EMAIL_MODE:"resend",RESEND_API_KEY:"test-key",IRON_EMAIL_FROM:"hello@send.example.com"},
    stdio:["ignore","pipe","pipe"],
  });
  let request:APIRequestContext|undefined;
  const db=new pg.Client({connectionString:process.env.DATABASE_URL??"postgresql://iron:iron_local@127.0.0.1:54328/iron_society"});
  try{
    const baseURL=await new Promise<string>((resolve,reject)=>{
      let output="";
      server.stdout.on("data",chunk=>{
        output+=chunk;
        const url=output.match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)/)?.[1];
        if(url&&output.includes("Ready in"))resolve(url);
      });
      server.stderr.on("data",chunk=>{output+=chunk;});
      server.once("error",reject);
      server.once("exit",code=>reject(new Error(`Auth preview exited (${code}): ${output}`)));
    });
    request=await playwright.request.newContext({baseURL,extraHTTPHeaders:{"X-Forwarded-For":"192.0.2.16"}});
    const send=(email:string)=>request!.post("/api/request-code",{data:{email}});
    const verify=(email:string,code:string)=>request!.post("/api/verify",{data:{email,code}});
    for(const scenario of ["reject","dns","timeout","success"]){
      const email=`${scenario}-${randomUUID()}@example.test`;
      expect(await (await send(email)).json()).toEqual({sent:true});
      const replacement=await send(email);
      const [oldCode,newCode]=deliveries.get(email)!;
      expect(newCode).not.toBe(oldCode);
      if(scenario==="reject"||scenario==="dns"){
        expect(replacement.status()).toBe(503);
        expect((await verify(email,newCode)).status()).toBe(403);
        expect((await verify(email,oldCode)).status()).toBe(200);
      }else{
        expect(replacement.status()).toBe(200);
        expect(await replacement.json()).toEqual({sent:scenario==="success"});
        const [used,unused]=scenario==="timeout"?[newCode,oldCode]:[oldCode,newCode];
        expect((await verify(email,used)).status()).toBe(200);
        expect((await verify(email,unused)).status()).toBe(403);
        expect((await verify(email,used)).status()).toBe(403);
      }
    }
    const email=`locked-${randomUUID()}@example.test`;
    expect(await (await send(email)).json()).toEqual({sent:true});
    expect(await (await send(email)).json()).toEqual({sent:true});
    const incorrect=["000000","000001","000002"].find(code=>!deliveries.get(email)!.includes(code))!;
    for(let attempt=0;attempt<5;attempt++)expect((await verify(email,incorrect)).status()).toBe(403);
    await db.connect();
    const challenges=async()=>(await db.query("select id,expires_at from email_code_deliveries where email=$1 order by expires_at,id",[email])).rows;
    const before=await challenges();
    for(let attempt=0;attempt<3;attempt++){
      const locked=await send(email);
      expect(locked.status()).toBe(429);
      expect(await locked.json()).toEqual({error:"Too many attempts, try again in 10 minutes."});
    }
    expect(deliveries.get(email)).toHaveLength(2);
    expect(await challenges()).toEqual(before);
    await db.query("update email_code_deliveries set expires_at=now()-interval '1 second' where email=$1",[email]);
    expect(await (await send(email)).json()).toEqual({sent:true});
    expect(deliveries.get(email)).toHaveLength(3);
    expect((await verify(email,deliveries.get(email)![2])).status()).toBe(200);
  }finally{
    await request?.dispose();
    await db.end();
    server.kill();
    provider.close();
  }
});

import { afterEach,expect,it,vi } from "vitest";
import { digest,sendCode } from "../lib/server/auth";

const {store}=vi.hoisted(()=>({store:vi.fn<(sql:string,values:unknown[])=>Promise<{rows:{hits:number}[]}>>()}));
vi.mock("../lib/server/db",async(importOriginal)=>{
  const original=await importOriginal<typeof import("../lib/server/db")>();
  return {...original,db:{query:store}};
});

afterEach(()=>{
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("keeps the last emailed sign-in challenge when Resend rejects a replacement",async()=>{
  vi.stubEnv("IRON_EMAIL_MODE","resend");
  vi.stubEnv("RESEND_API_KEY","mock-key");
  vi.stubEnv("IRON_EMAIL_FROM","hello@send.example.com");
  const fetchEmail=vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null,{status:200}))
    .mockResolvedValueOnce(new Response(null,{status:503}));
  vi.stubGlobal("fetch",fetchEmail);
  const email="athlete@example.com";
  store.mockResolvedValue({rows:[{hits:1}]});

  await sendCode(email);
  const firstEmail=JSON.parse(String(fetchEmail.mock.calls[0][1]?.body));
  const code=firstEmail.text.match(/\b\d{6}\b/)[0];
  const writes=()=>store.mock.calls.filter(([sql])=>String(sql).includes("insert into email_codes"));
  expect(writes()).toEqual([[expect.any(String),[email,digest(email+":"+code),expect.any(Date)]]]);

  await expect(sendCode(email)).rejects.toMatchObject({status:503});
  expect(fetchEmail).toHaveBeenCalledTimes(2);
  expect(writes()).toHaveLength(1);
});

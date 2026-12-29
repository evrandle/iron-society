import { expect,test } from "vitest";
import { parseTelegramUpdate,readTelegramBody,telegramPhone,telegramSecretMatches } from "../lib/server/telegram";

test("requires a matching sender ID for a shared contact and normalizes international phone numbers",()=>{
  const share=(user_id?:number)=>parseTelegramUpdate({update_id:1,message:{chat:{id:42,type:"private"},from:{id:42},
    contact:{phone_number:"1 (202) 555-0183",user_id}}});
  expect(share(42)?.ownContact).toBe(true);
  expect(share(41)?.ownContact).toBe(false);
  expect(share()?.ownContact).toBe(false);
  expect(telegramPhone(share(42)!.contact!.phone_number)).toBe("+12025550183");
  expect(telegramPhone("+44 20 7946 0958")).toBe("+442079460958");
  expect(telegramPhone("020 7946 0958")).toBeUndefined();
  expect(telegramPhone("+12025550183 ext 9")).toBeUndefined();
});

test("only accepts messages and callbacks from the owner of a private chat",()=>{
  const chat={id:42,type:"private"},from={id:42};
  expect(parseTelegramUpdate({update_id:1,message:{chat,from,text:"bench 185x5"}})).toMatchObject({chat:42,text:"bench 185x5"});
  expect(parseTelegramUpdate({update_id:1,message:{chat:{...chat,type:"group"},from}})).toBeUndefined();
  expect(parseTelegramUpdate({update_id:1,message:{chat,from:{id:41}}})).toBeUndefined();
  expect(parseTelegramUpdate({update_id:1,callback_query:{id:"a",message:{chat},from,data:"log:abc"}})?.callback?.data).toBe("log:abc");
});

test("authenticates exact webhook secrets and enforces inclusive byte limits",async()=>{
  expect(telegramSecretMatches("private-secret","private-secret")).toBe(true);
  expect(telegramSecretMatches("private-secret","private-secreu")).toBe(false);
  expect(telegramSecretMatches("private-secret",null)).toBe(false);
  expect((await readTelegramBody(new Response("test"),4))?.toString()).toBe("test");
  expect(await readTelegramBody(new Response("test"),3)).toBeNull();
});

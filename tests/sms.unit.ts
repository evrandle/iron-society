import { describe,expect,it,vi } from "vitest";
import { smsClub,smsInput } from "../lib/server/sms-inbound";
import { smsConfig,validTwilioSignature } from "../lib/server/twilio";
import { parseWorkoutText } from "../lib/server/workout-text";

describe("workout SMS",()=>{
  it("validates a fixed Twilio form signature and rejects tampered forms or a different public URL",()=>{
    const url="https://mycompany.com/myapp.php?foo=1&bar=2";
    const form=new URLSearchParams({To:"+18005551212",From:"+14158675310",Caller:"+14158675310",Digits:"1234",CallSid:"CA1234567890ABCDE"});
    const signature="GvWf1cFY/Q7PnoempGyD5oXAezc=";
    expect(validTwilioSignature(url,form,signature,"12345")).toBe(true);
    expect(validTwilioSignature(url+"/",form,signature,"12345")).toBe(false);
    form.set("Digits","1235");
    expect(validTwilioSignature(url,form,signature,"12345")).toBe(false);
  });

  it("checks the sender and message ID, and routes to the most recently joined active club",()=>{
    const params=new URLSearchParams({From:"+12025550123",To:"+12025550100",MessageSid:"SM"+"a".repeat(32),Body:" bench 185x5x3 "});
    expect(smsInput(params)).toMatchObject({success:true,data:{Body:"bench 185x5x3"}});
    params.set("From","12025550123");
    expect(smsInput(params).success).toBe(false);
    expect(smsClub(["original","latest"])).toBe("latest");
    expect(smsClub([])).toBeUndefined();
  });

  it("doesn't enable fake SMS in production",()=>{
    expect(smsConfig({NODE_ENV:"test",IRON_DEPLOYMENT:"production",IRON_SMS_MODE:"fake"})).toBeUndefined();
    expect(smsConfig({NODE_ENV:"test",IRON_DEMO:"1"})).toMatchObject({mode:"fake"});
  });

  it("reuses log-mode parsing with prescribed movements and flags unapplied fragments",async()=>{
    vi.stubEnv("IRON_LLM_MODE","fake");
    try{
      const parsed=await parseWorkoutText({mode:"log",text:"barbell row 135x10x3; unclear"},"imperial",[{name:"Barbell row",kind:"strength"}]);
      expect(parsed.exercises).toMatchObject([{name:"Barbell row",sets:3,reps:10,load:135}]);
      expect(parsed.unapplied).toEqual(["unclear"]);
    }finally{vi.unstubAllEnvs();}
  });
});

import { expect,it } from "vitest";
import { assertProductionConfig,isProductionDeployment } from "../scripts/production-config.mjs";

const production:NodeJS.ProcessEnv={
  NODE_ENV:"production",
  IRON_DEPLOYMENT:"production",IRON_DEMO:"0",IRON_EMAIL_MODE:"resend",RESEND_API_KEY:"test-secret",
  IRON_EMAIL_FROM:"hello@send.example.com",DATABASE_URL:"postgresql://db/example",IRON_CONNECTION_KEY:"ab".repeat(32),
};

it("allows the local demo build and accepts a valid production deployment",()=>{
  expect(isProductionDeployment({NODE_ENV:"production",IRON_DEMO:"1"})).toBe(false);
  expect(()=>assertProductionConfig({NODE_ENV:"production",IRON_DEMO:"1",IRON_EMAIL_MODE:"sandbox",IRON_ALLOW_RESET:"1"})).not.toThrow();
  expect(()=>assertProductionConfig(production)).not.toThrow();
});

it.each([{IRON_DEMO:"1"},{IRON_EMAIL_MODE:"sandbox"},{IRON_ALLOW_RESET:"1"}])(
  "refuses an unsafe setting even when only Render identifies the deployment: %j",
  unsafe=>{
    expect(()=>assertProductionConfig({...production,IRON_DEPLOYMENT:undefined,RENDER:"true",...unsafe})).toThrow("Production deployment cannot enable");
  },
);

it("rejects missing service configuration and a connection key in the wrong format",()=>{
  expect(()=>assertProductionConfig({...production,IRON_CLOCK:"2026-01-01"})).toThrow("cannot set IRON_CLOCK");
  expect(()=>assertProductionConfig({...production,RESEND_API_KEY:" "})).toThrow("Production requires Resend");
  expect(()=>assertProductionConfig({...production,DATABASE_URL:""})).toThrow("Production requires DATABASE_URL");
  expect(()=>assertProductionConfig({...production,IRON_CONNECTION_KEY:"a".repeat(63)})).toThrow("64 hex characters");
});

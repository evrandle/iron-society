export function isProductionDeployment(env=process.env){
  return env.IRON_DEPLOYMENT==="production"||env.RENDER==="true";
}

export function assertProductionConfig(env=process.env){
  if(!isProductionDeployment(env))return;
  if(env.IRON_DEMO==="1"||env.IRON_EMAIL_MODE==="sandbox"||env.IRON_ALLOW_RESET==="1"){
    throw new Error("Production deployment cannot enable demo mode, sandbox email, or database reset.");
  }
  if(env.IRON_CLOCK)throw new Error("Production deployment cannot set IRON_CLOCK.");
  if(env.IRON_EMAIL_MODE!=="resend"||!env.RESEND_API_KEY?.trim()||!env.IRON_EMAIL_FROM?.trim()){
    throw new Error("Production requires Resend email mode, RESEND_API_KEY, and IRON_EMAIL_FROM.");
  }
  if(!env.DATABASE_URL?.trim())throw new Error("Production requires DATABASE_URL.");
  if(!/^[a-f0-9]{64}$/i.test(env.IRON_CONNECTION_KEY??"")){
    throw new Error("Production requires IRON_CONNECTION_KEY to contain 64 hex characters.");
  }
}

if(import.meta.main)assertProductionConfig();

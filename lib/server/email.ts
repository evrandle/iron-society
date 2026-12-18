type Email={to:string;subject:string;text:string};
type Delivery="sent"|"rejected"|"uncertain";

export function emailLoginAvailable(){
  return process.env.IRON_EMAIL_MODE==="sandbox"||
    (process.env.IRON_EMAIL_MODE==="resend"&&Boolean(process.env.RESEND_API_KEY?.trim()&&process.env.IRON_EMAIL_FROM?.trim()));
}

async function sendResend(email:Email):Promise<Delivery>{
  const key=process.env.RESEND_API_KEY?.trim(),from=process.env.IRON_EMAIL_FROM?.trim();
  if(process.env.IRON_EMAIL_MODE!=="resend"||!key||!from)return "rejected";
  try{
    const response=await fetch("https://api.resend.com/emails",{
      method:"POST",headers:{Authorization:`Bearer ${key}`,"Content-Type":"application/json"},
      body:JSON.stringify({...email,to:[email.to],from}),signal:AbortSignal.timeout(10_000),redirect:"error",
    });
    if(response.ok)return "sent";
    if(response.status>=400&&response.status<500&&response.status!==408)return "rejected";
    if(response.status===503&&(await response.json())?.name==="dns_lookup_failed")return "rejected";
    return "uncertain";
  }catch{return "uncertain";}
}

export async function deliverLoginCode(to:string,code:string):Promise<Delivery>{
  if(process.env.IRON_EMAIL_MODE==="sandbox"){
    console.info("[sandbox email] %s verification code: %s",to,code);
    return "sent";
  }
  return sendResend({to,subject:"Your Iron Society sign-in code",
    text:`Your Iron Society sign-in code is ${code}. It expires in 10 minutes. If you didn't request this code, you can ignore this email.`});
}

export async function deliverInvite(to:string,club:string,path:string):Promise<"sent"|"failed"|undefined>{
  if(process.env.IRON_EMAIL_MODE!=="resend")return;
  let url:URL;
  try{
    const origin=new URL(process.env.IRON_PUBLIC_URL||process.env.RENDER_EXTERNAL_URL||"");
    url=new URL(path,origin);
    if(origin.protocol!=="https:"||origin.username||origin.password||url.origin!==origin.origin)return "failed";
  }catch{return "failed";}
  const delivery=await sendResend({to,subject:"Your Iron Society club invitation",
    text:`You've been invited to join ${club} on Iron Society. Open this single-use link within seven days and sign in with this email address:\n\n${url.href}`});
  return delivery==="sent"?"sent":"failed";
}

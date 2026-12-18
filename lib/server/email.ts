type Email={to:string;subject:string;text:string};

export function emailLoginAvailable(){
  return process.env.IRON_EMAIL_MODE==="sandbox"||
    (process.env.IRON_EMAIL_MODE==="resend"&&Boolean(process.env.RESEND_API_KEY?.trim()&&process.env.IRON_EMAIL_FROM?.trim()));
}

async function sendResend(email:Email):Promise<boolean>{
  const key=process.env.RESEND_API_KEY?.trim(),from=process.env.IRON_EMAIL_FROM?.trim();
  if(process.env.IRON_EMAIL_MODE!=="resend"||!key||!from)return false;
  try{
    const response=await fetch("https://api.resend.com/emails",{
      method:"POST",headers:{Authorization:`Bearer ${key}`,"Content-Type":"application/json"},
      body:JSON.stringify({...email,to:[email.to],from}),signal:AbortSignal.timeout(10_000),redirect:"error",
    });
    return response.ok;
  }catch{return false;}
}

export async function deliverLoginCode(to:string,code:string){
  if(process.env.IRON_EMAIL_MODE==="sandbox"){
    console.info("[sandbox email] %s verification code: %s",to,code);
    return true;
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
  const sent=await sendResend({to,subject:"Your Iron Society club invitation",
    text:`You've been invited to join ${club} on Iron Society. Open this single-use link within seven days and sign in with this email address:\n\n${url.href}`});
  return sent?"sent":"failed";
}

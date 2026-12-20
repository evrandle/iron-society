import { after } from "next/server";
import { logInboundSms,smsInput } from "@/lib/server/sms-inbound";
import { smsConfig,validTwilioSignature } from "@/lib/server/twilio";
import { writeWorkoutRecap } from "@/lib/server/workout-recap";

function twiml(message:string|null){
  const body=message?.replace(/[<>&]/g,char=>char==="<"?"&lt;":char===">"?"&gt;":"&amp;");
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${body?`<Message>${body}</Message>`:""}</Response>`,
    {headers:{"Content-Type":"application/xml; charset=utf-8","Cache-Control":"no-store"}});
}

export async function POST(request:Request){
  const config=smsConfig();
  if(!config)return new Response(null,{status:503});
  if(request.headers.get("content-type")?.split(";")[0]?.trim()!=="application/x-www-form-urlencoded")
    return new Response(null,{status:415});
  const signature=request.headers.get("x-twilio-signature");
  const incoming=new URL(request.url);
  if(!signature||incoming.search)return new Response(null,{status:403});
  const reader=request.body?.getReader();
  if(!reader)return new Response(null,{status:400});
  try{
    const chunks:Uint8Array[]=[];
    let bytes=0;
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      bytes+=value.length;
      if(bytes>24000){await reader.cancel();return new Response(null,{status:413});}
      chunks.push(value);
    }
    const params=new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
    if(!validTwilioSignature(new URL("/api/sms/inbound",config.origin).href,params,signature,config.authToken))
      return new Response(null,{status:403});
    if(["From","To","Body","MessageSid"].some(key=>params.getAll(key).length!==1))return new Response(null,{status:400});
    const input=smsInput(params);
    if(!input.success)return twiml(null);
    return twiml(await logInboundSms(input.data,config,(club,id,version)=>after(()=>writeWorkoutRecap(club,id,version))));
  }catch{
    return new Response(null,{status:500});
  }
}

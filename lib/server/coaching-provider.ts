import { z } from "zod";

const headlines=["Training week in review","The week on the training floor","Another week in the books"] as const;
export const bulletinHeadlines=headlines;
const phrase=z.enum(headlines);
type Aggregate={workouts:number;members:number;priorWorkouts:number};

export async function bulletinStyle(facts:Aggregate,fetcher=fetch){
  const endpoint=process.env.IRON_COACH_AI_ENDPOINT,key=process.env.IRON_COACH_AI_KEY,model=process.env.IRON_COACH_AI_MODEL;
  if(!endpoint||!key||!model)return null;
  try{
    const url=new URL(endpoint);
    if(url.protocol!=="https:"&&!(process.env.IRON_DEMO==="1"&&url.origin.startsWith("http://127.0.0.1:")))return null;
    const result=await fetcher(url,{method:"POST",redirect:"error",signal:AbortSignal.timeout(3000),
      headers:{"Authorization":`Bearer ${key}`,"Content-Type":"application/json"},body:JSON.stringify({
        model,messages:[{role:"system",content:`Choose an exact headline from ${JSON.stringify(headlines)}. Return JSON with only a headline field. Do not add facts.`},
          {role:"user",content:JSON.stringify(facts)}],response_format:{type:"json_object"},max_tokens:64,
      })});
    if(!result.ok)return null;
    const body=z.object({choices:z.array(z.object({message:z.object({content:z.string().max(200)})})).min(1)}).parse(await result.json());
    return z.strictObject({headline:phrase}).parse(JSON.parse(body.choices[0].message.content)).headline;
  }catch{return null;}
}

import { z } from "zod";
import { isProductionDeployment } from "../../scripts/production-config.mjs";

export function workoutAIProvider(){
  const mode=process.env.IRON_LLM_MODE;
  if(!isProductionDeployment()&&(mode==="fake"||(!mode&&process.env.IRON_DEMO==="1")))return "fake";
  if((!mode||mode==="openai")&&process.env.OPENAI_API_KEY?.trim())return "openai";
}

export async function workoutAI({instructions,input,name,schema,maxTokens}:{
  instructions:string;input:object;name:string;schema:object;maxTokens:number
},fetcher:typeof fetch){
  const model=process.env.IRON_LLM_MODEL?.trim()||"gpt-5.6-sol";
  const result=await fetcher("https://api.openai.com/v1/responses",{
    method:"POST",redirect:"error",signal:AbortSignal.timeout(15000),
    headers:{"Authorization":`Bearer ${process.env.OPENAI_API_KEY?.trim()}`,"Content-Type":"application/json"},
    body:JSON.stringify({model,store:false,...(["gpt-5.4-mini","gpt-5.6-sol"].includes(model)?{reasoning:{effort:"none"}}:{}),
      max_output_tokens:maxTokens,instructions,input:JSON.stringify(input),
      text:{format:{type:"json_schema",name,strict:true,schema}}})
  });
  if(!result.ok)throw new Error();
  const body=z.object({status:z.literal("completed"),output:z.array(z.object({
    type:z.string(),content:z.array(z.object({type:z.string(),text:z.string().optional()})).optional()
  }))}).parse(await result.json());
  const content=body.output.flatMap(item=>item.type==="message"?item.content??[]:[]).filter(item=>item.type==="output_text");
  if(content.length!==1||!content[0].text)throw new Error();
  return JSON.parse(content[0].text) as unknown;
}

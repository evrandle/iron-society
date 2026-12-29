import { after } from "next/server";
import { handleTelegram } from "@/lib/server/telegram-logging";
import { attachTelegramPhoto,completeWorkoutRecap } from "@/lib/server/telegram-workout-media";
import { parseTelegramUpdate,readTelegramBody,telegramConfig,telegramRequest,telegramSecretMatches } from "@/lib/server/telegram";

export async function POST(request:Request){
  const config=telegramConfig();
  if(!config)return new Response(null,{status:503});
  if(!telegramSecretMatches(config.secret,request.headers.get("x-telegram-bot-api-secret-token")))
    return new Response(null,{status:401});
  const body=await readTelegramBody(request,32*1024);
  if(!body)return new Response(null,{status:413});
  let data:unknown;
  try{data=JSON.parse(body.toString("utf8"));}catch{return new Response(null,{status:400});}
  const update=parseTelegramUpdate(data);
  if(!update)return new Response(null,{status:200});
  try{
    const reply=await handleTelegram(update,config,(client,club,photo)=>attachTelegramPhoto(client,club,photo,config));
    const completed=reply?.completed;
    if(completed)after(()=>completeWorkoutRecap(completed.club,completed.id,completed.version));
    if(update.callback)await telegramRequest(config,"answerCallbackQuery",{callback_query_id:update.callback.id}).catch(()=>undefined);
    if(reply)await telegramRequest(config,"sendMessage",{chat_id:update.chat,text:reply.text,
      link_preview_options:{is_disabled:true},reply_markup:reply.buttons?{inline_keyboard:reply.buttons}:
        reply.contactKeyboard==="request"?{keyboard:[[{text:"Share my phone number",request_contact:true}]],resize_keyboard:true,one_time_keyboard:true}:
        reply.contactKeyboard==="remove"?{remove_keyboard:true}:undefined});
    return new Response(null,{status:200});
  }catch{
    console.error("Iron Society could not process a Telegram update.");
    return new Response(null,{status:500});
  }
}

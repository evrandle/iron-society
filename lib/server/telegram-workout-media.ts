import type { PoolClient } from "pg";
import { renderWorkoutCard } from "@/app/api/[[...path]]/workout-card";
import { throttle } from "./auth";
import { photoSize,uploadPhoto } from "./club-history";
import { db,Problem } from "./db";
import type { ClubContext } from "./membership";
import { readTelegramBody,telegramConfig,telegramRequest,type TelegramConfig,type TelegramUpdate } from "./telegram";
import { workoutRecapCard,writeWorkoutRecap } from "./workout-recap";

export async function attachTelegramPhoto(client:PoolClient,club:ClubContext,update:TelegramUpdate,config:TelegramConfig){
  await throttle(`photo:${club.athlete}`,12,3600000,client);
  const caption=update.caption?.trim()??"";
  if(caption.length>100)throw new Problem(400,"Photo captions must be 100 characters or shorter.");
  const variants=update.photo!.filter(p=>(p.file_size??0)<=photoSize).sort((a,b)=>b.width*b.height-a.width*a.height);
  if(!variants.length)throw new Problem(413,"Photos must be 4 MB or smaller.");
  const {rows:[workout]}=await client.query<{id:string}>(`select id from workouts
    where club=$1 and athlete=$2 and private_provider is null
      and (status='completed' or (status='active' and
        (started_at is not null or draft->'rows' @> '[{"done":true}]'::jsonb)))
    order by (status='active') desc, case when status='active' then started_at end desc nulls last,
      performed_at desc, finished_at desc nulls last, id limit 1`,[club.id,club.athlete]);
  if(!workout)throw new Problem(404,"Log a workout first, then send its photo.");
  const file=await telegramRequest(config,"getFile",{file_id:variants[0].file_id}) as {file_path?:string;file_size?:number}|undefined;
  if(!file?.file_path||!/^photos\/[\w.-]+$/.test(file.file_path))throw new Problem(400,"Couldn’t download this photo. Try sending it again.");
  if((file.file_size??0)>photoSize)throw new Problem(413,"Photos must be 4 MB or smaller.");
  const response=await fetch(new URL(`/file/bot${config.token}/${file.file_path}`,config.api),{
    redirect:"error",signal:AbortSignal.timeout(8000)
  });
  if(!response.ok)throw new Problem(502,"Couldn’t download this photo. Try sending it again.");
  const bytes=await readTelegramBody(response,photoSize);
  if(!bytes)throw new Problem(413,"Photos must be 4 MB or smaller.");
  await uploadPhoto(club,{workout:workout.id,caption,data:bytes.toString("base64")},client);
  return {text:`Photo attached: ${new URL(`/train/session/${workout.id}`,config.origin)}`};
}

export async function completeWorkoutRecap(club:ClubContext,id:string,version:number){
  const config=telegramConfig();
  const {rows:[link]}=config?await db.query<{chat_id:string}>("select chat_id from telegram_links where athlete=$1",[club.athlete]):{rows:[]};
  await writeWorkoutRecap(club,id,version);
  if(!config||!link)return;
  try{
    const card=await workoutRecapCard(club,id);
    const png=await renderWorkoutCard(card);
    const claimed=await db.query(`insert into telegram_recap_deliveries(workout)
      select w.id from workouts w join telegram_links l on l.athlete=w.athlete
      where w.id=$1 and w.version=$2 and w.athlete=$3 and l.chat_id=$4 and w.status='completed'
      on conflict do nothing`,[id,version,club.athlete,link.chat_id]);
    if(!claimed.rowCount)return;
    const exercises=card.exercises.map(({name})=>name).join(", ");
    const fallback=`Completed ${card.stats.completed} set(s) or segment(s).`;
    const workoutUrl=String(new URL(`/train/session/${id}`,config.origin));
    const caption=[exercises,card.recap?.analysis??fallback,...(card.recap?.quips??[])].filter(Boolean).join("\n\n");
    const form=new FormData();
    form.set("chat_id",link.chat_id);
    form.set("caption",`${caption.slice(0,1024-workoutUrl.length-2).trimEnd()}\n\n${workoutUrl}`);
    form.set("document",await png.blob(),"iron-society-workout.png");
    await telegramRequest(config,"sendDocument",form);
  }catch{
    console.error("Iron Society could not send a Telegram workout recap.");
  }
}

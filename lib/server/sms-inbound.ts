import { z } from "zod";
import { workoutTextLimit } from "../workout-text";
import type { Draft } from "../training";
import { throttle } from "./auth";
import { db,now,Problem } from "./db";
import { clubsFor } from "./membership";
import { phoneNumber,type SmsConfig } from "./twilio";
import { parseWorkoutText,prescribedMovements,workoutTextAvailable } from "./workout-text";
import { saveSmsWorkout,smsWorkoutTarget } from "./workouts";
import type { ClubContext } from "./membership";

const inboundInput=z.object({From:phoneNumber,To:phoneNumber,MessageSid:z.string().regex(/^SM[\da-f]{32}$/i),Body:z.string().trim()});
export const smsInput=(params:URLSearchParams)=>inboundInput.safeParse(Object.fromEntries(params));
export const smsClub=<T>(activeClubsOldestFirst:T[])=>activeClubsOldestFirst.at(-1);

export async function logInboundSms(input:z.infer<typeof inboundInput>,config:SmsConfig,onComplete?:(club:ClubContext,id:string,version:number)=>void){
  const received=now();
  const {From:phone,To:to,MessageSid:sid,Body:text}=input;
  if(to!==config.from)return null;
  const settings=new URL("/settings",config.origin);
  const command=text.toUpperCase();
  if(["STOP","STOPALL","UNSUBSCRIBE","CANCEL","END","QUIT","REVOKE","OPTOUT","START","UNSTOP"].includes(command))return null;
  if(command==="HELP"||command==="INFO")return `Iron Society: text workout results like bench 185x5x3. Link your number in Settings: ${settings}. Reply STOP to opt out.`;
  const {rows:[actor]}=await db.query<{id:string;units:Draft["units"];sharing:"club"|"private"}>(`select a.id,a.units,a.sharing
    from sms_phones p join athletes a on a.id=p.athlete where p.phone=$1 and a.onboarded`,[phone]);
  if(!actor)return `Add and verify your number in Iron Society Settings before texting a workout: ${settings}`;
  const club=smsClub(await clubsFor(actor.id));
  if(!club)return `Join a club in Iron Society before texting a workout: ${new URL("/home",config.origin)}`;
  if(!workoutTextAvailable())return "Workout texting is temporarily unavailable. Log your results in Train.";
  if((await db.query("select 1 from sms_receipts where sid=$1",[sid])).rowCount)return null;
  if(!text||text.length>workoutTextLimit)return `Text 1–${workoutTextLimit} characters of workout results, e.g. bench 185x5x3.`;
  try{
    await throttle(`workout-text:${actor.id}`,20,3600000);
    const target=await smsWorkoutTarget(club,actor.units,received);
    const result=await parseWorkoutText({mode:"log",text},actor.units,prescribedMovements(target.draft.rows),(url,options)=>
      fetch(url,{...options,signal:AbortSignal.timeout(10000)}));
    const flagged=result.unapplied.join("; ").replace(/[\u0000-\u001f\u007f]/g," ").slice(0,130);
    const warning=result.issues.length?` Needs review: ${flagged||`${result.issues.length} fragment(s) not logged`}.`:"";
    if(!result.exercises.length)return `No results logged.${warning} Try bench 185x5x3 or run 2 mi in 18 min.`;
    const saved=await saveSmsWorkout(club,phone,sid,target,actor.units,result.exercises,actor.sharing,received);
    if(!saved)return null;
    if(saved.version!==undefined)onComplete?.(club,saved.id,saved.version);
    return `${saved.completed?"Logged":"Added to unfinished workout:"} ${saved.added} set(s) or segment(s).${warning} Review or edit: ${new URL(`/train/session/${saved.id}`,config.origin)}`;
  }catch(error){
    if(error instanceof Problem)return `No results logged. ${error.message}`;
    throw error;
  }
}

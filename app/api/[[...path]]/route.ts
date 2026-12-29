import { after,NextRequest, NextResponse } from "next/server";
import { DateTime } from "luxon";
import { z } from "zod";
import { demoAthletes, login, logout, sendCode, throttle, viewer } from "@/lib/server/auth";
import { db, now, Problem } from "@/lib/server/db";
import { emailLoginAvailable } from "@/lib/server/email";
import { importHistory } from "@/lib/server/imports";
import { csvInput } from "@/lib/csv";
import { changeSeason, competition, saveSeason, seasonActionInput, seasonInput } from "@/lib/server/competition";
import { acceptInvite, clubFor, clubInput, clubsFor, createClub, createInvite, eraseAccount, leaveClub, manageMember, membershipInput, previewInvite, profileInput, revokeInvite, updateProfile } from "@/lib/server/membership";
import { copyOccurrence, deleteTemplate, favoriteTemplate, groupInput, groupWorkoutInput, joinPlan, moveInput, moveOccurrence, placementInput, placementPartnersInput, placeWorkout, planInput, planMeetup, publishPlan, removePlacement, rsvp, saveTemplate, setMeetupWorkout, skipOccurrence, templateInput, todayFor, updatePlacementPartners, votePlan } from "@/lib/server/plans";
import { discardWorkout, draftInput, editInput, finishInput, ownWorkout, saveDraft, saveFinished, startInput, startWorkout, workoutClub } from "@/lib/server/workouts";
import { comment, dashboard, feed, goalInput, react, recordTest, removeComment, storeGoal, testInput, workoutHistory } from "@/lib/server/dashboard";
import { date,uuid } from "@/lib/training";
import { addClubEvent,changeClubEvent,clubTraditions,eventInput,eventsAction,shareInput,shareWorkoutCard } from "@/lib/server/traditions";
import { annualRecap,changePhoto,photoAction,photoInput,photoPixels,photoSize,progressPhotos,recapShare,recapShareCard,recapYear,uploadPhoto,workoutPhotos } from "@/lib/server/club-history";
import { timingSafeEqual } from "node:crypto";
import { askCoaching,askInput,coaching,coachingEvidence,coachingFeedback,coachingPrefs,evidenceInput,publishDigest,rateDigest,reportWeek,runDigestJobs,setCoachingPrefs } from "@/lib/server/coaching";
import { approvalInput,approveCoachingPlan,builderInput,previewCoachingPlan } from "@/lib/server/coaching-plan";
import { beginStrava,changeConnection,completeStrava,connectionAction,connections,createConnectionState,healthInput,pairHealth,pairingInput,queueStrava,reviewActivity,reviewInput,runConnectionJobs,stravaCallback,syncHealth } from "@/lib/server/connections";
import { stravaEvent } from "@/lib/server/strava";
import { parseWorkoutText,prescribedMovements,textInput,workoutTextAvailable } from "@/lib/server/workout-text";
import { phoneNumber,smsConfig } from "@/lib/server/twilio";
import { removeSmsPhone,requestSmsCode,smsPhone,verifySmsCode } from "@/lib/server/sms-phones";
import { requestWorkoutRecap,visibleRecap,workoutRecap,workoutRecapCard,writeWorkoutRecap } from "@/lib/server/workout-recap";
import { renderWorkoutCard } from "./workout-card";
import { createTelegramLink,telegramStatus,unlinkTelegram } from "@/lib/server/telegram-logging";
import { completeWorkoutRecap } from "@/lib/server/telegram-workout-media";

export const dynamic="force-dynamic";
const cookie="iron_login";
const email=z.email().max(254).transform(value=>value.toLowerCase());
const inviteToken=z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const equal=(supplied:string,expected:string|undefined)=>{
  if(!expected)return false;
  const a=Buffer.from(supplied),b=Buffer.from(expected);
  return a.length===b.length&&timingSafeEqual(a,b);
};
const reply=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"no-store","Referrer-Policy":"same-origin"}});
const exerciseIntegerFields=new Map([["sets","Sets or repeats"],["reps","Minimum reps"],["repsMax","Maximum reps"],["rest","Rest seconds"]]);
function validationMessage(issue:z.core.$ZodIssue) {
  const [section,index,field]=issue.path;
  const label=typeof field==="string"?exerciseIntegerFields.get(field):undefined;
  if(section==="exercises"&&typeof index==="number"&&label){
    const fieldName=`Exercise ${index+1}: ${label}`;
    if(issue.code==="too_small") return `${fieldName} must be at least ${issue.minimum}.`;
    if(issue.code==="too_big") return `${fieldName} must be at most ${issue.maximum}.`;
    return `${fieldName} must be a whole number.`;
  }
  return [issue.path.join("."),issue.message].filter(Boolean).join(": ");
}
export async function GET(request:NextRequest) { return run(request); }
export async function POST(request:NextRequest) { return run(request); }
async function boundedJSON(request:NextRequest,limit:number,limitMessage:string){
  const reader=request.body?.getReader();
  if(!reader)throw new Problem(400,"A JSON body is required.");
  const chunks:Uint8Array[]=[];
  let bytes=0;
  while(true){
    const {done,value}=await reader.read();
    if(done)break;
    bytes+=value.length;
    if(bytes>limit){await reader.cancel();throw new Problem(413,limitMessage);}
    chunks.push(value);
  }
  try{return JSON.parse(Buffer.concat(chunks).toString("utf8"));}
  catch{throw new Problem(400,"Invalid JSON.");}
}
async function run(request:NextRequest) {
  try {
    const action=request.nextUrl.pathname.slice(5);
    const session=request.cookies.get(cookie)?.value;
    const query=request.nextUrl.searchParams;
    const post=request.method==="POST";
    if(post&&(action==="coaching-job"||action==="connection-job")){
      const secret=action==="coaching-job"?process.env.IRON_COACH_JOB_TOKEN:process.env.IRON_CONNECTION_JOB_TOKEN;
      if(!secret||!equal(request.headers.get("authorization")??"",`Bearer ${secret}`))throw new Problem(401,"Job authorization required.");
      return reply(await (action==="coaching-job"?runDigestJobs():runConnectionJobs()));
    }
    if(action.startsWith("strava-hook/")){
      if(!equal(action.slice(12),process.env.IRON_STRAVA_HOOK_SECRET))throw new Problem(404,"Webhook not found.");
      if(!post){
        if(query.get("hub.mode")!=="subscribe"||!equal(query.get("hub.verify_token")??"",process.env.IRON_STRAVA_VERIFY_TOKEN))
          throw new Problem(403,"Webhook verification failed.");
        return reply({"hub.challenge":z.string().min(1).max(200).parse(query.get("hub.challenge"))});
      }
      return reply(await queueStrava(stravaEvent.parse(await boundedJSON(request,8192,"Webhook is too large."))));
    }
    if(post) {
      const origin=request.headers.get("origin");
      if(origin && new URL(origin).host!==(request.headers.get("host")??request.nextUrl.host)) throw new Problem(403,"Invalid request origin.");
      if(!request.headers.get("content-type")?.startsWith("application/json")) throw new Problem(415,"JSON is required.");
    }
    if(post&&action==="health-sync"){
      const key=request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1]??"";
      return reply(await syncHealth(key,healthInput.parse(await boundedJSON(request,65536,"Health sync batch is too large."))));
    }
    if(post&&action==="health-pair")return reply(await pairHealth(pairingInput.parse(await boundedJSON(request,1024,"Pairing request is too large.")).code));
    const body=post&&!["upload-photo","workout-text"].includes(action) ? await request.json().catch(()=>{throw new Problem(400,"Invalid JSON.");}) : null;
    if(!post && action==="invite") {
      const invite=inviteToken.safeParse(query.get("token"));
      return reply(invite.success?await previewInvite(invite.data,await viewer(session)):null);
    }
    if(post && ["request-code","verify","demo-login"].includes(action)) {
      const address=email.parse(body?.email);
      await throttle(`auth:${request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim()??"local"}`,80,900000);
      if(action==="request-code"){
        const delivery=await sendCode(address);
        return reply({sent:delivery==="sent"});
      }
      const key=await login(address,action==="verify"?z.string().regex(/^\d{6}$/).parse(body.code):null);
      const response=reply({signedIn:true});
      response.cookies.set(cookie,key,{httpOnly:true,sameSite:"lax",secure:request.nextUrl.protocol==="https:",path:"/",maxAge:30*86400});
      return response;
    }
    if(post && action==="logout") {
      await logout(session);
      const response=reply({signedOut:true});
      response.cookies.delete(cookie);
      return response;
    }
    const actor=await viewer(session);
    if(!post && action==="bootstrap") {
      const {id,name,initials,units,timezone,days,sharing,onboarded,email}=actor??{};
      const sms=actor?smsConfig():undefined;
      return reply({demo:process.env.IRON_DEMO==="1",demoAthletes:process.env.IRON_DEMO==="1"?demoAthletes:[],
        sandbox:process.env.IRON_EMAIL_MODE==="sandbox",emailLogin:emailLoginAvailable(),workoutText:!!actor&&workoutTextAvailable(),actor:actor?{id,name,initials,units,timezone,days,sharing,onboarded,email}:null,
        sms:sms?{to:sms.from,phone:await smsPhone(actor.id),sandbox:sms.mode==="fake",available:workoutTextAvailable()}:null,
        clubs:actor?await clubsFor(actor.id):[]});
    }
    if(!actor) throw new Problem(401,"Sign in to continue.");
    if(!post&&action==="telegram-status")return reply(await telegramStatus(actor.id));
    if(post&&action==="telegram-unlink")return reply(await unlinkTelegram(actor.id));
    if(post&&action==="telegram-link"){
      if(!actor.onboarded)throw new Problem(403,"Set up your Iron Society profile first.");
      return reply(await createTelegramLink(actor.id));
    }
    if(post&&["sms-request","sms-verify","sms-remove"].includes(action)){
      if(action==="sms-remove")return reply(await removeSmsPhone(actor.id));
      const config=smsConfig();
      if(!config||!workoutTextAvailable()||!actor.onboarded)throw new Problem(503,"Workout texting is unavailable.");
      if(action==="sms-request")return reply(await requestSmsCode(actor.id,phoneNumber.parse(body?.phone),config));
      return reply(await verifySmsCode(actor.id,uuid.parse(body?.challenge),z.string().regex(/^\d{6}$/,"Enter the six-digit code.").parse(body?.code),config));
    }
    if(!post&&action==="strava-callback"){
      const result=await completeStrava(actor.id,stravaCallback.parse(Object.fromEntries(query)));
      const response=NextResponse.redirect(new URL(`/connections?strava=${result.status}`,request.url),303);
      response.headers.set("Referrer-Policy","no-referrer");response.headers.set("Cache-Control","no-store");
      return response;
    }
    if(post && action==="accept-invite") return reply(await acceptInvite(actor.id,actor.email,inviteToken.parse(body.token)));
    if(post && action==="create-club") return reply(await createClub(actor.id,clubInput.parse(body)));
    if(post && action==="profile") { await updateProfile(actor.id,profileInput.parse(body)); return reply({saved:true}); }
    if(post && action==="delete-account") {
      z.literal("DELETE").parse(body.confirmation);
      if(process.env.IRON_DEMO==="1" && demoAthletes.some(athlete=>athlete.email===actor.email))
        throw new Problem(403,"Shared demo accounts cannot be deleted.");
      await eraseAccount(actor.id,actor.email);
      const response=reply({deleted:true});response.cookies.delete(cookie);return response;
    }
    if(!post && action==="workout-club"){
      const workout=await workoutClub(actor.id,uuid.parse(query.get("id")));
      return reply({...await clubFor(actor.id,workout.club),own:workout.own});
    }
    const c=await clubFor(actor.id,uuid.parse(query.get("club")??body?.club));
    if(!post) {
      if(action==="dashboard") {
        const today=todayFor(c);
        const start=date.parse(query.get("start")??DateTime.fromISO(today).startOf("week").toISODate());
        const end=date.parse(query.get("end")??DateTime.fromISO(start).plus({days:27}).toISODate());
        if(end<start || DateTime.fromISO(end).diff(DateTime.fromISO(start),"days").days>62) throw new Problem(400,"Invalid calendar range.");
        return reply({...await dashboard(c,start,end,session!),today});
      }
      if(action==="feed") return reply(await feed(c,query.get("cursor"),session!));
      if(action==="workout-history") return reply(await workoutHistory(c,query.get("cursor")));
      if(action==="competition") return reply(await competition(c,uuid.optional().parse(query.get("season")??undefined)));
      if(action==="coaching") return reply(await coaching(c,date.optional().parse(query.get("week")??undefined)));
      if(action==="connections") return reply(await connections(c));
      if(action==="coaching-evidence") return reply(await coachingEvidence(c,evidenceInput.parse(Object.fromEntries(query))));
      if(action==="traditions") return reply(await clubTraditions(c));
      if(action==="annual-recap") return reply(await annualRecap(c,recapYear.parse(query.get("year"))));
      if(action==="progress-photos") return reply(await progressPhotos(c,session!,query.get("cursor"),uuid.optional().parse(query.get("member")??undefined)));
      if(action==="workout-photos") return reply(await workoutPhotos(c,session!,uuid.parse(query.get("id"))));
      if(action==="workout-recap") return reply(await workoutRecap(c,uuid.parse(query.get("id"))));
      if(action==="workout-recap-card") return await renderWorkoutCard(await workoutRecapCard(c,uuid.parse(query.get("id"))));
      if(action==="photo"){
        const id=uuid.parse(query.get("id")),etag=`"${id}"`;
        const cached=request.headers.get("if-none-match")?.split(",").some(tag=>{
          const value=tag.trim();
          return value==="*"||value.replace(/^W\//,"")===etag;
        })??false;
        const pixels=await photoPixels(c,session!,id,z.coerce.number().int().positive().parse(query.get("expires")),query.get("signature")??"",cached);
        return new NextResponse(pixels,{status:cached?304:200,headers:{"Content-Type":"image/jpeg","Cache-Control":"private, no-cache",
          "ETag":etag,"Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"}});
      }
      if(action==="workout") return reply(await ownWorkout(c,uuid.parse(query.get("id"))));
      if(action==="export") {
        const [workouts,observations,goals]=await Promise.all([
          db.query(`select w.*,case when w.status='completed' then ${visibleRecap} end export_recap
            from workouts w where athlete=$1 and club=$2`,[actor.id,c.id]),
          ...["observations","goals"].map(table=>db.query(`select * from ${table} where athlete=$1 and club=$2`,[actor.id,c.id]))
        ]);
        return reply({exportedAt:now(),workouts:workouts.rows.map(({export_recap,...workout})=>{
          delete workout.recap_dependencies;
          delete workout.recap_job;
          delete workout.recap_requested_at;
          return {...workout,recap:export_recap};
        }),observations:observations.rows,goals:goals.rows});
      }
    } else {
      switch(action) {
        case "workout-text": {
          const input=textInput.parse(await boundedJSON(request,128*1024,"Workout notes and clarification are too long."));
          await throttle(`workout-text:${actor.id}`,20,3600000);
          const workout=input.mode==="log"?await ownWorkout(c,input.workout):null;
          return reply(await parseWorkoutText(input,actor.units,prescribedMovements(workout?.draft.rows??[])));
        }
        case "strava-connect":
          await throttle(`connection:${actor.id}`,20,3600000);
          return reply(await beginStrava(c));
        case "connection-action":
          await throttle(`connection:${actor.id}`,20,3600000);
          return reply(await changeConnection(c,connectionAction.parse(body)));
        case "apple-pair-code":
          await throttle(`connection:${actor.id}`,20,3600000);
          return reply({code:await createConnectionState(c,"apple-health")});
        case "activity-review": return reply(await reviewActivity(c,reviewInput.parse(body)));
        case "coaching-preferences": return reply(await setCoachingPrefs(c,coachingPrefs.parse(body)));
        case "coaching-feedback": return reply(await rateDigest(c,coachingFeedback.parse(body)));
        case "coaching-publish":
          if(c.role==="member")throw new Problem(403,"Only staff can publish a club bulletin.");
          await throttle(`coaching-publish:${c.id}`,12,3600000);
          return reply(await publishDigest(c,reportWeek.parse(body).week));
        case "coaching-ask":
          await throttle(`coaching-ask:${c.athlete}`,40,3600000);
          return reply(await askCoaching(c,askInput.parse(body)));
        case "coaching-plan":
          await throttle(`coaching-plan:${c.athlete}`,20,3600000);
          return reply(await previewCoachingPlan(c,builderInput.parse(body),actor.units));
        case "coaching-approve": return reply(await approveCoachingPlan(c,approvalInput.parse(body)));
        case "invite": return reply(await createInvite(c,z.object({recipient:email.optional()}).parse(body).recipient));
        case "season": return reply(await saveSeason(c,seasonInput.parse(body)));
        case "season-action": return reply(await changeSeason(c,seasonActionInput.parse(body)));
        case "club-event": return reply(await addClubEvent(c,eventInput.parse(body)));
        case "club-event-action": return reply(await changeClubEvent(c,eventsAction.parse(body)));
        case "workout-share-card": return reply(await shareWorkoutCard(c,uuid.parse(body.id),shareInput.parse(body)));
        case "recap-share-card": return reply(await recapShareCard(c,recapShare.parse(body)));
        case "upload-photo": await throttle(`photo:${actor.id}`,12,3600000);return reply(await uploadPhoto(c,photoInput.parse(await boundedJSON(request,Math.ceil(photoSize/3)*4+4096,"Photos must be 4 MB or smaller."))),201);
        case "change-photo": return reply(await changePhoto(c,photoAction.parse(body)));
        case "revoke-invite": await revokeInvite(c,uuid.parse(body.id)); break;
        case "member": await manageMember(c,membershipInput.parse(body)); break;
        case "template": return reply(await saveTemplate(c,templateInput.parse(body),actor.units));
        case "delete-template": await deleteTemplate(c,uuid.parse(body.id),z.number().int().positive().parse(body.version)); break;
        case "place-workout": return reply(await placeWorkout(c,placementInput.parse(body),actor.units));
        case "remove-placement": await removePlacement(c,uuid.parse(body.id),z.number().int().positive().parse(body.version)); break;
        case "favorite": return reply(await favoriteTemplate(c,uuid.parse(body.id),z.boolean().parse(body.on)));
        case "publish": return reply(await publishPlan(c,planInput.parse(body),actor.units));
        case "join-plan": return reply(await joinPlan(c,uuid.parse(body.id),actor.units,z.record(z.string().max(100),z.number().min(0).max(2000).nullable()).parse(body.overrides??{}),z.boolean().parse(body.replaceFuture??false)));
        case "vote-plan": await votePlan(c,uuid.parse(body.id),z.boolean().parse(body.support)); break;
        case "placement-partners": return reply(await updatePlacementPartners(c,placementPartnersInput.parse(body),actor.units)??{saved:true});
        case "meetup": return reply(await planMeetup(c,groupInput.parse(body)));
        case "meetup-workout": return reply(await setMeetupWorkout(c,groupWorkoutInput.parse(body)));
        case "rsvp": await rsvp(c,uuid.parse(body.id),z.boolean().parse(body.attending)); break;
        case "move": return reply(await moveOccurrence(c,moveInput.parse(body)));
        case "skip": await skipOccurrence(c,uuid.parse(body.id)); break;
        case "copy-occurrence": return reply(await copyOccurrence(c,uuid.parse(body.id),date.parse(body.due),z.boolean().parse(body.allowOverlap??false)));
        case "start": return reply(await startWorkout(c,startInput.parse(body)));
        case "draft": return reply(await saveDraft(c,draftInput.parse(body)));
        case "finish":
        case "edit": {
          const input=(action==="edit"?editInput:finishInput).parse(body);
          const saved=await saveFinished(c,input,action==="edit");
          after(()=>action==="finish"?completeWorkoutRecap(c,input.id,saved.version):writeWorkoutRecap(c,input.id,saved.version));
          return reply(saved);
        }
        case "workout-recap": {
          const id=uuid.parse(body.id),job=await requestWorkoutRecap(c,id);
          after(()=>writeWorkoutRecap(c,id,job.version,job.recap_job));
          return reply({pending:true},202);
        }
        case "discard": await discardWorkout(c,uuid.parse(body.id)); break;
        case "csv-preview": return reply(await importHistory(c,csvInput.parse(body),false));
        case "csv-import": return reply(await importHistory(c,csvInput.parse(body),true));
        case "react": await react(c,uuid.parse(body.id),z.boolean().parse(body.on)); break;
        case "comment": await comment(c,uuid.parse(body.id),z.string().trim().min(1).max(1000).parse(body.body)); break;
        case "remove-comment": await removeComment(c,uuid.parse(body.id)); break;
        case "test": return reply(await recordTest(c,testInput.parse(body)));
        case "goal": return reply(await storeGoal(c,goalInput.parse(body)));
        case "leave": await leaveClub(c); break;
        default: throw new Problem(404,"Action not found.");
      }
      return reply({saved:true});
    }
    throw new Problem(404,"Action not found.");
  } catch(error) {
    if(error instanceof Problem) return reply({error:error.message,details:error.details},error.status);
    if(error instanceof z.ZodError) return reply({error:error.issues.map(validationMessage).join("; ")},400);
    console.error("[iron] request failed",error instanceof Error?error.message:"unknown error");
    return reply({error:"We couldn't complete this request. Try again."},500);
  }
}

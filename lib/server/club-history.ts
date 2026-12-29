import { createHmac,timingSafeEqual } from "node:crypto";
import { DateTime } from "luxon";
import sharp from "sharp";
import type { PoolClient } from "pg";
import { z } from "zod";
import { MM_PER_MILE } from "../domain";
import { workoutPhotoLimit } from "../photo-image";
import { date,sharing,uuid } from "../training";
import { db,now,Problem,transaction } from "./db";
import type { ClubContext } from "./membership";
import type { PhotoWorkout,WorkoutPhoto } from "../view";

export const photoSize=4*1024*1024;
export const photoInput=z.object({caption:z.string().trim().max(100).default(""),takenOn:date.optional(),workout:uuid.optional(),
  data:z.base64().max(Math.ceil(photoSize/3)*4)}).refine(p=>p.workout||p.takenOn,"Choose a photo date.");
export const photoAction=z.object({id:uuid,visibility:sharing.nullable()});
export const recapYear=z.coerce.number().int().min(1900).max(9998);
const recapOptions=z.object({workouts:z.boolean(),miles:z.boolean(),awards:z.boolean()});
export const recapShare=z.object({year:recapYear,fields:recapOptions}).refine(r=>Object.values(r.fields).some(Boolean));
const local=(c:ClubContext)=>DateTime.fromJSDate(now(),{zone:c.timezone});
const hidden=()=>new Problem(404,"Photo not found.");
const signature=(session:string,c:ClubContext,id:string,expires:number)=>
  createHmac("sha256",session).update(`${c.id}:${c.athlete}:${id}:${expires}`).digest("hex");

const photoCursor=z.object({date,at:z.iso.datetime(),id:uuid});
type PhotoRow=Omit<WorkoutPhoto,"url">;
const photoFields=`p.id,p.athlete,a.name,p.caption,coalesce(w.local_date,p.taken_on)::text taken_on,
  coalesce(w.visibility,p.visibility) visibility,p.workout`;
const photoSource=`from progress_photos p
  join memberships m on (m.club,m.athlete)=(p.club,p.athlete) and m.status='active'
  join athletes a on a.id=p.athlete left join workouts w on w.id=p.workout`;
const visibleWorkout=`w.status<>'discarded' and (w.athlete=$2 or (w.status='completed' and w.visibility='club'))`;
const visiblePhoto=`((p.workout is null and (p.athlete=$2 or p.visibility='club')) or (${visibleWorkout}))`;
export function photoLinkExpiration(time: number){
  const hour=60*60_000;
  return (Math.floor(time/hour)+2)*hour;
}
function signedPhotos(c:ClubContext,session:string,rows:PhotoRow[]):WorkoutPhoto[]{
  const expires=photoLinkExpiration(+now());
  return rows.map(p=>({...p,url:`/api/photo?club=${c.id}&id=${p.id}&expires=${expires}&signature=${signature(session,c,p.id,expires)}`}));
}
export async function progressPhotos(c:ClubContext,session:string,cursor:string|null,member?:string){
  let marker:z.infer<typeof photoCursor>|null=null;
  if(cursor!==null){
    try{marker=photoCursor.parse(JSON.parse(Buffer.from(cursor,"base64url").toString()));}
    catch{throw new Problem(400,"Invalid photo vault cursor.");}
  }
  const {rows}=await db.query<PhotoRow&{at:string}>(`select ${photoFields},
    to_char(p.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') at ${photoSource}
    where p.club=$1 and ${visiblePhoto} and ($6::uuid is null or p.athlete=$6)
      and ($3::date is null or (coalesce(w.local_date,p.taken_on),p.created_at,p.id)<($3,$4::timestamptz,$5::uuid))
    order by coalesce(w.local_date,p.taken_on) desc,p.created_at desc,p.id desc limit 61`,
    [c.id,c.athlete,marker?.date??null,marker?.at??null,marker?.id??null,member??null]);
  const last=rows[59];
  return {items:signedPhotos(c,session,rows.slice(0,60).map(({at,...photo})=>{void at;return photo;})),
    next:rows.length>60?Buffer.from(JSON.stringify({date:last.taken_on,at:last.at,id:last.id})).toString("base64url"):null};
}
export async function feedPhotos(c:ClubContext,session:string,ids:string[]){
  if(!ids.length)return [];
  const {rows}=await db.query<PhotoRow>(`select ${photoFields} ${photoSource}
    where p.club=$1 and p.workout=any($3::uuid[]) and w.status='completed' and w.visibility='club' and ${visiblePhoto}
    order by p.created_at,p.id`,[c.id,c.athlete,ids]);
  return signedPhotos(c,session,rows);
}
export async function workoutPhotos(c:ClubContext,session:string,id:string):Promise<PhotoWorkout>{
  const {rows:[workout]}=await db.query<Omit<PhotoWorkout,"photos">&{group_id:string|null}>(`select w.id,w.title,w.local_date::text,
    w.volume_g,w.distance_mm,w.athlete,a.name,o.group_workout group_id from workouts w
    join memberships m on (m.club,m.athlete)=(w.club,w.athlete) and m.status='active'
    join athletes a on a.id=w.athlete left join occurrences o on o.id=w.occurrence
    where w.club=$1 and w.id=$3 and ${visibleWorkout}`,[c.id,c.athlete,id]);
  if(!workout)throw new Problem(404,"Workout not found.");
  const {group_id,...summary}=workout;
  const {rows}=await db.query<PhotoRow>(`select ${photoFields} ${photoSource}
    left join occurrences o on o.id=w.occurrence
    where p.club=$1 and p.workout is not null and ${visiblePhoto}
      and (p.workout=$3 or (o.group_workout=$4 and w.status='completed'))
    order by (p.workout=$3) desc,p.created_at,p.id`,[c.id,c.athlete,id,group_id]);
  return {...summary,photos:signedPhotos(c,session,rows)};
}
export async function photoPixels(c:ClubContext,session:string,id:string,expires:number,sig:string,cached:boolean){
  if(expires<+now()||!/^[a-f0-9]{64}$/.test(sig)||!timingSafeEqual(Buffer.from(sig),Buffer.from(signature(session,c,id,expires))))throw hidden();
  const {rows:[p]}=await db.query<{pixels:Buffer|null}>(`select case when not $4::boolean then p.pixels end pixels ${photoSource}
    where p.club=$1 and p.id=$3 and ${visiblePhoto}`,[c.id,c.athlete,id,cached]);
  if(!p)throw hidden();
  return p.pixels?new Uint8Array(p.pixels):null;
}
export async function uploadPhoto(c:ClubContext,input:z.infer<typeof photoInput>,client?:PoolClient){
  if(!input.workout&&input.takenOn!>local(c).toISODate()!)throw new Problem(400,"Choose a date no later than today.");
  const data=Buffer.from(input.data,"base64");
  if(data.length>photoSize)throw new Problem(413,"Photos must be 4 MB or smaller.");
  let pixels:Buffer;
  try{
    const image=sharp(data,{limitInputPixels:20_000_000,failOn:"error"});
    const {format,pages}=await image.metadata();
    if(!format||!["jpeg","png","webp"].includes(format)||(pages??1)>1)throw new Error();
    pixels=await image.rotate().resize({width:1600,height:1600,fit:"inside",withoutEnlargement:true}).jpeg({quality:82}).toBuffer();
  }catch{throw new Problem(400,"Use a valid, non-animated JPEG, PNG or WebP image.");}
  const save=async (client:PoolClient)=>{
    let takenOn=input.takenOn;
    if(input.workout){
      const membership=await client.query("select 1 from memberships where club=$1 and athlete=$2 and status='active' for share",[c.id,c.athlete]);
      if(!membership.rowCount)throw hidden();
      const {rows:[target]}=await client.query<{local_date:string}>(`select w.local_date::text from workouts w
        where w.club=$1 and w.athlete=$2 and w.id=$3 and w.status<>'discarded' for update`,
        [c.id,c.athlete,input.workout]);
      if(!target)throw new Problem(404,"Workout not found.");
      const {rows:[count]}=await client.query<{total:number}>("select count(*)::int total from progress_photos where workout=$1",[input.workout]);
      if(count.total>=workoutPhotoLimit)throw new Problem(409,`A workout can have up to ${workoutPhotoLimit} photos.`);
      takenOn=target.local_date;
    }
    const {rows:[row]}=await client.query<{id:string}>(`insert into progress_photos(club,athlete,caption,taken_on,pixels,workout)
      values($1,$2,$3,$4,$5,$6) returning id`,[c.id,c.athlete,input.caption,takenOn,pixels,input.workout??null]);
    return row;
  };
  return client?save(client):transaction(save);
}
export async function changePhoto(c:ClubContext,input:z.infer<typeof photoAction>){
  const result=input.visibility===null?
    await db.query("delete from progress_photos where club=$1 and athlete=$2 and id=$3",[c.id,c.athlete,input.id]):
    await db.query("update progress_photos set visibility=$4 where club=$1 and athlete=$2 and id=$3 and workout is null",[c.id,c.athlete,input.id,input.visibility]);
  if(!result.rowCount)throw hidden();
  return {saved:true};
}

export async function annualRecap(c:ClubContext,year:number){
  const start=DateTime.fromObject({year},{zone:c.timezone}),end=start.plus({years:1}),through=local(c);
  if(start>through)throw new Problem(400,"Choose the current year or a past year.");
  const params=[c.id,c.athlete,start.toJSDate(),end.toJSDate(),through.toJSDate()];
  const [workouts,awards]=await Promise.all([
    db.query<{workouts:number;distance:number}>(`select count(*)::int workouts,coalesce(sum(distance_mm),0)::float8 distance
      from workouts where club=$1 and athlete=$2 and status='completed' and visibility='club'
      and performed_at >= $3 and performed_at < $4 and performed_at <= $5`,params),
    db.query<{name:string;kind:string}>(`select name,kind from club_awards where club=$1 and athlete=$2
      and awarded_at >= $3 and awarded_at < $4 and awarded_at <= $5 order by awarded_at,id`,params),
  ]);
  return {year,workouts:workouts.rows[0].workouts,miles:workouts.rows[0].distance/MM_PER_MILE,awards:awards.rows};
}
export async function recapShareCard(c:ClubContext,input:z.infer<typeof recapShare>){
  const recap=await annualRecap(c,input.year);
  return {year:recap.year,...(input.fields.workouts?{workouts:recap.workouts}:{}),...(input.fields.miles?{miles:recap.miles}:{}),
    ...(input.fields.awards?{awards:recap.awards.length}:{})};
}
export type Recap=Awaited<ReturnType<typeof annualRecap>>;
export type RecapCard=Awaited<ReturnType<typeof recapShareCard>>;
export type PhotoPage=Awaited<ReturnType<typeof progressPhotos>>;

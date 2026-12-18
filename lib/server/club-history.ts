import { createHmac,timingSafeEqual } from "node:crypto";
import { DateTime } from "luxon";
import sharp from "sharp";
import { z } from "zod";
import { MM_PER_MILE } from "../domain";
import { date,sharing,uuid } from "../training";
import { db,now,Problem } from "./db";
import type { ClubContext } from "./membership";

export const photoSize=4*1024*1024;
export const photoInput=z.object({caption:z.string().trim().max(100),takenOn:date,
  data:z.base64().max(Math.ceil(photoSize/3)*4)});
export const photoAction=z.object({id:uuid,visibility:sharing.nullable()});
export const recapYear=z.coerce.number().int().min(1900).max(9998);
const recapOptions=z.object({workouts:z.boolean(),miles:z.boolean(),awards:z.boolean()});
export const recapShare=z.object({year:recapYear,fields:recapOptions}).refine(r=>Object.values(r.fields).some(Boolean));
const local=(c:ClubContext)=>DateTime.fromJSDate(now(),{zone:c.timezone});
const hidden=()=>new Problem(404,"Photo not found.");
const signature=(session:string,c:ClubContext,id:string,expires:number)=>
  createHmac("sha256",session).update(`${c.id}:${c.athlete}:${id}:${expires}`).digest("hex");

const photoCursor=z.object({date,id:uuid});
export async function progressPhotos(c:ClubContext,session:string,cursor:string|null){
  let marker:z.infer<typeof photoCursor>|null=null;
  if(cursor!==null){
    try{marker=photoCursor.parse(JSON.parse(Buffer.from(cursor,"base64url").toString()));}
    catch{throw new Problem(400,"Invalid photo vault cursor.");}
  }
  const {rows}=await db.query<{id:string;athlete:string;name:string;caption:string;taken_on:string;visibility:"private"|"club"}>(
    `select p.id,p.athlete,a.name,p.caption,p.taken_on::text,p.visibility from progress_photos p
    join memberships m on (m.club,m.athlete)=(p.club,p.athlete) and m.status='active' join athletes a on a.id=p.athlete
    where p.club=$1 and (p.athlete=$2 or p.visibility='club') and ($3::date is null or (p.taken_on,p.id)<($3,$4::uuid))
    order by p.taken_on desc,p.id desc limit 61`,[c.id,c.athlete,marker?.date??null,marker?.id??null]);
  const expires=+now()+5*60_000;
  const last=rows[59];
  return {items:rows.slice(0,60).map(p=>({...p,url:`/api/photo?club=${c.id}&id=${p.id}&expires=${expires}&signature=${signature(session,c,p.id,expires)}`})),
    next:rows.length>60?Buffer.from(JSON.stringify({date:last.taken_on,id:last.id})).toString("base64url"):null};
}
export async function photoPixels(c:ClubContext,session:string,id:string,expires:number,sig:string){
  if(expires<+now()||!/^[a-f0-9]{64}$/.test(sig)||!timingSafeEqual(Buffer.from(sig),Buffer.from(signature(session,c,id,expires))))throw hidden();
  const {rows:[p]}=await db.query<{pixels:Buffer}>(`select p.pixels from progress_photos p
    join memberships m on (m.club,m.athlete)=(p.club,p.athlete) and m.status='active'
    where p.club=$1 and p.id=$2 and (p.athlete=$3 or p.visibility='club')`,[c.id,id,c.athlete]);
  if(!p)throw hidden();
  return new Uint8Array(p.pixels);
}
export async function uploadPhoto(c:ClubContext,input:z.infer<typeof photoInput>){
  if(input.takenOn>local(c).toISODate()!)throw new Problem(400,"Choose a date no later than today.");
  const data=Buffer.from(input.data,"base64");
  if(data.length>photoSize)throw new Problem(413,"Photos must be 4 MB or smaller.");
  let pixels:Buffer;
  try{
    const image=sharp(data,{limitInputPixels:20_000_000,failOn:"error"});
    const {format,pages}=await image.metadata();
    if(!format||!["jpeg","png","webp"].includes(format)||(pages??1)>1)throw new Error();
    pixels=await image.rotate().resize({width:1600,height:1600,fit:"inside",withoutEnlargement:true}).jpeg({quality:82}).toBuffer();
  }catch{throw new Problem(400,"Use a valid, non-animated JPEG, PNG or WebP image.");}
  const {rows:[row]}=await db.query<{id:string}>(`insert into progress_photos(club,athlete,caption,taken_on,pixels)
    values($1,$2,$3,$4,$5) returning id`,[c.id,c.athlete,input.caption,input.takenOn,pixels]);
  return row;
}
export async function changePhoto(c:ClubContext,input:z.infer<typeof photoAction>){
  const result=input.visibility===null?
    await db.query("delete from progress_photos where club=$1 and athlete=$2 and id=$3",[c.id,c.athlete,input.id]):
    await db.query("update progress_photos set visibility=$4 where club=$1 and athlete=$2 and id=$3",[c.id,c.athlete,input.id,input.visibility]);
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

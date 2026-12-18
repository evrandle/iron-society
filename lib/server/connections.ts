import { DateTime } from "luxon";
import type { PoolClient } from "pg";
import { z } from "zod";
import { draft,uuid } from "../training";
import { digest,token } from "./auth";
import { db,now,Problem,transaction } from "./db";
import type { ClubContext } from "./membership";
import { authorizeStrava,exchangeStrava,ProviderError,seal,stravaActivity,stravaAPI,stravaConfig,unseal,type StravaEvent } from "./strava";

export const providers=z.enum(["strava","apple-health"]);
export const connectionAction=z.object({provider:providers,operation:z.enum(["retry","disconnect","revoke","delete-data"])});
type Provider=z.infer<typeof providers>;
type Connection={id:string;club:string;athlete:string;timezone:string;provider:Provider;status:string;external_owner:string|null;error:string|null;
  scopes:string[];credentials:string|null;expires_at:Date|null;last_sync:Date|null;next_sync:Date|null;device_digest:string|null};
type Activity={external:string;name:string;sport:string;start:Date;seconds:number;meters:number};
const sports:Record<string,string>={Run:"Run",TrailRun:"Run",VirtualRun:"Run",Walk:"Walk",Hike:"Hike",Ride:"Bike",MountainBikeRide:"Bike",
  GravelRide:"Bike",VirtualRide:"Bike",NordicSki:"Ski",AlpineSki:"Ski",BackcountrySki:"Ski",Rowing:"Row",VirtualRow:"Row",Swim:"Swim"};
const revokePending="Strava revocation pending";
const scope=(c:{club:string;athlete:string})=>`strava:${c.club}:${c.athlete}`;
const locked=async(client:PoolClient,club:string,athlete:string,provider:Provider)=>{
  await client.query("select id from athletes where id=$1 for update",[athlete]);
  const {rows:[c]}=await client.query<Connection>(`select t.*,c.timezone from training_connections t join clubs c on c.id=t.club
    join memberships m on (m.club,m.athlete)=(t.club,t.athlete) and m.status='active'
    where t.club=$1 and t.athlete=$2 and t.provider=$3 for update of t for share of m`,[club,athlete,provider]);
  return c;
};
export async function createConnectionState(c:ClubContext,purpose:Provider){
  const value=token();
  await db.query(`insert into connection_states values($1,$2,$3,$4,$5)`,[digest(value),c.id,c.athlete,purpose,new Date(+now()+5*60_000)]);
  return value;
}
async function consumeState(value:string,purpose:Provider,athlete?:string){
  const {rows:[state]}=await db.query<{club:string;athlete:string}>(`delete from connection_states s using memberships m
    where s.digest=$1 and s.purpose=$2 and s.expires_at>$3 and ($4::uuid is null or s.athlete=$4)
    and (m.club,m.athlete)=(s.club,s.athlete) and m.status='active' returning s.club,s.athlete`,[digest(value),purpose,now(),athlete??null]);
  if(!state)throw new Problem(400,"Connection code is invalid or expired. Start again.");
  return state;
}
export async function beginStrava(c:ClubContext){
  if(!stravaConfig())throw new Problem(503,"Strava is not configured.");
  return {url:authorizeStrava(await createConnectionState(c,"strava"))};
}
export const stravaCallback=z.object({state:z.string().regex(/^[A-Za-z0-9_-]{43}$/),code:z.string().min(1).max(200).optional(),
  scope:z.string().max(300).optional(),error:z.string().max(120).optional()});
export async function completeStrava(athlete:string,request:z.infer<typeof stravaCallback>){
  const state=await consumeState(request.state,"strava",athlete);
  const scopes=(request.scope??"").split(",");
  if(!request.code||request.error||!scopes.includes("activity:read"))return {status:"denied"};
  const data=await exchangeStrava({code:request.code});
  if(!data.athlete)throw new Problem(502,"Strava did not identify the connected athlete.");
  const owner=String(data.athlete.id);
  return transaction(async client=>{
    await client.query("select id from athletes where id=$1 for update",[athlete]);
    const {rows:[membership]}=await client.query("select 1 from memberships where club=$1 and athlete=$2 and status='active' for share",[state.club,athlete]);
    if(!membership)throw new Problem(403,"Club membership is no longer active.");
    const inserted=await client.query(`insert into training_connections(club,athlete,provider,external_owner,scopes,credentials,expires_at,status,next_sync)
      values($1,$2,'strava',$3,$4,$5,$6,'active',$7)
      on conflict(club,athlete,provider) do update set external_owner=excluded.external_owner,scopes=excluded.scopes,credentials=excluded.credentials,
        expires_at=excluded.expires_at,status='active',next_sync=excluded.next_sync,last_sync=null,error=null
      returning id`,[state.club,athlete,owner,scopes,seal({access:data.access_token,refresh:data.refresh_token},scope(state)),new Date(data.expires_at*1000),now()]);
    return {status:"connected",id:inserted.rows[0].id};
  }).catch(error=>{if(error?.code==="23505")throw new Problem(409,"This Strava account already has an active connection.");throw error;});
}
async function purge(client:PoolClient,id:string){
  await client.query(`delete from workouts w using connected_activities a
    where a.connection=$1 and (w.club,w.athlete,w.id)=(a.club,a.athlete,a.workout)`,[id]);
  await client.query("delete from connected_activities where connection=$1",[id]);
}
async function removedActivity(client:PoolClient,c:Connection,external:string){
  const {rows:[row]}=await client.query<{workout:string|null}>(`update connected_activities set state='removed',meters=0
    where connection=$1 and external_id=$2 and state<>'dismissed' returning workout`,[c.id,external]);
  if(row?.workout)await client.query("delete from workouts where id=$1 and club=$2 and athlete=$3",[row.workout,c.club,c.athlete]);
  if(c.provider==="apple-health"&&!row)await client.query(`insert into connected_activities(connection,club,athlete,external_id,sport,started_at,seconds,meters,state)
    values($1,$2,$3,$4,'',$5,0,0,'removed') on conflict do nothing`,[c.id,c.club,c.athlete,external,now()]);
}
export async function storeActivity(client:PoolClient,c:Connection,input:Activity){
  if(input.seconds<=0||+input.start>+now()+5*60_000)return;
  const {rows:[existing]}=await client.query<{workout:string|null;state:string;workout_version:number}>(`select a.workout,a.state,a.workout_version from connected_activities a
    where a.connection=$1 and a.external_id=$2 for update`,[c.id,input.external]);
  if(existing?.state==="dismissed"||(existing?.state==="removed"&&c.provider==="apple-health"))return;
  const local=DateTime.fromJSDate(input.start,{zone:c.timezone}).toISODate()!;
  const meters=Math.round(input.meters*1000);
  const id=existing?.workout??null;
  const details=draft.parse({units:"metric",rows:[{id:crypto.randomUUID(),exercise:input.sport,kind:"cardio",type:"work",done:true,
    load:null,reps:null,distance:meters/1_000_000,seconds:input.seconds,rest:0}]});
  let workout=id;
  let workoutVersion=existing?.workout_version??1;
  if(id){
    const {rows:[current]}=await client.query<{status:string;version:number}>(`select status,version from workouts where id=$1 for update`,[id]);
    const merged=await client.query("select 1 from activity_reviews where imported=$1 and decision='merge'",[id]);
    if(current?.status==="discarded"&&!merged.rowCount){
      await client.query("update connected_activities set state='dismissed' where connection=$1 and external_id=$2",[c.id,input.external]);
      return;
    }
    if(current?.version===workoutVersion){
      const {rows:[updated]}=await client.query<{version:number}>(`update workouts set title=$2,performed_at=$3,local_date=$4,started_at=$3,
        finished_at=$5,draft=$6,distance_mm=$7,version=version+1 where id=$1 and
        (title,started_at,finished_at,distance_mm,draft#>>'{rows,0,exercise}') is distinct from
        ($2::text,$3::timestamptz,$5::timestamptz,$7::bigint,$8::text) returning version`,
        [id,input.name,input.start,local,new Date(+input.start+input.seconds*1000),JSON.stringify(details),meters,input.sport]);
      if(updated)workoutVersion=updated.version;
    }
  }else{
    workoutVersion=1;
    const {rows:[saved]}=await client.query<{id:string}>(`insert into workouts(club,athlete,title,performed_at,local_date,timezone,
      started_at,finished_at,draft,distance_mm,status,visibility,private_provider)
      values($1,$2,$3,$4,$5,$6,$4,$7,$8,$9,'completed','private',$10) returning id`,
    [c.club,c.athlete,input.name,input.start,local,c.timezone,new Date(+input.start+input.seconds*1000),JSON.stringify(details),meters,c.provider]);
    workout=saved.id;
  }
  await client.query(`insert into connected_activities(connection,club,athlete,external_id,workout,sport,started_at,seconds,meters,workout_version)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict(connection,external_id) do update set workout=excluded.workout,sport=excluded.sport,
      started_at=excluded.started_at,seconds=excluded.seconds,meters=excluded.meters,workout_version=excluded.workout_version,state='present'`,
  [c.id,c.club,c.athlete,input.external,workout,input.sport,input.start,input.seconds,input.meters,workoutVersion]);
}
async function acceptStrava(client:PoolClient,c:Connection,value:unknown){
  const parsed=stravaActivity.safeParse(value);
  if(!parsed.success)return;
  const a=parsed.data,sport=sports[a.sport_type];
  const external=`${c.external_owner}:${a.id}`;
  if(sport)await storeActivity(client,c,{external,name:a.name.slice(0,100),sport,start:new Date(a.start_date),seconds:a.moving_time,meters:a.distance});
  else await removedActivity(client,c,external);
}
async function accessToken(client:PoolClient,c:Connection,force=false){
  if(!c.credentials||!c.expires_at)throw new Problem(409,"Connect Strava before syncing.");
  const current=unseal(c.credentials,scope(c));
  if(!force&&+c.expires_at>+now()+60_000)return current.access;
  const data=await exchangeStrava({refresh_token:current.refresh});
  c.credentials=seal({access:data.access_token,refresh:data.refresh_token},scope(c));
  c.expires_at=new Date(data.expires_at*1000);
  await client.query("update training_connections set credentials=$2,expires_at=$3 where id=$1",
    [c.id,c.credentials,c.expires_at]);
  return data.access_token;
}
async function disable(client:PoolClient,c:Connection,status:"revoked"|"disconnected",deleteData:boolean){
  await client.query(`update training_connections set status=$2,credentials=null,device_digest=null,expires_at=null,next_sync=null,error=null
    where id=$1`,[c.id,status]);
  await client.query("delete from connection_states where club=$1 and athlete=$2 and purpose=$3",[c.club,c.athlete,c.provider]);
  if(deleteData)await purge(client,c.id);
}
type Pending={event_key:string;object_id:string;object_type:string;aspect:string};
export async function queueStrava(event:StravaEvent){
  const sub=process.env.IRON_STRAVA_SUBSCRIPTION;
  if(!sub||String(event.subscription_id)!==sub)throw new Problem(403,"Unknown Strava subscription.");
  const key=digest(JSON.stringify([event.subscription_id,event.owner_id,event.object_id,event.object_type,event.aspect_type,event.event_time]));
  const result=await db.query(`insert into connection_events(event_key,owner_id,object_id,object_type,aspect,observed_at)
    select $1,$2,$3,$4,$5,$6 where exists(select 1 from training_connections where provider='strava' and external_owner=$2 and status='active')
    on conflict do nothing`,[key,String(event.owner_id),String(event.object_id),event.object_type,event.aspect_type,now()]);
  return {queued:!!result.rowCount};
}
export async function syncStrava(club:string,athlete:string,force=false){
  return transaction(async client=>{
    const c=await locked(client,club,athlete,"strava");
    if(!c||c.status!=="active"||!c.external_owner)return {status:"inactive"};
    if(c.error===revokePending)return {status:"revoke-pending"};
    if(c.next_sync&&+c.next_sync>+now()&&(!force||c.error==="Provider rate limit"))return {status:"deferred"};
    const {rows:events}=await client.query<Pending>(`select event_key,object_id,object_type,aspect
      from connection_events where owner_id=$1 and processed_at is null order by observed_at,event_key limit 20`,[c.external_owner]);
    try{
      let access=await accessToken(client,c);
      const get=async(path:string)=>{
        try{return await stravaAPI(path,access);}
        catch(error){
          if(!(error instanceof ProviderError)||error.status!==401)throw error;
          access=await accessToken(client,c,true);
          return stravaAPI(path,access);
        }
      };
      for(const e of events){
        try{
          if(e.object_type==="activity")await acceptStrava(client,c,await get(`/api/v3/activities/${e.object_id}`));
          else await get("/api/v3/athlete");
        }catch(error){
          if(!(error instanceof ProviderError)||![403,404].includes(error.status)||e.object_type!=="activity")throw error;
          await removedActivity(client,c,`${c.external_owner}:${e.object_id}`);
        }
        await client.query("update connection_events set processed_at=$2 where event_key=$1",[e.event_key,now()]);
      }
      const after=Math.floor((+(c.last_sync??now())-(c.last_sync?2:30)*86400_000)/1000);
      let complete=false;
      for(let page=1;page<=6;page++){
        const batch=z.array(z.unknown()).max(100).parse(await get(`/api/v3/athlete/activities?after=${after}&per_page=100&page=${page}`));
        if(!batch.length){complete=true;break;}
        if(page===6)break;
        for(const item of batch)await acceptStrava(client,c,item);
      }
      await client.query(`update training_connections set last_sync=$2,next_sync=$3,error=$4 where id=$1`,
        [c.id,complete?now():c.last_sync,new Date(+now()+3600_000),complete?null:"Reconciliation window is larger than the safety limit"]);
      return {status:complete?"synced":"partial"};
    }catch(error){
      if(error instanceof ProviderError&&(error.status===401||error.status===403||error.status===400)){
        await disable(client,c,"revoked",true);
        await client.query("update connection_events set processed_at=$2 where owner_id=$1 and processed_at is null",[c.external_owner,now()]);
        return {status:"revoked"};
      }
      const limited=error instanceof ProviderError&&error.status===429;
      await client.query("update training_connections set next_sync=$2,error=$3 where id=$1",
        [c.id,new Date(+now()+(limited?error.retry:900)*1000),limited?"Provider rate limit":"Sync failed; retry later"]);
      return {status:limited?"limited":"failed"};
    }
  });
}
export async function runConnectionJobs(){
  await db.query("delete from connection_states where expires_at<=$1",[now()]);
  await db.query("delete from connection_events where processed_at is not null and processed_at < $1",[new Date(+now()-30*86400_000)]);
  const {rows}=await db.query<{club:string;athlete:string}>(`select t.club,t.athlete from training_connections t join memberships m on (m.club,m.athlete)=(t.club,t.athlete)
    where m.status='active' and t.provider='strava' and t.status='active' and t.error is distinct from $2
      and (t.next_sync is null or t.next_sync<=$1)
    order by t.next_sync nulls first,t.id limit 5`,[now(),revokePending]);
  const results=[];
  for(const c of rows)results.push(await syncStrava(c.club,c.athlete));
  return {processed:results.length};
}
export async function changeConnection(c:ClubContext,input:z.infer<typeof connectionAction>){
  if(input.operation==="retry"){
    if(input.provider!=="strava")throw new Problem(400,"Start Apple Health sync from the companion.");
    return syncStrava(c.id,c.athlete,true);
  }
  const result=await transaction(async client=>{
    const conn=await locked(client,c.id,c.athlete,input.provider);
    if(!conn)throw new Problem(404,"Connection not found.");
    if(input.operation==="delete-data"){
      await disable(client,conn,"disconnected",true);
      return {status:"disconnected"};
    }
    if(input.operation==="revoke"&&conn.provider==="strava"&&conn.status==="active"){
      let access:string|undefined;
      try{access=await accessToken(client,conn);await stravaAPI("/oauth/deauthorize",access,"POST");}
      catch(e){
        if(!access||!(e instanceof ProviderError)||![401,403].includes(e.status)){
          await client.query("update training_connections set error=$2,next_sync=null where id=$1",[conn.id,revokePending]);
          return {status:"revoke-pending"};
        }
      }
    }
    await disable(client,conn,input.operation==="revoke"?"revoked":"disconnected",input.operation==="revoke");
    return {status:input.operation==="revoke"?"revoked":"disconnected"};
  });
  if(result.status==="revoke-pending")throw new Problem(502,"Strava revocation did not complete. Retry or revoke the app in Strava settings.");
  return result;
}
export async function connections(c:ClubContext){
  const {rows}=await db.query<{provider:Provider;status:string;scopes:string[];last_sync:string|null;next_sync:string|null;error:string|null}>(`
    select provider,status,scopes,last_sync,next_sync,error from training_connections where club=$1 and athlete=$2 order by provider`,[c.id,c.athlete]);
  return {stravaConfigured:!!stravaConfig(),connections:rows,reviews:await activityReviews(c,db)};
}
export const reviewInput=z.object({imported:uuid,candidate:uuid,decision:z.enum(["merge","separate","undo"])});
const sportNames:Record<string,RegExp>={
  Run:/\b(run|running|jog|treadmill)\b/i,Walk:/\b(walk|walking)\b/i,Hike:/\b(hike|hiking)\b/i,
  Bike:/\b(bike|cycling|ride)\b/i,Ski:/\b(ski|skiing)\b/i,Row:/\b(row|rowing)\b/i,Swim:/\b(swim|swimming)\b/i,
};
type Review={imported:string;candidate:string;importedTitle:string;candidateTitle:string;provider:Provider;sport:string;at:string;decision:"merge"|"separate"|null};
async function activityReviews(c:ClubContext,client:Pick<PoolClient,"query">,pair?:{imported:string;candidate:string}):Promise<Review[]>{
  const {rows}=await client.query<Review&{labels:string[];candidateSeconds:number;importedSeconds:number}>(`select a.workout imported,w.id candidate,
    i.title "importedTitle",w.title "candidateTitle",i.private_provider provider,a.sport,a.started_at::text at,r.decision,
    a.seconds "importedSeconds",d.seconds "candidateSeconds",d.labels
    from connected_activities a join workouts i on i.id=a.workout and i.private_provider is not null
    join workouts w on (w.club,w.athlete)=(a.club,a.athlete) and w.status='completed' and w.private_provider is null
    and (w.started_at between a.started_at - interval '2 minutes' and a.started_at + interval '2 minutes' or
      exists(select 1 from activity_reviews r where r.imported=i.id and r.candidate=w.id))
    left join activity_reviews r on r.imported=i.id and r.candidate=w.id
    cross join lateral (select sum((s->>'seconds')::float8) seconds,array_agg(s->>'exercise') labels
      from jsonb_array_elements(w.draft->'rows') s where s->>'kind'='cardio' and s->>'done'='true' and s->>'type'<>'warmup'
      and (s->>'seconds')::float8>0) d
    where a.club=$1 and a.athlete=$2 and a.state='present' and (r.candidate=w.id or
      (r.candidate is null and i.status='completed' and abs(d.seconds-a.seconds)<=a.seconds*0.05))
    and ($3::uuid is null or (i.id,w.id)=($3,$4::uuid))
    order by a.started_at desc,a.workout,w.id limit 200`,[c.id,c.athlete,pair?.imported??null,pair?.candidate??null]);
  return rows.flatMap(({labels,candidateSeconds:_,importedSeconds:__,...r})=>{
    void _;void __;
    const pattern=sportNames[r.sport];
    return r.decision||(pattern&&labels?.every(label=>pattern.test(label)))?[r]:[];
  });
}
export async function reviewActivity(c:ClubContext,input:z.infer<typeof reviewInput>){
  return transaction(async client=>{
    await client.query("select id from athletes where id=$1 for update",[c.athlete]);
    const [row]=await activityReviews(c,client,input);
    if(!row)throw new Problem(404,"Possible duplicate is no longer available.");
    if(input.decision==="undo"){
      if(row.decision==="merge"){
        await restoreReviewObservations(client,input.candidate,input.imported);
        await client.query("update workouts set status='completed' where id=$1",[input.imported]);
      }
      await client.query("delete from activity_reviews where imported=$1 and candidate=$2",[input.imported,input.candidate]);
    }else{
      if(input.decision==="merge"&&(await client.query(`select 1 from activity_reviews where imported=$1 and candidate<>$2 and decision='merge'`,
        [input.imported,input.candidate])).rowCount)throw new Problem(409,"Undo the current merge first.");
      if(row.decision==="merge"&&input.decision==="separate")throw new Problem(409,"Undo the current merge first.");
      await client.query(`insert into activity_reviews(club,athlete,imported,candidate,decision) values($1,$2,$3,$4,$5)
        on conflict(imported,candidate) do update set decision=excluded.decision`,[c.id,c.athlete,input.imported,input.candidate,input.decision]);
      if(input.decision==="merge"){
        await client.query(`with archived as (delete from observations where workout=$1 returning *)
          update activity_reviews set archived_observations=archived_observations ||
            coalesce((select jsonb_agg(to_jsonb(archived)) from archived),'[]'::jsonb)
          where imported=$1 and candidate=$2`,[input.imported,input.candidate]);
        await client.query("update workouts set status='discarded' where id=$1",[input.imported]);
      }
    }
    return {saved:true};
  });
}
async function restoreReviewObservations(client:PoolClient,candidate:string,imported?:string){
  await client.query(`insert into observations select saved.* from activity_reviews r
    join connected_activities a on a.workout=r.imported and a.state='present'
    cross join lateral jsonb_populate_recordset(null::observations,r.archived_observations) saved
    where r.candidate=$1 and r.decision='merge' and ($2::uuid is null or r.imported=$2)`,[candidate,imported??null]);
}
export async function detachCandidate(client:PoolClient,id:string){
  await restoreReviewObservations(client,id);
  await client.query(`update workouts w set status='completed' from activity_reviews r join connected_activities a on a.workout=r.imported and a.state='present'
    where r.candidate=$1 and r.decision='merge' and w.id=r.imported`,[id]);
  await client.query("delete from activity_reviews where candidate=$1",[id]);
}
export async function stopMemberConnections(client:PoolClient,club:string,athlete:string){
  await client.query(`update training_connections set status='disconnected',credentials=null,device_digest=null,expires_at=null,next_sync=null
    where club=$1 and athlete=$2 and status='active'`,[club,athlete]);
  await client.query("delete from connection_states where club=$1 and athlete=$2",[club,athlete]);
}
const deviceCode=z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const pairingInput=z.object({code:deviceCode});
export const healthInput=z.object({
  workouts:z.array(z.object({id:uuid,sport:z.enum(["Run","Walk","Hike","Bike","Ski","Row","Swim"]),
    start:z.iso.datetime({offset:true}),seconds:z.number().int().positive().max(86400),meters:z.number().min(0).max(1_000_000)})).max(100),
  deleted:z.array(uuid).max(100),scope:z.literal("workouts"),
});
export async function pairHealth(code:string){
  const state=await consumeState(code,"apple-health");
  const secret=token();
  await transaction(async client=>{
    await client.query("select id from athletes where id=$1 for update",[state.athlete]);
    if(!(await client.query("select 1 from memberships where club=$1 and athlete=$2 and status='active' for share",[state.club,state.athlete])).rowCount)
      throw new Problem(403,"Club membership is no longer active.");
    await client.query(`insert into training_connections(club,athlete,provider,scopes,device_digest,status)
      values($1,$2,'apple-health','{}',$3,'active') on conflict(club,athlete,provider)
      do update set scopes='{}',device_digest=excluded.device_digest,status='active',error=null`,[state.club,state.athlete,digest(secret)]);
  });
  return {token:secret};
}
export async function syncHealth(key:string,input:z.infer<typeof healthInput>){
  const valid=deviceCode.safeParse(key);
  if(!valid.success)throw new Problem(401,"Pair the companion before syncing.");
  const credential=digest(valid.data);
  const {rows:[state]}=await db.query<{club:string;athlete:string}>(`select club,athlete from training_connections
    where provider='apple-health' and device_digest=$1 and status='active'`,[credential]);
  if(!state)throw new Problem(401,"The companion is not paired.");
  return transaction(async client=>{
    const c=await locked(client,state.club,state.athlete,"apple-health");
    if(c?.device_digest!==credential||c.status!=="active")throw new Problem(401,"The companion is no longer paired.");
    for(const row of input.workouts)await storeActivity(client,c,{external:row.id.toLowerCase(),name:`Apple Health · ${row.sport}`,sport:row.sport,
      start:new Date(row.start),seconds:row.seconds,meters:row.meters});
    for(const id of input.deleted)await removedActivity(client,c,id.toLowerCase());
    await client.query("update training_connections set last_sync=$2,scopes='{workouts}',error=null where id=$1",[c.id,now()]);
    return {received:input.workouts.length,deleted:input.deleted.length};
  });
}
export type ConnectionsView=Awaited<ReturnType<typeof connections>>;

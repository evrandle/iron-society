import { DateTime } from "luxon";
import type { PoolClient } from "pg";
import { parseWorkouts, type CsvInput, type CsvResult } from "../csv";
import { summarize } from "../workout-math";
import { digest } from "./auth";
import { db,now,Problem,transaction } from "./db";
import type { ClubContext } from "./membership";
import { todayFor } from "./plans";

export async function importHistory(c:ClubContext,input:CsvInput,commit:boolean):Promise<CsvResult> {
  let parsed:ReturnType<typeof parseWorkouts>;
  try {parsed=parseWorkouts(input,todayFor(c));}
  catch (error) {throw new Problem(400,(error as Error).message);}
  const batches=parsed.workouts.flatMap(workout=>{
    if(workout.startedAt&&(+new Date(workout.startedAt)>+now()||DateTime.fromISO(workout.startedAt,{zone:c.timezone}).toISODate()!==workout.date)){
      parsed.errors.push({line:0,error:`“${workout.title}”: start time must be on its workout date in the club time zone and not in the future.`});
      return [];
    }
    return [{...workout,fingerprint:digest(JSON.stringify([
    workout.date,workout.title,workout.draft.units,workout.draft.rows.map(({exercise,kind,type,load,reps,distance,seconds})=>[exercise,kind,type,load,reps,distance,seconds])
    ,...(workout.startedAt?[workout.startedAt]:[])
  ]))}];});
  const work=async(client:Pick<PoolClient,"query">,write:boolean)=>{
    if(write)await client.query("select id from athletes where id=$1 for update",[c.athlete]);
    const {rows}=await client.query("select fingerprint from training_imports where club=$1 and athlete=$2 and fingerprint=any($3::text[])",[c.id,c.athlete,batches.map(item=>item.fingerprint)]);
    const duplicates=new Set(rows.map(row=>row.fingerprint));
    let imported=0;
    for(const batch of batches){
      if(!write||duplicates.has(batch.fingerprint))continue;
      const when=batch.startedAt?new Date(batch.startedAt):DateTime.fromISO(batch.date,{zone:c.timezone}).set({hour:12}).toJSDate();
      const summary=summarize(batch.draft);
      const {rows:[workout]}=await client.query(`insert into workouts(club,athlete,status,title,visibility,performed_at,local_date,timezone,started_at,finished_at,draft,volume_g,distance_mm)
        values($1,$2,'completed',$3,'private',$4,$5,$6,$4,$4,$7,$8,$9) returning id`,[c.id,c.athlete,batch.title,when,batch.date,c.timezone,JSON.stringify(batch.draft),summary.volume,summary.distance]);
      for(const item of summary.observations)await client.query(`insert into observations(club,athlete,workout,metric,protocol,attempt,value,performed_at,visibility,source)
        values($1,$2,$3,$4,$5,$6,$7,$8,'private','csv')`,[c.id,c.athlete,workout.id,item.metric,item.protocol,item.attempt,item.value,when]);
      await client.query("insert into training_imports(club,athlete,fingerprint,workout) values($1,$2,$3,$4)",[c.id,c.athlete,batch.fingerprint,workout.id]);
      await client.query("insert into outbox(club,source,kind,dedupe_key) values($1,$2,'import',$3)",[c.id,workout.id,`${workout.id}:1`]);
      imported++;
    }
    return {errors:parsed.errors,workouts:batches.map(item=>({title:item.title,date:item.date,units:item.draft.units,sets:item.draft.rows.length,duplicate:duplicates.has(item.fingerprint)})),...(write?{imported}:{})};
  };
  return commit?transaction(client=>work(client,true)):work(db,false);
}

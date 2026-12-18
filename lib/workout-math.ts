import { estMax, toGrams, toMillimeters } from "./domain";
import { liftMetric, type Draft } from "./training";

export function summarize(input:Draft) {
  let volume=0;
  let distance=0;
  let moving=0;
  const observations=new Map<string,{metric:string;protocol:string;attempt:string;value:number}>();
  for(const row of input.rows.filter((set)=>set.done&&set.type!=="warmup")) {
    if(row.kind==="cardio") {
      const seconds=Number.isFinite(row.seconds)?row.seconds:0;
      const dist=Number.isFinite(row.distance)?row.distance:0;
      if(seconds>0) { distance+=toMillimeters(dist,input.units); moving+=seconds; }
      continue;
    }
    const reps=Number.isFinite(row.reps)?Math.floor(row.reps):0;
    if(reps<1) continue;
    const metric=liftMetric(row.exercise);
    const load=toGrams(Number.isFinite(row.load)?row.load:0,input.units);
    volume+=load*reps;
    if(["strict-pull-up","push-up"].includes(metric)) {
      const key=`${metric}:strict-v1`;
      if(load===0&&(observations.get(key)?.value??0)<reps) observations.set(key,{metric,protocol:"strict-v1",attempt:"best",value:reps});
      continue;
    }
    const max=estMax(load,reps);
    for(const [protocol,value] of [["estimated-v1",max],["tested-v1",row.type==="tested"&&reps===1?load:null]] as const) {
      if(!value) continue;
      const key=`${metric}:${protocol}`;
      if((observations.get(key)?.value??0)<value) observations.set(key,{metric,protocol,attempt:"best",value});
    }
  }
  return {volume,distance,moving,observations:[...observations.values()]};
}

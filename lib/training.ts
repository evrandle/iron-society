import { z } from "zod";
import { fromGrams,fromMillimeters,toGrams,toMillimeters } from "./domain";

export const units = z.enum(["imperial","metric"]);
export const sharing = z.enum(["club","private"]);
export const uuid = z.uuid();
export const date = z.iso.date();
const maxSetLoad = 2000;
export const maxWorkoutSets = 160;
export const exercises = z.array(z.object({
  entryId: z.string().regex(/^[\da-f-]{36}(?::\d{1,2})?$/i).optional(),
  name: z.string().trim().min(1).max(100), kind: z.enum(["strength","cardio"]),
  sets: z.number().int().min(1).max(20).default(3), reps: z.number().int().min(1).max(200).default(5),
  repsMax: z.number().int().min(1).max(200).optional(), load: z.number().min(0).max(2000).optional(),
  fraction: z.number().min(.05).max(2).optional(), rest: z.number().int().min(0).max(3600).default(120),
  effort: z.number().min(0).max(10).optional(), superset: z.string().max(32).optional(),
  substitutions: z.string().max(300).optional(), instructions: z.string().max(1000).optional(),
  distance: z.number().min(0).max(1000).optional(), seconds: z.number().min(0).max(86400).optional(),
  paceFraction: z.number().min(.05).max(2).optional(),
  pace: z.string().max(32).optional(), zone: z.number().int().min(1).max(5).optional(),
  source: z.string().max(200).optional(), manualSeconds: z.number().min(0).max(86400).optional()
})).min(1).max(24).refine(rows=>{
  const ids=rows.flatMap(row=>row.entryId?[row.entryId]:[]);
  return new Set(ids).size===ids.length;
},"Exercise entry IDs must be unique.");
export const setRow = z.object({
  id: uuid, exercise: z.string().trim().min(1).max(100), kind: z.enum(["strength","cardio"]),
  type: z.enum(["work","warmup","tested"]), done: z.boolean(),
  load: z.number().min(0).max(maxSetLoad).nullable(), reps: z.number().min(0).max(200).nullable(),
  distance: z.number().min(0).max(1000).nullable(), seconds: z.number().min(0).max(86400).nullable(),
  rest: z.number().int().min(0).max(3600), effort: z.number().min(0).max(10).optional(),
  targetEffort: z.number().min(0).max(10).optional(),
  targetReps: z.tuple([z.number().int().min(1).max(200),z.number().int().min(1).max(200)]).optional(),
  instructions: z.string().max(1000).optional(),
  indoor: z.boolean().optional(), elevation: z.number().min(-10000).max(100000).optional(),
  averageHR: z.number().int().min(20).max(300).optional(), failed: z.number().min(0).max(200).optional()
}).superRefine((row,ctx)=>{
  if(row.done){
    const message=completedSetError(row);
    if(message)ctx.addIssue({code:"custom",message});
  }
});
export const draft = z.object({
  units, rows: z.array(setRow).max(maxWorkoutSets), restEnd: z.number().nullable().default(null),
  pausedAt: z.number().nullable().default(null), pausedMs: z.number().min(0).default(0),
  note: z.string().max(4000).default("")
});
export type Exercise = z.infer<typeof exercises>[number];
export type SetRow = z.infer<typeof setRow>;
export type Draft = z.infer<typeof draft>;
export function completedSetError(row:SetRow) {
  const fields=row.kind==="strength"?[row.load,row.reps]:[row.distance,row.seconds];
  if(fields.some(value=>!Number.isFinite(value)))return "Enter numeric values for every completed set before saving.";
  if(row.kind==="strength"&&(!Number.isInteger(row.reps)||(row.failed!==undefined&&!Number.isInteger(row.failed))))
    return "Completed sets must have whole-number reps.";
}
export function exerciseUnits(item:Exercise,from:string,to:string):Exercise {
  if(from===to)return item;
  return {...item,load:item.load===undefined?undefined:Number(fromGrams(toGrams(item.load,from),to).toFixed(3)),
    distance:item.distance===undefined?undefined:Number(fromMillimeters(toMillimeters(item.distance,from),to).toFixed(6))};
}
export function placementDesign(row:Exercise):Exercise{
  const {manualSeconds,...exercise}=row;
  if(row.kind==="cardio"&&row.source?.startsWith("Measured mile · "))return {...exercise,seconds:manualSeconds,source:undefined};
  return exercise;
}
export function formatTrainingLoad(load:number,mode:Draft["units"]) {
  return mode==="metric"?`${Number(load.toFixed(1))} kg`:`${load} lb`;
}
export function personalLoadInUnits(grams:number,mode:string) {
  return Math.min(maxSetLoad,Number(fromGrams(grams,mode).toFixed(3)));
}
export const defaultExercises: Exercise[] = [{ name:"Bench press", kind:"strength", sets:3,reps:5,load:225,rest:120 }];
export const slug = (name: string) => name.toLowerCase().trim().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");
export function planLifts(rows:Exercise[]){
  const counts=new Map<string,number>();
  return rows.flatMap((row,index)=>{
    if(row.kind!=="strength") return [];
    const name=slug(row.name), ordinal=(counts.get(name)??0)+1;
    counts.set(name,ordinal);
    return [{index,name:row.name,entryId:row.entryId,key:row.entryId??(ordinal===1?name:`${name}:${ordinal}`)}];
  });
}
export const planEntryId=(version:string,index:number)=>`${version}:${index}`;
export function previousPlanLoad(lift:ReturnType<typeof planLifts>[number],lifts:ReturnType<typeof planLifts>,prior?:{id:string;exercises:Exercise[];load_overrides_g:Record<string,number>}){
  if(!prior)return;
  const old=planLifts(prior.exercises);
  const sameMovement=(row:typeof lift)=>liftMetric(row.name)===liftMetric(lift.name);
  const identified=lift.entryId?old.find(row=>(row.entryId??planEntryId(prior.id,row.index))===lift.entryId):undefined;
  if(identified)return sameMovement(identified)?prior.load_overrides_g[identified.key]:undefined;
  const matches=old.filter(sameMovement);
  if(matches.length===1&&lifts.filter(sameMovement).length===1)return prior.load_overrides_g[matches[0].key];
}
const liftAliases:Record<string,string>={"strict-overhead-press":"overhead-press","strict-pull-ups":"strict-pull-up","consecutive-push-ups":"push-up"};
export const liftMetric=(name:string)=>{const key=slug(name);return Object.hasOwn(liftAliases,key)?liftAliases[key]:key;};
export const standards = {
  "bench-press": { name:"Bench press", protocol:"estimated-v1", type:"load", direction:1 },
  "back-squat": { name:"Back squat", protocol:"estimated-v1", type:"load", direction:1 },
  deadlift: { name:"Deadlift", protocol:"estimated-v1", type:"load", direction:1 },
  "overhead-press": { name:"Strict overhead press", protocol:"estimated-v1", type:"load", direction:1 },
  "strict-pull-up": { name:"Strict pull-ups", protocol:"strict-v1", type:"reps", direction:1 },
  "push-up": { name:"Consecutive push-ups", protocol:"strict-v1", type:"reps", direction:1 },
  "mile": { name:"Mile", protocol:"measured-outdoor-v1", type:"time", direction:-1 },
  "5k": { name:"5K", protocol:"measured-outdoor-v1", type:"time", direction:-1 },
  "10k": { name:"10K", protocol:"measured-outdoor-v1", type:"time", direction:-1 },
  "400m": { name:"400 m", protocol:"measured-outdoor-v1", type:"time", direction:-1 },
  "2k-row": { name:"2K row", protocol:"ergometer-v1", type:"time", direction:-1 },
  "broad-jump": { name:"Broad jump", protocol:"standing-v1", type:"distance", direction:1 },
  "sit-and-reach": { name:"Sit-and-reach", protocol:"toes-v1", type:"distance", direction:1 },
  "dead-hang": { name:"Dead hang", protocol:"strict-v1", type:"duration", direction:1 }
} as const;
export type Metric = keyof typeof standards;
export const strengthMovements=[
  ...Object.values(standards).filter(item=>item.type==="load"||item.type==="reps").map(item=>item.name),
  "Back extension","Barbell hip thrust","Barbell row","Bulgarian split squat","Cable chest fly","Cable crunch",
  "Cable face pull","Cable triceps pushdown","Chest-supported dumbbell row","Dumbbell curl","Dumbbell lateral raise",
  "Dumbbell reverse lunge","Dumbbell shoulder press","Front squat","Hammer curl","Incline dumbbell press",
  "Lat pulldown","Leg extension","Leg press","Lying leg curl","Overhead cable triceps extension","Romanian deadlift",
  "Seated cable row","Seated calf raise","Seated leg curl","Standing calf raise"
];
export const metrics = z.enum(Object.keys(standards) as [Metric,...Metric[]]);
export function benchmarkProtocols(metric:Metric) {
  const standard=standards[metric];
  const options:{mode:"standard"|"tested"|"indoor";id:string;label:string}[]=[
    {mode:"standard",id:standard.protocol,label:standard.type==="load"?"Estimated max":standard.protocol==="measured-outdoor-v1"?"Outdoor time":
      standard.type==="distance"?"Standing":standard.protocol==="ergometer-v1"?"Ergometer":"Strict"}
  ];
  if(standard.type==="load") options.push({mode:"tested",id:"tested-v1",label:"Tested single"});
  if(standard.protocol==="measured-outdoor-v1") options.push({mode:"indoor",id:"measured-indoor-v1",label:"Indoor time"});
  return options;
}

export function blankRow(exercise: Exercise): SetRow {
  return { id: crypto.randomUUID(), exercise:exercise.name, kind:exercise.kind, type:"work", done:false,
    reps: exercise.kind==="strength" ? exercise.reps : 0, load:exercise.load??0,
    distance:exercise.distance??0, seconds:exercise.seconds??0, rest:exercise.rest,targetEffort:exercise.effort,
    targetReps:exercise.kind==="strength"&&exercise.repsMax!==undefined&&exercise.repsMax>=exercise.reps?[exercise.reps,exercise.repsMax]:undefined,
    instructions:exercise.instructions };
}
export function prepare(rows: Exercise[], mode: Draft["units"]): Draft {
  return { units:mode, rows:rows.flatMap((row) => Array.from({length:row.sets},()=>blankRow(row))).slice(0,maxWorkoutSets),
    restEnd:null,pausedAt:null,pausedMs:0,note:"" };
}

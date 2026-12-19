import { z } from "zod";
import { blankRow,completedSetError,exerciseUnits,maxWorkoutSets,slug,standards,type Draft,type Exercise,type SetRow } from "./training";

export const workoutTextLimit=2000;
export type TextMode="plan"|"log";
export type TextResult={exercises:Exercise[];issues:string[];unapplied:string[]};
type Movement={name:string;kind:Exercise["kind"]};
export const textCatalog:Movement[]=[
  ...Object.values(standards).filter(item=>item.type==="load"||item.type==="reps").map(item=>({name:item.name,kind:"strength" as const})),
  ...["Run",...Object.values(standards).filter(item=>item.type==="time").map(item=>item.name)].map(name=>({name,kind:"cardio" as const}))
];
const aliases:Record<string,string>={bench:"Bench press",squat:"Back squat",ohp:"Strict overhead press","overhead-press":"Strict overhead press","pull-ups":"Strict pull-ups","push-ups":"Consecutive push-ups",running:"Run"};
export function movementKey(name:string){
  const key=name.normalize("NFKC").toLowerCase().replace(/×/g,"x").replace(/[^\p{L}\p{N}]+/gu,"-").replace(/^-|-$/g,"");
  return Object.hasOwn(aliases,key)?slug(aliases[key]):key;
}
export const extractedText=z.strictObject({
  entries:z.array(z.strictObject({
    source:z.string(),name:z.string(),kind:z.enum(["strength","cardio"]),sets:z.number().nullable(),
    reps:z.array(z.number()),load:z.number().nullable(),loadUnit:z.enum(["kg","lb"]).nullable(),
    distance:z.number().nullable(),distanceUnit:z.enum(["km","mi","m"]).nullable(),
    seconds:z.number().nullable(),rest:z.number().nullable(),pace:z.string().nullable()
  })),
  issues:z.array(z.string())
});
export type ExtractedText=z.infer<typeof extractedText>;
export const normalizeWorkoutQuote=(quote:string)=>quote.trim().replace(/\s+/g," ");
export function mapWorkoutText(data:ExtractedText,mode:TextMode,units:Draft["units"],prescribed:Movement[]=[],text?:string):TextResult{
  const issues=data.issues.map(source=>({source,message:"Could not read"}));
  const exercises:{entry:Exercise;item:ExtractedText["entries"][number]}[]=[];
  for(const item of data.entries.slice(0,160)){
    let name=item.name.trim();
    const key=movementKey(name);
    const match=key&&[...prescribed,...textCatalog].find(movement=>movement.kind===item.kind&&movementKey(movement.name)===key);
    if(match)name=match.name;
    const count=item.sets??(mode==="log"&&item.reps.length>1?item.reps.length:1);
    const badCount=!Number.isInteger(count)||count<1||count>20;
    const strength=item.kind==="strength",reps=item.reps;
    if(!name||name.length>100||badCount||
      (strength&&(!reps.length||reps.some(n=>!Number.isInteger(n)||n<1||n>200)||
        (mode==="plan"?reps.length!==1:((reps.length>1&&reps.length!==count)||item.load===null))))||
      (!strength&&(item.distance===null&&item.seconds===null||mode==="log"&&(!item.distance||!item.seconds)))){
      issues.push({source:item.source,message:"Check the missing or ambiguous details"});continue;
    }
    const load=item.load===null?undefined:exerciseUnits({name,kind:item.kind,sets:1,reps:1,rest:0,load:item.load},
      item.loadUnit===null?units:item.loadUnit==="kg"?"metric":"imperial",units).load;
    const distance=item.distance===null?undefined:exerciseUnits({name,kind:item.kind,sets:1,reps:1,rest:0,
      distance:item.distanceUnit==="m"?item.distance/1000:item.distance},
      item.distanceUnit===null?units:item.distanceUnit==="mi"?"imperial":"metric",units).distance;
    const base={name,kind:item.kind,sets:count,reps:strength?reps[0]:1,load,distance,seconds:item.seconds??undefined,
      pace:item.pace??undefined,rest:item.rest??120};
    if((load!==undefined&&(load<0||load>2000))||(distance!==undefined&&(distance<0||distance>1000))||
      (base.seconds!==undefined&&(base.seconds<0||base.seconds>86400))||!Number.isInteger(base.rest)||base.rest<0||base.rest>3600||
      (base.pace?.length??0)>32){
      issues.push({source:item.source,message:"Values outside the supported range"});continue;
    }
    const entries=mode==="log"&&reps.length>1?reps.map(reps=>({...base,reps,sets:1})):[base];
    exercises.push(...entries.map(entry=>({entry,item})));
  }
  const cap=mode==="plan"?24:maxWorkoutSets;
  let remaining=maxWorkoutSets;
  const preview:Exercise[]=[];
  for(const {entry} of exercises.slice(0,cap)){
    if(!remaining)break;
    const sets=Math.min(entry.sets,remaining);
    preview.push(sets===entry.sets?entry:{...entry,sets});
    remaining-=sets;
  }
  const limited=data.entries.length>160||preview.length<exercises.length||
    (preview.length>0&&preview.at(-1)!.sets!==exercises[preview.length-1].entry.sets);
  const visibleIssues=issues.slice(0,limited?29:30).map(({source,message})=>source.trim()?`${message}: ${source.slice(0,160)}`:message);
  if(limited)visibleIssues.push("Some exercises or sets exceeded the workout limit and were not included.");
  const omitted=exercises.filter(({item},i)=>i>=preview.length&&item!==exercises[i-1]?.item);
  const rejected=[...issues.map(({source})=>source),...omitted.map(({item})=>item.source)];
  const notes=text===undefined?undefined:normalizeWorkoutQuote(text);
  const unapplied=rejected.filter(source=>{
    const quote=normalizeWorkoutQuote(source);
    return quote&&(notes===undefined||notes.includes(quote));
  });
  return {exercises:preview,issues:visibleIssues,unapplied};
}

export function applyTextResults(rows:SetRow[],entries:Exercise[],from:Draft["units"],to:Draft["units"]){
  const next=[...rows];
  const matched=new Set<number>();
  for(const item of entries){
    const entry=exerciseUnits(item,from,to);
    const key=movementKey(entry.name);
    for(let i=0;i<entry.sets;i++){
      const index=key?rows.findIndex((row,j)=>!row.done&&!matched.has(j)&&row.kind===entry.kind&&movementKey(row.exercise)===key):-1;
      const values=entry.kind==="strength"?{load:entry.load??null,reps:entry.reps}:{distance:entry.distance??null,seconds:entry.seconds??null};
      const row={...(index===-1?blankRow(entry):rows[index]),...values,done:true};
      if(completedSetError(row)||(row.load??0)>2000||(row.distance??0)>1000)throw new Error(`Check the converted values for ${entry.name} in this workout's units.`);
      if(index===-1)next.push(row);
      else{matched.add(index);next[index]=row;}
    }
  }
  if(next.length>maxWorkoutSets)throw new Error(`This would exceed ${maxWorkoutSets} sets. Convert fewer results at a time.`);
  return next;
}

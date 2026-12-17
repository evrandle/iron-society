import { competitionRanks, fromGrams, goalProgress } from "./domain";
import { standards, type Metric } from "./training";

export const COMPETITION_VERSION="iron-competition-1";
export const anchors=[
  {label:"Upper strength",metric:"bench-press",zero:45,hundred:315,unit:"lb"},
  {label:"Lower strength",metric:"back-squat",zero:65,hundred:405,unit:"lb"},
  {label:"Endurance",metric:"5k",zero:2400,hundred:1080,unit:"s"},
  {label:"Speed",metric:"400m",zero:120,hundred:55,unit:"s"},
  {label:"Muscular endurance",metric:"strict-pull-up",zero:0,hundred:25,unit:"reps"},
  {label:"Explosiveness",metric:"broad-jump",zero:100,hundred:280,unit:"cm"},
  {label:"Mobility",metric:"sit-and-reach",zero:-20,hundred:25,unit:"cm"},
] as const;
export type Anchor={metric:Metric;protocol:string;zero:number;hundred:number};
export const defaultAnchors:Anchor[]=anchors.map(({metric,zero,hundred})=>({metric,zero,hundred,protocol:standards[metric].protocol}));
export type Result={id:string;metric:Metric;protocol:string;value:number;at:string;visibility:string};
export const clamp=(n:number)=>Math.min(100,Math.max(0,n));
export const attribute=(result:number,zero:number,hundred:number)=>clamp(100*(result-zero)/(hundred-zero));
export const improvement=(baseline:number,current:number,direction:number)=>baseline===0?null:100*direction*(current-baseline)/Math.abs(baseline);
export const displayResult=(metric:Metric,n:number)=>standards[metric].type==="load"?fromGrams(n,"imperial"):n;
export const best=(rows:Result[],metric:Metric,protocol:string,direction:number=standards[metric].direction)=>
  rows.filter(r=>r.metric===metric&&r.protocol===protocol).reduce<Result|null>((top,r)=>!top||direction*r.value>direction*top.value?r:top,null);
export function adherence(rows:{id:string;completed:boolean;exempt:boolean;due:string}[],through:string){
  const eligible=new Map(rows.filter(row=>row.due<=through&&!row.exempt).map(row=>[row.id,row]));
  const completed=[...eligible.values()].filter(row=>row.completed).length;
  return {completed,eligible:eligible.size,percent:eligible.size?100*completed/eligible.size:null};
}
export const weights={improvement:35,adherence:25,goals:20,absolute:10,challenges:10} as const;
export type Scores=Record<keyof typeof weights,number|null>;
export function seasonScore(scores:Scores,final=false){
  let total=0,weight=0;
  for(const key of Object.keys(weights) as (keyof Scores)[]){
    if(scores[key]===null&&!final)continue;
    total+=clamp(scores[key]??0)*weights[key];weight+=weights[key];
  }
  return {score:weight?total/weight:null,provisional:!final&&weight<100};
}
export const mean=(values:number[])=>values.length?values.reduce((a,b)=>a+b,0)/values.length:null;
export const goalScore=(baseline:number,current:number|null,target:number)=>(goalProgress(baseline,current,target)??0)*100;
export function playerCard(rows:Result[],rules:Anchor[]=defaultAnchors){
  const attributes=anchors.map(({label,metric,unit})=>{
    const rule=rules.find(rule=>rule.metric===metric)??defaultAnchors.find(rule=>rule.metric===metric)!;
    const result=best(rows,metric,rule.protocol,Math.sign(rule.hundred-rule.zero));
    const value=result?displayResult(metric,result.value):null;
    return {label,metric,unit,value,score:value===null?null:attribute(value,rule.zero,rule.hundred),rule};
  });
  const available=attributes.flatMap(a=>a.score===null?[]:[a.score]);
  const average=mean(available);
  const ovr=average===null?null:Math.round(average);
  const complete=available.length===anchors.length;
  const lead=attributes.reduce((top,a)=>(a.score??-1)>(top.score??-1)?a:top,attributes[0]);
  const archetype=!available.length?null:complete&&available.every(n=>n>=75)?"Decathlete":
    attributes.slice(0,3).every(a=>(a.score??-1)>=70)?"Hybrid":lead===attributes[0]||lead===attributes[1]?"Powerhouse":lead===attributes[2]?"Engine":"Specialist";
  const gain=ovr===null||ovr===100?Infinity:(ovr+.5-average!)*available.length;
  const next=attributes.flatMap(a=>a.value!==null&&a.score!==null&&a.score+gain<=100?[{label:a.label,unit:a.unit,target:a.rule.zero+(a.rule.hundred-a.rule.zero)*(a.score+gain)/100}]:[]);
  return {attributes,ovr,complete,coverage:available.length,archetype,next};
}
export function ranked<T>(rows:T[],score:(row:T)=>number|null){
  const eligible=rows.filter(row=>score(row)!==null).sort((a,b)=>score(b)!-score(a)!);
  const ranks=competitionRanks(eligible.map(row=>score(row)!));
  return [...eligible.map((row,i)=>({...row,rank:ranks[i]})),...rows.filter(row=>score(row)===null).map(row=>({...row,rank:null}))];
}

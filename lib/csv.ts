import { z } from "zod";
import { date, setRow, units, type Draft } from "./training";

export const csvTemplate="date,title,exercise,kind,units,load,reps,distance,seconds,type\n2025-01-02,Upper body,Bench press,strength,lb,135,5,,,warmup\n2025-01-02,Upper body,Bench press,strength,lb,185,5,,,work\n2025-01-03,Easy run,Run,cardio,mi,,,3,1800,work\n";
const fields=["date","title","exercise","kind","units","load","reps","distance","seconds","type"] as const;
export const importFields=fields;
const mappingShape=Object.fromEntries(fields.map(field=>[field,z.number().int().min(0).max(100).nullable()])) as Record<(typeof fields)[number],z.ZodNullable<z.ZodNumber>>;
export const csvInput=z.object({csv:z.string().max(200000),mapping:z.object({...mappingShape,started_at:z.number().int().min(0).max(100).nullable().optional()})});
export type CsvInput=z.infer<typeof csvInput>;
export type CsvPreview={title:string;date:string;units:Draft["units"];sets:number;duplicate:boolean};
export type CsvResult={workouts:CsvPreview[];errors:{line:number;error:string}[];imported?:number};

export function parseCSV(source:string){
  let field="",row:string[]=[],quoted=false,endQuote=false;
  const rows:string[][]=[];
  const raw=source.replace(/^\uFEFF/,"").replaceAll("\r\n","\n");
  for(let i=0;i<raw.length;i++){
    const char=raw[i];
    if(quoted) {
      if(char==='"'){
        if(raw[i+1]==='"'){field+='"';i++;}else{quoted=false;endQuote=true;}
      }else field+=char;
    }else if(char===","||char==="\n"){
      row.push(field);field="";endQuote=false;
      if(char==="\n"){rows.push(row);row=[];}
    }else if(char==='"'&&!field&&!endQuote)quoted=true;
    else if(!endQuote)field+=char;
    else if(char.trim())throw new Error("Unexpected character after a quoted field.");
  }
  if(quoted)throw new Error("A quoted CSV field is not closed.");
  if(row.length||field||endQuote)rows.push([...row,field]);
  return rows;
}
export function autoMapping(headers:string[]):CsvInput["mapping"] {
  return Object.fromEntries([...fields,"started_at"].map(field=>[field,headers.findIndex(header=>header.trim().toLowerCase()===field)]).map(([key,index])=>[key,index===-1?null:index])) as CsvInput["mapping"];
}
export function parseWorkouts(input:CsvInput,today:string){
  const [header,...rows]=parseCSV(input.csv);
  if(!header||!rows.length)throw new Error("The CSV has no workout rows.");
  if(rows.length>1200||header.length>101)throw new Error("The CSV must contain at most 1,200 rows and 101 columns.");
  const workouts=new Map<string,{title:string;date:string;startedAt?:string;draft:Draft}>();
  const errors:CsvResult["errors"]=[];
  const invalid=new Set<string>();
  rows.forEach((cells,i)=>{
    if(!cells.some(cell=>cell.trim()))return;
    const value=(key:typeof fields[number])=>input.mapping[key]===null?"":cells[input.mapping[key]!] ?.trim()??"";
    const day=value("date"),title=value("title"),rawUnit=value("units").toLowerCase(),kind=value("kind").toLowerCase();
    const mode=units.safeParse(({lb:"imperial",mi:"imperial",kg:"metric",km:"metric"} as Record<string,string>)[rawUnit]??rawUnit);
    const started=input.mapping.started_at==null?"":cells[input.mapping.started_at]?.trim()??"";
    const parsed=started?z.iso.datetime({offset:true}).safeParse(started):null;
    const stamp=parsed?.success?new Date(parsed.data).toISOString():started;
    const key=JSON.stringify([day,title,mode.success?mode.data:rawUnit,stamp]);
    try {
      if(!date.safeParse(day).success||day>today)throw new Error("Use a past or current date as YYYY-MM-DD.");
      if(parsed&&!parsed.success)throw new Error("Start time must be an ISO timestamp with a timezone.");
      if(!title||title.length>100)throw new Error("Enter a workout title of at most 100 characters.");
      if(!mode.success||(kind==="cardio"&&["lb","kg"].includes(rawUnit))||(kind==="strength"&&["mi","km"].includes(rawUnit)))throw new Error("Use lb/kg for strength or mi/km for cardio.");
      if(kind==="strength"&&(!value("load")||Number(value("reps"))<=0))throw new Error("Strength rows need a load and positive successful reps.");
      if(kind==="cardio"&&(!value("seconds")||Number(value("seconds"))<=0))throw new Error("Cardio rows need a positive duration in seconds.");
      const row=setRow.parse({id:crypto.randomUUID(),exercise:value("exercise"),kind,type:value("type")||"work",
        done:true,reps:Number(value("reps")),load:Number(value("load")),distance:Number(value("distance")),seconds:Number(value("seconds")),rest:0});
      const workout=workouts.get(key)??{title,date:day,...(stamp?{startedAt:stamp}:{}),draft:{units:mode.data,rows:[],note:"",restEnd:null,pausedAt:null,pausedMs:0}};
      if(workout.draft.rows.length>=160)throw new Error("Maximum 160 sets or segments per workout.");
      workout.draft.rows.push(row);workouts.set(key,workout);
    } catch(error) {
      invalid.add(key);
      errors.push({line:i+2,error:error instanceof z.ZodError?error.issues.map(issue=>issue.path.join(".")+": "+issue.message).join("; "):(error as Error).message});
    }
  });
  return {workouts:[...workouts.entries()].filter(([key])=>!invalid.has(key)).map(([,workout])=>workout),errors};
}

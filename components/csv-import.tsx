"use client";
import { useState } from "react";
import { autoMapping,csvTemplate,importFields,parseCSV,type CsvInput,type CsvResult } from "@/lib/csv";
import type { Action } from "@/lib/view";
import { Form } from "./common";

export default function CsvImport({action,onImported}:{action:Action;onImported:()=>void}){
  const [input,setInput]=useState<CsvInput|null>(null),[headers,setHeaders]=useState<string[]>([]);
  const [result,setResult]=useState<CsvResult|null>(null),[error,setError]=useState("");
  async function preview(data:CsvInput){setResult(await action<CsvResult>("csv-preview",data));}
  return <details className="card card-pad"><summary>Import historical workouts from CSV</summary>
    <p className="meta">Rows sharing a date, start time, title and unit system become one private workout. For cross-source duplicate review, include an optional started_at column with an ISO timestamp and time zone.</p>
    <a className="button" download="iron-society-training.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(csvTemplate)}`}>Download CSV template</a>
    <label className="notes">Workout CSV<input type="file" accept=".csv,text/csv" onChange={async e=>{
      const file=e.target.files?.[0];setError("");setResult(null);setInput(null);if(!file)return;
      try {
        if(file.size>200000)throw new Error("Select a CSV smaller than 200 KB.");
        const csv=await file.text(),[header]=parseCSV(csv);
        if(!header)throw new Error("The CSV is empty.");
        setHeaders(header);setInput({csv,mapping:autoMapping(header)});
      } catch(err){setError((err as Error).message);}
    }}/></label>
    {input&&<Form label="Preview import" submit={()=>preview(input)}><fieldset><legend>Column mapping</legend><div className="form-grid">
      {[...importFields,"started_at" as const].map(field=><label key={field}>{field}<select value={input.mapping[field]??""} onChange={e=>{setResult(null);setInput({...input,mapping:{...input.mapping,[field]:e.target.value===""?null:Number(e.target.value)}});}}><option value="">Not mapped</option>{headers.map((header,i)=><option key={i} value={i}>{header||`Column ${i+1}`}</option>)}</select></label>)}
    </div></fieldset></Form>}
    {result&&<><h3>Import preview</h3><ul>{result.workouts.map((workout,i)=><li key={i}>{workout.date} · {workout.title} · {workout.sets} sets / segments{workout.duplicate?" · duplicate":""}</li>)}
      {result.errors.map(err=><li key={err.line}>Row {err.line}: {err.error}</li>)}</ul>{result.imported!==undefined?<p role="status">Imported {result.imported} private workouts.</p>:
      input&&result.workouts.some(row=>!row.duplicate)&&<Form label="Import valid workouts" submit={async()=>{const result=await action<CsvResult>("csv-import",input);setResult(result);if(result.imported)onImported();}}/>}</>}
    {error&&<p className="error" role="alert">{error}</p>}
  </details>;
}

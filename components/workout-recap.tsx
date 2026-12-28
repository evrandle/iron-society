"use client";
import { useEffect,useRef,useState } from "react";
import { api } from "@/lib/client";
import type { CompletedExercise,RecapView,WorkoutRecap } from "@/lib/view";

export function RecapText({recap}:{recap:WorkoutRecap}){
  return <div className="recap-copy"><p>{recap.analysis}</p>{recap.quips.map((quip,index)=><p key={index}><em>{quip}</em></p>)}</div>;
}

export function ExerciseLedger({exercises}:{exercises:CompletedExercise[]}){
  if(!exercises.length)return null;
  return <ul className="recap-exercises" aria-label="Completed exercises">
    {exercises.map(({name,details},index)=><li key={index}><strong>{name}</strong><span>{details.join(", ")}</span></li>)}
  </ul>;
}

function download(file:File){
  const url=URL.createObjectURL(file),link=document.createElement("a");
  link.href=url;
  link.download=file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export function ShareWorkout({club,id}:{club:string;id:string}){
  const [file,setFile]=useState<File|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const shareButton=useRef<HTMLButtonElement>(null),sendButton=useRef<HTMLButtonElement>(null);
  const prepared=useRef(false);
  useEffect(()=>{
    if(file){prepared.current=true;sendButton.current?.focus();}
    else if(prepared.current){prepared.current=false;shareButton.current?.focus();}
  },[file]);
  async function prepare(){
    setBusy(true);setError("");
    try{
      const response=await fetch(`/api/workout-recap-card?${new URLSearchParams({club,id})}`,{cache:"no-store"});
      if(!response.ok||!response.headers.get("content-type")?.startsWith("image/png"))throw new Error();
      const card=new File([await response.blob()],"iron-society-workout.png",{type:"image/png"});
      if(typeof navigator.share==="function"&&navigator.canShare?.({files:[card]}))setFile(card);
      else download(card);
    }catch{setError("Couldn't prepare the share card. Please try again.");}
    finally{setBusy(false);}
  }
  async function send(card:File){
    try{await navigator.share({files:[card]});setFile(null);}
    catch(e){if(!(e instanceof DOMException&&e.name==="AbortError")){download(card);setFile(null);}}
  }
  return <div className="recap-share">
    {file?<div className="actions">
      <button type="button" className="button" ref={sendButton} onClick={()=>void send(file)}>Send image</button>
      <button type="button" className="button" onClick={()=>{download(file);setFile(null);}}>Download PNG</button>
      <button type="button" className="text-button" onClick={()=>setFile(null)}>Cancel</button>
    </div>:<button type="button" className="button" ref={shareButton} onClick={()=>void prepare()} disabled={busy}>{busy?"Preparing card…":"Share workout"}</button>}
    {file&&<p className="meta" role="status">Image ready. Send a copy or download it.</p>}
    {error&&<p className="error" role="alert">{error}</p>}
  </div>;
}

export function WorkoutRecapSection({club,id}:{club:string;id:string}){
  const [data,setData]=useState<RecapView>(),[submitting,setSubmitting]=useState(false),[revision,setRevision]=useState(0),[error,setError]=useState("");
  const pending=submitting||data?.pending;
  useEffect(()=>{
    let active=true,timer:ReturnType<typeof setTimeout>;
    const load=async()=>{
      try{
        const result=await api<RecapView>("workout-recap",club,undefined,{id});
        if(!active)return;
        setData(result);
        if(result.pending)timer=setTimeout(load,1400);
      }catch{if(active)setData(undefined);}
    };
    void load();
    return ()=>{active=false;clearTimeout(timer);};
  },[club,id,revision]);
  async function regenerate(){
    setError("");setSubmitting(true);
    try{
      await api("workout-recap",club,{id});
      setData(current=>current&&{...current,pending:true});
      setRevision(current=>current+1);
    }catch(e){setError((e as Error).message);}
    finally{setSubmitting(false);}
  }
  return <div className="workout-recap">
    <h3>Workout recap</h3>
    {data?.recap?<RecapText recap={data.recap}/>:!pending&&<p className="meta">No written recap available. The card still includes the workout stats and completed exercises.</p>}
    {data&&<ExerciseLedger exercises={data.exercises}/>}
    {pending&&<p role="status" className="meta">Writing recap…</p>}
    <div className="actions">
      {data?.canRegenerate&&<button type="button" className="button" disabled={pending} onClick={()=>void regenerate()}>{data.recap?"Regenerate recap":"Generate recap"}</button>}
      <ShareWorkout club={club} id={id}/>
    </div>
    {error&&<p className="error" role="alert">{error}</p>}
  </div>;
}

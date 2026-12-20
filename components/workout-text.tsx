"use client";
import { useState } from "react";
import { api } from "@/lib/client";
import { workoutTextLimit,type TextMode,type TextResult } from "@/lib/workout-text";
import type { Draft,Exercise } from "@/lib/training";

export function WorkoutText({club,mode,workout,units,apply}:{club:string;mode:TextMode;workout?:string;units:Draft["units"];apply:(entries:Exercise[])=>void}){
  const [text,setText]=useState(""),[review,setReview]=useState<TextResult|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[message,setMessage]=useState("");
  const planning=mode==="plan",weight=units==="metric"?"kg":"lb",distance=units==="metric"?"km":"mi";
  async function convert(){
    setReview(null);setError("");setMessage("");setBusy(true);
    try{setReview(await api<TextResult>("workout-text",club,{mode,text,workout}));}
    catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }
  function confirm(){
    if(!review?.exercises.length)return;
    try{
      apply(review.exercises);setReview(null);setText(review.unapplied.join("\n").slice(0,workoutTextLimit));setError("");
      const applied=planning?"Exercises applied to this design. Review before saving.":"Results applied to this workout. Review before finishing.";
      setMessage(review.unapplied.length?applied+" Only notes that weren’t applied are still in the box.":applied);
    }catch(e){setError((e as Error).message);}
  }
  return <fieldset className="form workout-text">
    <legend>{planning?"Plan in plain text":"Log in plain text"}</legend>
    <label>{planning?"Workout plan notes":"Workout result notes"}
      <textarea rows={3} maxLength={workoutTextLimit} value={text} disabled={busy}
        placeholder={planning?"bench 5x5 @185, rows 3x10, 2 mi easy run":"bench 185x5,5,5,4; rows 135x10x3"}
        onChange={e=>{setText(e.target.value);setReview(null);setMessage("");setError("");}}/>
    </label>
    <p className="meta">Conversion requires a connection and may send these notes to OpenAI. Check the results before applying.</p>
    <div className="actions"><button className="button" type="button" disabled={busy||!text.trim()} onClick={()=>void convert()}>{busy?"Converting…":"Convert notes"}</button></div>
    {error&&<p className="error" role="alert">{error}</p>}
    {message&&<p role="status">{message}</p>}
    {review&&<div aria-label="Conversion preview" role="region">
      <h3>Review conversion</h3>
      {!!review.issues.length&&<><p>Needs clarification (not applied):</p><ul>{review.issues.map((issue,i)=><li key={i}>{issue}</li>)}</ul></>}
      {review.exercises.length?<><ul>{review.exercises.map((entry,i)=><li key={i}>
        <strong>{entry.name}</strong>{" · "}{entry.kind==="strength"
          ?`${entry.sets} × ${entry.reps}${entry.load===undefined?"":` at ${entry.load} ${weight}`}`
          :[`${entry.sets} ×`,entry.distance===undefined?null:`${entry.distance} ${distance}`,entry.seconds===undefined?null:`${entry.seconds}s`,entry.pace].filter(Boolean).join(" ")}
        {planning&&` · ${entry.rest}s rest`}
      </li>)}</ul>
      <p>{planning?"Applying replaces the current exercise list, but does not save the workout.":"Applying marks these sets complete in this workout. New exercises or sets are added without changing completed sets."}</p>
      <div className="actions"><button className="button button-primary" type="button" onClick={confirm}>{planning?"Replace exercises with preview":"Apply results to workout"}</button></div>
      </>:<p>No clear entries to apply. Edit the notes and try again.</p>}
    </div>}
  </fieldset>;
}

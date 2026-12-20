"use client";
import { useRef,useState } from "react";
import { api } from "@/lib/client";
import { clarificationReplyLimit,workoutTextLimit,type TextMode,type TextResult } from "@/lib/workout-text";
import type { Draft,Exercise } from "@/lib/training";

export function WorkoutText({club,mode,workout,units,apply}:{club:string;mode:TextMode;workout?:string;units:Draft["units"];apply:(entries:Exercise[])=>void}){
  const [text,setText]=useState(""),[review,setReview]=useState<TextResult|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[message,setMessage]=useState("");
  const [reply,setReply]=useState(""),[replies,setReplies]=useState<string[]>([]);
  const reviewHeading=useRef<HTMLHeadingElement>(null);
  const planning=mode==="plan",weight=units==="metric"?"kg":"lb",distance=units==="metric"?"km":"mi";
  async function convert(){
    setReview(null);setReply("");setReplies([]);setError("");setMessage("");setBusy(true);
    try{setReview(await api<TextResult>("workout-text",club,{mode,text,workout}));}
    catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }
  async function clarify(){
    if(busy||!review||!reply.trim())return;
    const next=[...replies,reply.trim()];
    setError("");setBusy(true);
    try{
      const updated=await api<TextResult>("workout-text",club,{mode,text,workout,clarification:{previous:review,replies:next}});
      setReview(updated);setReplies(next);setReply("");
      if(!updated.issues.length)reviewHeading.current?.focus();
    }catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }
  function confirm(){
    if(!review?.exercises.length)return;
    try{
      apply(review.exercises);
      const remaining=review.unapplied.join("\n").slice(0,workoutTextLimit);
      const continuing=!!remaining&&(!!reply.trim()||replies.length>0);
      if(!continuing){
        setReview(null);setReply("");setReplies([]);setText(remaining);
      }else if(!planning){
        setReview({...review,exercises:[]});setText(remaining);
      }
      setError("");
      const applied=planning?"Exercises applied to this design. Review before saving.":"Results applied to this workout. Review before finishing.";
      setMessage(remaining&&(!continuing||!planning)?applied+" Only notes that weren’t applied are still in the box.":applied);
    }catch(e){setError((e as Error).message);}
  }
  return <fieldset className="form workout-text">
    <legend>{planning?"Plan in plain text":"Log in plain text"}</legend>
    <label>{planning?"Workout plan notes":"Workout result notes"}
      <textarea rows={3} maxLength={workoutTextLimit} value={text} disabled={busy}
        placeholder={planning?"bench 5x5 @185, rows 3x10, 2 mi easy run":"bench 185x5,5,5,4; rows 135x10x3"}
        onChange={e=>{setText(e.target.value);setReview(null);setReply("");setReplies([]);setMessage("");setError("");}}/>
    </label>
    <p className="meta">Conversion requires a connection and may send these notes to OpenAI. Check the results before applying.</p>
    <div className="actions"><button className="button" type="button" disabled={busy||!text.trim()} onClick={()=>void convert()}>{busy?"Converting…":"Convert notes"}</button></div>
    {error&&<p className="error" role="alert">{error}</p>}
    {message&&<p role="status">{message}</p>}
    {review&&<div aria-label="Conversion preview" role="region">
      <h3 ref={reviewHeading} tabIndex={-1}>Review conversion</h3>
      {!!replies.length&&<ol className="clarification-replies" aria-label="Clarification replies">
        {replies.map((turn,i)=><li key={i}><strong>You:</strong> {turn}</li>)}
      </ol>}
      <div aria-live="polite">
        {!!review.issues.length?<><p>Needs clarification (not applied):</p><ul>{review.issues.map((issue,i)=><li key={i}>{issue}</li>)}</ul></>:
          !!replies.length&&<p>Clarifications resolved. Review the updated preview before applying.</p>}
      </div>
      {!!review.issues.length&&<div className="form">
        <label>Clarification reply
          <textarea rows={2} maxLength={clarificationReplyLimit} value={reply} readOnly={busy}
            placeholder={planning?"e.g. By rows I meant three sets of ten at 95 lb.":"e.g. The run took 20 minutes."}
            onChange={event=>setReply(event.target.value)}/>
        </label>
        <div className="actions"><button className="button" type="button" disabled={busy||!reply.trim()} onClick={()=>void clarify()}>{busy?"Updating preview…":"Send clarification"}</button></div>
      </div>}
      {review.exercises.length?<><ul>{review.exercises.map((entry,i)=><li key={i}>
        <strong>{entry.name}</strong>{" · "}{entry.kind==="strength"
          ?`${entry.sets} × ${entry.reps}${entry.load===undefined?"":` at ${entry.load} ${weight}`}`
          :[`${entry.sets} ×`,entry.distance===undefined?null:`${entry.distance} ${distance}`,entry.seconds===undefined?null:`${entry.seconds}s`,entry.pace].filter(Boolean).join(" ")}
        {planning&&` · ${entry.rest}s rest`}
      </li>)}</ul>
      <p>{planning?"Applying replaces the current exercise list, but does not save the workout.":"Applying marks these sets complete in this workout. New exercises or sets are added without changing completed sets."}</p>
      <div className="actions"><button className="button button-primary" type="button" disabled={busy} onClick={confirm}>{planning?"Replace exercises with preview":"Apply results to workout"}</button></div>
      </>:<p>No clear entries to apply yet.</p>}
    </div>}
  </fieldset>;
}

"use client";
import { useCallback,useEffect,useEffectEvent,useRef,useState } from "react";
import { api,APIError,local,navigate,prepareOffline,wallClock } from "@/lib/client";
import { formatTime,fromGrams,fromMillimeters,toGrams } from "@/lib/domain";
import { blankRow,completedSetError,type Draft,type SetRow } from "@/lib/training";
import type { Club,Dashboard,FullWorkout,Profile } from "@/lib/view";
import { elapsedWorkoutSeconds,summarize } from "@/lib/workout-math";
import { platesFor } from "@/lib/plates";
import { applyTextResults } from "@/lib/workout-text";
import { WorkoutText } from "./workout-text";
import { WorkoutPhotos } from "./workout-photos";
import { WorkoutRecapSection } from "./workout-recap";
import { dayLabel,Empty,formatNumber,Header,Icon,Link,NumberField,State } from "./common";

export type LocalWorkout={club:Club;profile:Profile;workout:FullWorkout;draft:Draft;dirty:boolean;startRequestedAt?:string;pending?:{operation:string;visibility:Profile["sharing"];finishedAt?:string}};
type Props={id:string;club:Club;profile:Profile;latest:Dashboard["latest"];refresh:()=>Promise<void>;today:string;initial?:LocalWorkout;otherWorkout?:string;workoutText?:boolean};

export function WorkoutEditor({id,club,profile,latest,refresh,today,initial,otherWorkout,workoutText}:Props){
  const [model,setModel]=useState<LocalWorkout|null>(initial??null),[error,setError]=useState(""),[denied,setDenied]=useState(false);
  const [busy,setBusy]=useState(false),[editing,setEditing]=useState(false),[finishing,setFinishing]=useState(false),[conflict,setConflict]=useState<FullWorkout|null>(null);
  const [savingLocally,setSavingLocally]=useState(false);
  const [offline,setOffline]=useState(false),[offlineReady,setOfflineReady]=useState(false),[clock,setClock]=useState(0),[title,setTitle]=useState(initial?.workout.title??""),[date,setDate]=useState(initial?.workout.local_date??"");
  const [visibility,setVisibility]=useState<Profile["sharing"]>(initial?.pending?.visibility??profile.sharing),[expanded,setExpanded]=useState("");
  const current=useRef<LocalWorkout|null>(initial??null),saving=useRef(false),localWrite=useRef(0),loadRequest=useRef(0);
  const track=useCallback((next:LocalWorkout|null)=>{current.current=next;setModel(next);},[]);
  const [group,setGroup]=useState<FullWorkout["group"]>();
  const persist=useCallback(async(next:LocalWorkout)=>{
    const write=++localWrite.current;
    track(next);setSavingLocally(true);
    try{await local("put",id,{...next,workout:{...next.workout,group:undefined}});}catch{setError("Local draft storage is unavailable. Keep this tab open and reconnect before finishing.");}
    finally{if(write===localWrite.current)setSavingLocally(false);}
  },[id,track]);
  const load=useCallback(async()=>{
    const request=++loadRequest.current,previous=current.current;
    const superseded=()=>request!==loadRequest.current||current.current!==previous;
    setError("");setDenied(false);
    setGroup(undefined);
    const stored=await local<LocalWorkout>("get",id).catch(()=>undefined);
    try {
      const workout=await api<FullWorkout>("workout",club.id,undefined,{id});
      if(superseded())return;
      setGroup(workout.group);
      setTitle(workout.title);setDate(workout.local_date);setVisibility(workout.status==="active"?profile.sharing:workout.visibility);
      const ownStored=stored?.profile.id===profile.id&&stored.club.id===club.id?stored:null;
      if(ownStored?.dirty) {
        if(workout.status==="completed"&&ownStored.pending){
          try {
            await api("finish",club.id,{id,version:ownStored.workout.version,draft:ownStored.draft,startedAt:ownStored.startRequestedAt,...ownStored.pending});
            if(superseded())return;
            await local("delete",id).catch(()=>undefined);
            if(superseded())return;
            track({club,profile,workout,draft:workout.draft,dirty:false});
            return;
          } catch(e) {
            if(superseded())return;
            if(!(e instanceof APIError)||e.status!==409)throw e;
          }
        }
        track(ownStored);
        if(workout.status==="completed"||workout.version!==ownStored.workout.version) setConflict(workout);
      } else if(workout.status==="active") await persist({club,profile,workout,draft:workout.draft,dirty:false});
      else {
        await local("delete",id).catch(()=>undefined);
        if(superseded())return;
        track({club,profile,workout,draft:workout.draft,dirty:false});
      }
    } catch(e) {
      if(superseded())return;
      if(!navigator.onLine&&stored&&stored.profile.id===profile.id&&stored.club.id===club.id) {
        track(stored);setTitle(stored.workout.title);setDate(stored.workout.local_date);setVisibility(stored.pending?.visibility??profile.sharing);
      } else {
        if(e instanceof APIError && [401,403,404].includes(e.status)) {setDenied(true);track(null);await local("delete",id).catch(()=>undefined);}
        setError((e as Error).message);
      }
    }
  },[id,club,profile,track,persist]);
  const loadForSession=useEffectEvent(()=>{
    if(!initial){void load();return;}
    const request=++loadRequest.current,previous=current.current;
    void local<LocalWorkout>("get",id).then(stored=>{
      if(request!==loadRequest.current||current.current!==previous)return;
      if(stored&&stored.profile.id===profile.id&&stored.club.id===club.id){
        track(stored);setTitle(stored.workout.title);setDate(stored.workout.local_date);setVisibility(stored.pending?.visibility??profile.sharing);
      }
    }).catch(()=>undefined);
  });
  const invalidateLoad=useCallback(()=>{loadRequest.current++;},[]);
  useEffect(()=>{
    function network(){setOffline(!navigator.onLine);}
    let live=true;
    queueMicrotask(()=>{
      if(!live)return;
      network();setClock(Date.now());
      loadForSession();
    });
    window.addEventListener("online",network);window.addEventListener("offline",network);
    const interval=setInterval(()=>setClock(Date.now()),500);
    return()=>{live=false;invalidateLoad();window.removeEventListener("online",network);window.removeEventListener("offline",network);clearInterval(interval);};
  },[club.id,id,profile.id,invalidateLoad]);
  const active=model?.workout.status==="active";
  useEffect(()=>{if(active&&navigator.onLine) void prepareOffline().then(setOfflineReady);},[active]);

  const clearBlockedStart=useCallback(async(error:unknown,requested?:string)=>{
    const item=current.current;
    if(!requested||requested!==item?.startRequestedAt||!(error instanceof APIError)||error.status!==409||
      !(error.details as {activeWorkout?:string}|undefined)?.activeWorkout)return;
    await persist({...item,startRequestedAt:undefined,pending:undefined,
      draft:{...item.draft,restEnd:null,pausedAt:null,pausedMs:0},dirty:true});
    setFinishing(false);
  },[persist]);
  const complete=useCallback(async () => {
    const pending=current.current;
    if(!pending?.pending||saving.current||!navigator.onLine)return;
    setBusy(true);setError("");saving.current=true;
    try {
      const clean=sanitizeDraft(pending.draft);
      const result=await api<Pick<FullWorkout,"version"|"milestones"|"started_at"|"finished_at"|"local_date"|"occurrence">>("finish",club.id,{id,version:pending.workout.version,draft:clean,startedAt:pending.startRequestedAt,...pending.pending});
      const summary=summarize(clean), finished={...pending.workout,status:"completed" as const,version:result.version,
        visibility:pending.pending.visibility,volume_g:String(summary.volume),distance_mm:String(summary.distance),started_at:result.started_at,finished_at:result.finished_at,milestones:result.milestones,local_date:result.local_date,occurrence:result.occurrence};
      track({...pending,workout:finished,draft:clean,dirty:false,startRequestedAt:undefined,pending:undefined});setFinishing(false);
      await local("delete",id).catch(()=>undefined);void refresh().catch(()=>undefined);
    } catch(e) {
      await clearBlockedStart(e,pending.startRequestedAt);
      if(e instanceof APIError&&e.status===409) {
        setConflict((e.details as {workout?:FullWorkout}|undefined)?.workout??null);
      } else if(e instanceof APIError && e.status===400) await persist({...pending,pending:undefined});
      setError((e as Error).message);
    } finally {saving.current=false;setBusy(false);}
  },[club.id,id,persist,refresh,clearBlockedStart,track]);
  useEffect(()=>{
    if(offline||!model?.dirty||conflict||!active) return;
    if(model.pending) { queueMicrotask(()=>void complete());return; }
    const timer=setTimeout(async()=>{
      const snapshot=current.current;
      if(!snapshot?.dirty||snapshot.pending||saving.current||!navigator.onLine) return;
      if(snapshot.draft.rows.some(row=>!row.exercise.trim()||(row.done&&completedSetError(row)))) return;
      saving.current=true;
      try {
        const saved=await api<Pick<FullWorkout,"version"|"started_at"|"local_date"|"occurrence">>("draft",club.id,{id,version:snapshot.workout.version,draft:sanitizeDraft(snapshot.draft),startedAt:snapshot.startRequestedAt});
        if(snapshot.startRequestedAt)setError("");
        const next=current.current;
        if(next) await persist({...next,startRequestedAt:saved.started_at?undefined:next.startRequestedAt,
          dirty:next.draft!==snapshot.draft||(!saved.started_at&&!!next.startRequestedAt)||!!next.pending,workout:{...next.workout,...saved}});
        if(snapshot.startRequestedAt&&saved.started_at)void refresh().catch(()=>undefined);
      } catch(e) {
        await clearBlockedStart(e,snapshot.startRequestedAt);
        if(e instanceof APIError&&e.status===409) setConflict((e.details as {workout?:FullWorkout}|undefined)?.workout??null);
        if(navigator.onLine) setError((e as Error).message);
        return;
      } finally {saving.current=false;}
      void complete();
    },model.startRequestedAt?0:650);
    return()=>clearTimeout(timer);
  },[active,club.id,complete,conflict,id,model,offline,persist,refresh,clearBlockedStart]);
  if(!model) return <State title={denied?"Workout unavailable":error?"Could not load the workout":"Opening your workout…"}>{error&&<p>{error}</p>}{error&&<button className="button" onClick={()=>void load()}>Try again</button>}<Link href="/train" className="button">Back to Train</Link></State>;
  const {workout,draft:details,pending}=model;
  const startedAt=workout.started_at??model.startRequestedAt??null;
  const canEdit=(active||editing)&&!pending&&!conflict;
  const unit=details.units==="metric"?"kg":"lb", unitD=details.units==="metric"?"km":"mi";
  const summary=summarize(details);
  const finished=details.rows.filter(row=>row.done).length;
  const dateTime=clock||(startedAt?Date.parse(startedAt):0);
  const timerNow=details.pausedAt??dateTime;
  const remaining=details.restEnd?Math.max(0,Math.ceil((details.restEnd-timerNow)/1000)):0;
  const elapsed=elapsedWorkoutSeconds(startedAt,timerNow,details.pausedMs);
  const uniqueExercises=[...new Set(details.rows.map(row=>row.exercise.trim()).filter(Boolean))];
  const setsHeading=uniqueExercises.length===1?uniqueExercises[0]:"Exercises";
  function patch(update:Partial<Draft>){
    const item=current.current;
    if(!item)return;
    const next={...item,draft:{...item.draft,...update},dirty:true};
    if(active) void persist(next);else track(next);
  }
  function rowPatch(id:string,updated:Partial<SetRow>){patch({rows:current.current!.draft.rows.map(row=>row.id===id?{...row,...updated}:row)});}
  function check(row:SetRow,stamp:number){
    const state=current.current!.draft;
    patch({rows:state.rows.map(item=>item.id===row.id?{...item,done:!item.done}:item),restEnd:!row.done&&row.rest&&row.kind==="strength"?stamp+row.rest*1000:state.restEnd});
  }
  function add(kind:SetRow["kind"]){const row=blankRow({name:kind==="strength"?"Bench press":"Run",kind,sets:1,reps:5,rest:90});patch({rows:[...current.current!.draft.rows,row]});setExpanded(row.id);}
  function begin(){
    const snapshot=current.current;
    if(!snapshot||snapshot.startRequestedAt||snapshot.workout.started_at||otherWorkout)return;
    if(snapshot.draft.rows.some(row=>!row.exercise.trim())){setError("Enter an exercise name for every set.");return;}
    const stamp=wallClock();
    setClock(stamp);setError("");
    void persist({...snapshot,startRequestedAt:new Date(stamp).toISOString(),dirty:true});
  }
  async function finish(){
    const snapshot=current.current;
    if(!snapshot) return;
    if(details.rows.some(row=>!row.exercise.trim())){setError("Enter an exercise name for every set.");return;}
    const invalid=details.rows.filter(row=>row.done).map(completedSetError).find(Boolean);
    if(invalid){setError(invalid);return;}
    const clean=sanitizeDraft(details);
    const cleanSummary=summarize(clean);
    if(cleanSummary.observations.length===0&&!clean.rows.some(row=>row.done&&(row.kind==="cardio"?(row.seconds??0)>0:(row.reps??0)>0))){setError("Complete at least one set or cardio segment first.");return;}
    if(editing) {
      setBusy(true);setError("");
      try{await api("edit",club.id,{id,version:workout.version,draft:clean,operation:crypto.randomUUID(),visibility,date:date!==workout.local_date?date:undefined,title});await local("delete",id).catch(()=>undefined);await load();setEditing(false);void refresh().catch(()=>undefined);}catch(e){setError((e as Error).message);}finally{setBusy(false);}
    } else if(!snapshot.pending){
      await persist({...snapshot,draft:clean,dirty:true,pending:{operation:crypto.randomUUID(),visibility,finishedAt:new Date().toISOString()}});
      if(navigator.onLine) await complete();
    } else await complete();
  }
  function useServerVersion(){
    if(!conflict)return;
    const server={club,profile,workout:conflict,draft:conflict.draft,dirty:false};
    setConflict(null);setError("");setFinishing(false);
    if(conflict.status==="active")void persist(server);
    else{track(server);void local("delete",id);}
  }
  return <div className="workout">
    <Link href="/train" className="text-link back"><Icon name="left" size={16}/> Back to Train</Link>
    <Header kicker={active?startedAt?"WORKOUT IN PROGRESS":"WORKOUT DRAFT":editing?"CORRECT A RESULT":"WORKOUT COMPLETE"} title={workout.title} description={dayLabel(workout.local_date,"cccc, LLLL d")} action={<span className={offline?"tag demo":"tag"}><i/>{offline?"OFFLINE":pending?"FINISH QUEUED":busy?"SYNCING":model.dirty&&active?"SAVED LOCALLY":active?"DRAFT SYNCED":workout.visibility==="club"?"CLUB-VISIBLE":"PRIVATE"}</span>}/>
    {!offline&&group&&<section className="card card-pad"><h2>Lifting together</h2><p>{group.title}</p>
      {group.results.length>0?<ul>{group.results.map((result,i)=><li key={i}>{result.name} · {formatNumber(fromGrams(Number(result.volume),details.units),1)} {unit} work volume{Number(result.distance)>0&&` · ${formatNumber(fromMillimeters(Number(result.distance),details.units),2)} ${unitD}`}</li>)}</ul>:<p>No visible results yet.</p>}</section>}
    {error&&<p role="alert" className="error">{error}</p>}
    {conflict&&<section className="card card-pad"><h2>Draft conflict</h2><p>Another device saved version {conflict.version}. Your version is still stored on this device.{conflict.status==="completed"&&" The correction keeps the completed workout’s private note."}</p><div className="actions"><button className="button" onClick={useServerVersion}>Use server version</button><button className="button button-primary" onClick={()=>{setConflict(null);setError("");if(conflict.status==="active")void persist({...model,workout:conflict,dirty:true});else{track({...model,workout:conflict,draft:{...model.draft,note:conflict.draft.note},pending:undefined});setTitle(conflict.title);setDate(conflict.local_date);setVisibility(conflict.visibility);setEditing(true);}}}>{conflict.status==="active"?"Keep my draft":"Review local sets as a correction"}</button></div></section>}
    {pending&&!conflict&&<section className="card card-pad"><h2>Finish queued</h2><p>Your workout is saved on this device. Return online to finish automatically or retry manually.</p>{!offline&&<button className="button" onClick={()=>void complete()} disabled={busy}>Retry Finish</button>}</section>}
    {active&&!startedAt&&canEdit&&<section className="card card-pad workout-ready"><p>{otherWorkout?"Finish or resume your active workout first.":"Review or adjust your workout. The timer begins when you press Start."}</p><div className="actions"><button className="button button-primary" disabled={!!otherWorkout} onClick={begin}>Start</button>{otherWorkout&&<Link className="button" href={`/train/session/${otherWorkout}`}>Resume workout</Link>}</div></section>}
    {active&&elapsed!==null&&<div className="workout-strip"><div><Icon name="clock"/><span><small>ELAPSED TIME</small><strong>{formatTime(elapsed)}</strong></span></div><div><Icon name="check"/><span><small>SETS COMPLETE</small><strong>{finished} / {details.rows.length}</strong></span></div>
     <div><Icon name="clock"/><span><small>REST TIMER</small><strong>{formatTime(remaining)}</strong></span></div></div>}
    {active&&startedAt&&canEdit&&<div className="timer-actions"><button className="button" onClick={()=>{const stamp=wallClock();if(details.pausedAt){const delta=Math.max(0,stamp-details.pausedAt);patch({pausedAt:null,pausedMs:details.pausedMs+delta,restEnd:details.restEnd&&details.restEnd>details.pausedAt?details.restEnd+delta:details.restEnd});}else patch({pausedAt:stamp});}}>{details.pausedAt?"Resume":"Pause"}</button>
      <button className="button" onClick={()=>patch({restEnd:Math.max(details.restEnd??0,details.pausedAt??Date.now())+30000})}>+30s rest</button>{remaining>0&&<button className="button" onClick={()=>patch({restEnd:null})}>Skip rest</button>}</div>}
    {workoutText&&!offline&&canEdit&&(startedAt||editing)&&<WorkoutText key={profile.units} club={club.id} mode="log" workout={id} units={profile.units}
      apply={entries=>{const draft=current.current!.draft;patch({rows:applyTextResults(draft.rows,entries,profile.units,draft.units)});}}/>}
    {!active&&!editing&&<section className="card card-pad"><div className="section-line"><h2>Session summary</h2><Icon name="check"/></div>
      {!!workout.milestones?.length&&<p className="tag record"><Icon name="record" size={14}/> New personal record · {workout.milestones.join(", ").replaceAll("-"," ")}</p>}
      <div className="summary-grid"><div><b>{formatNumber(fromGrams(summary.volume,details.units),1)} {unit}</b><small>Work volume</small></div><div><b>{finished}</b><small>Completed sets / segments</small></div>{summary.moving>0&&<div><b>{formatTime(summary.moving)}</b><small>Moving time · {formatNumber(fromMillimeters(summary.distance,details.units),2)} {unitD}</small></div>}</div>
      {summary.observations.map(item=><p key={`${item.metric}:${item.protocol}`}>{item.metric.replaceAll("-"," ")} · {item.protocol==="strict-v1"?item.value:`${formatNumber(fromGrams(item.value,details.units),1)} ${unit}`} {item.protocol==="estimated-v1"?"estimated max":item.protocol==="tested-v1"?"tested single":"strict reps"}</p>)}
      {!offline&&!workout.private_provider&&<WorkoutRecapSection key={workout.version} club={club.id} id={id}/>}
      <div className="actions"><button className="button" onClick={()=>{setDate(workout.local_date);setEditing(true);}}>Edit workout</button><Link href="/calendar" className="button">Next scheduled session</Link></div></section>}
    {editing&&<section className="card card-pad form-grid"><label>Workout title<input value={title} onChange={e=>setTitle(e.target.value)}/></label><label>Workout date<input type="date" value={date} max={today} onChange={e=>setDate(e.target.value)}/></label></section>}
    <section className="card card-pad sets"><div className="section-line"><div><span className="eyebrow">{active?"THE WORKING SETS":"SESSION LOG"}</span><h2>{setsHeading}</h2></div><span className="tag">{unit.toUpperCase()} / {unitD.toUpperCase()}</span></div>
      {details.rows.length===0&&<Empty>Add a lift or cardio segment to start logging.</Empty>}
      {details.rows.map((row,index)=>{const previous=latest[row.exercise], previousRow=details.rows[index-1];
        const newExercise=row.exercise!==previousRow?.exercise;
        const showPrescription=active&&(newExercise||row.targetReps?.join()!==previousRow?.targetReps?.join()||row.instructions!==previousRow?.instructions);
        return <div key={row.id} className={`set-row ${row.done?"set-done":""}`}>
          {newExercise&&<p className="set-exercise"><b>{row.exercise}</b> {previous&&<span>Last: {formatNumber(fromGrams(toGrams(previous.load,previous.units),details.units),1)} {unit} × {previous.reps}</span>}</p>}
          {showPrescription&&row.targetReps&&<p className="meta">Target: {row.targetReps.join("–")} reps</p>}
          {showPrescription&&row.instructions&&<p className="meta">{row.instructions}</p>}
          <div className="set-line">
            <button className="icon-button set-details" aria-label={`Details for set ${index+1}`} onClick={()=>setExpanded(expanded===row.id?"":row.id)}>{index+1}</button>
            {canEdit?<>{row.kind==="strength"?<><NumberField label={`Load (${unit})`} value={row.load??NaN} step={0.01} max={2000} onChange={load=>rowPatch(row.id,{load})}/><NumberField label="Reps" value={row.reps??NaN} max={200} onChange={reps=>rowPatch(row.id,{reps})}/></>:
            <><NumberField label={`Distance (${unitD})`} value={row.distance??NaN} step={0.001} max={1000} onChange={distance=>rowPatch(row.id,{distance})}/><NumberField label="Time (sec)" value={row.seconds??NaN} max={86400} onChange={seconds=>rowPatch(row.id,{seconds})}/></>}
            <button className="icon-button complete" aria-label={row.done?`Uncheck set ${index+1}`:`Complete set ${index+1}`} aria-pressed={row.done} disabled={Boolean(details.pausedAt)||(active&&!startedAt)} onClick={()=>check(row,Date.now())}><Icon name="check"/></button></>:<><span>{row.kind==="strength"?row.load===null?"—":`${row.load} ${unit}`:row.distance===null?"—":`${row.distance} ${unitD}`}</span><span>{row.kind==="strength"?row.reps===null?"—":`${row.reps} reps`:row.seconds===null?"—":formatTime(row.seconds)}</span><span>{row.done?<Icon name="check"/>:"—"}</span></>}
          </div>
          {active&&row.targetEffort!==undefined&&<p className="meta">Target RPE {row.targetEffort}/10</p>}
          {expanded===row.id&&<div className="set-expanded">{canEdit?<><div className="form-grid"><label>Exercise<input value={row.exercise} onChange={e=>rowPatch(row.id,{exercise:e.target.value,targetReps:undefined,instructions:undefined})}/></label><label>Set type<select value={row.type} onChange={e=>rowPatch(row.id,{type:e.target.value as SetRow["type"]})}><option value="work">Work set</option><option value="warmup">Warm-up</option>{row.kind==="strength"&&<option value="tested">Explicit tested single</option>}</select></label>
          {row.kind==="strength"?<><NumberField label="RPE (optional)" value={row.effort??NaN} max={10} onChange={effort=>rowPatch(row.id,{effort:Number.isNaN(effort)?undefined:effort})} step={0.5}/><NumberField label="Failed reps" value={row.failed??NaN} max={200} onChange={failed=>rowPatch(row.id,{failed:Number.isNaN(failed)?undefined:failed})}/></>:<><label className="checkline"><input type="checkbox" checked={row.indoor??false} onChange={e=>rowPatch(row.id,{indoor:e.target.checked})}/>Indoor</label><NumberField label="Average heart rate (private)" value={row.averageHR??NaN} min={20} max={300} onChange={averageHR=>rowPatch(row.id,{averageHR:Number.isNaN(averageHR)?undefined:averageHR})}/>
            <NumberField label="Elevation gain (m)" value={row.elevation??NaN} min={-10000} max={100000} onChange={elevation=>rowPatch(row.id,{elevation:Number.isNaN(elevation)?undefined:elevation})}/></>}</div>
          {row.kind==="strength"&&<PlateCalculator load={row.load??NaN} unit={unit}/>}
          <div className="actions"><button className="button" onClick={()=>patch({rows:[...details.rows.slice(0,index+1),{...row,id:crypto.randomUUID(),done:false},...details.rows.slice(index+1)]})}>Duplicate set</button><button className="button danger" onClick={()=>patch({rows:details.rows.filter(item=>item.id!==row.id)})}>Remove set</button></div></>:<p>{setDetailsSummary(row)}</p>}</div>}
        </div>;})}
      {canEdit&&<div className="actions"><button className="button" onClick={()=>add("strength")}><Icon name="plus"/>Add lift</button><button className="button" onClick={()=>add("cardio")}><Icon name="plus"/>Add cardio</button></div>}
      {canEdit?<label className="notes">Private notes<textarea value={details.note} onChange={e=>patch({note:e.target.value})} maxLength={4000}/></label>:details.note.trim()?<div className="read-notes"><span className="eyebrow">PRIVATE NOTES</span><p>{details.note}</p></div>:null}
    </section>
    {(canEdit||active)&&<section className="card card-pad workout-footer">
      <div><strong>{formatNumber(fromGrams(summary.volume,details.units),1)} {unit}</strong><small>Work volume · {finished} logged</small>{active&&offlineReady&&<small aria-live="polite">{savingLocally?"Saving to this device…":"Offline logging ready"}</small>}</div>
      {canEdit&&(editing||finishing?<div className="finish-controls">{workout.private_provider?<p>Connected workouts are private.</p>:<label>Workout visibility<select value={visibility} onChange={e=>setVisibility(e.target.value as Profile["sharing"])}><option value="club">Share summary with club</option><option value="private">Only me</option></select></label>}
       <p className="meta">Shared: workout title, stats, recap, records and attached photos. Notes and heart rate are always private.</p><div className="actions"><button className="button button-primary" disabled={busy} onClick={()=>void finish()}>{editing?"Save changes":"Confirm Finish"}</button><button className="button" disabled={busy} onClick={()=>{if(editing){setEditing(false);void load();}else setFinishing(false);}}>Cancel</button></div></div>:
       startedAt&&<button className="button button-primary" onClick={()=>setFinishing(true)}><Icon name="check"/>Finish workout</button>)}
      <button className="text-button danger" disabled={busy||offline} title={offline?(active?"Reconnect to discard":"Reconnect to delete"):undefined} onClick={()=>{if(confirm(active?"Discard this workout and all its sets?":"Delete this workout and retract its shared records?"))void api("discard",club.id,{id}).then(async()=>{await local("delete",id);void refresh();navigate("/train");}).catch(e=>setError(e.message));}}>{active?"Discard workout":"Delete workout"}</button>
    </section>}
    {!offline&&<WorkoutPhotos club={club.id} id={id} profile={profile} own revision={`${workout.status}:${workout.visibility}:${workout.local_date}`} onChange={refresh}/>}
  </div>;
}
const draftNumber=(value:number|null,max:number)=>value!==null&&Number.isFinite(value)?clamp(value,0,max):null;
function clamp(value:number,min:number,max:number,fallback=0){
  if(!Number.isFinite(value)) return fallback;
  return Math.max(min,Math.min(max,value));
}
function sanitizeDraft(input:Draft):Draft{
  return {
    ...input,
    rows:input.rows.map(row=>{
      const effort=row.effort!==undefined&&Number.isFinite(row.effort)?clamp(row.effort,0,10):undefined;
      const averageHR=row.averageHR!==undefined&&Number.isFinite(row.averageHR)&&row.averageHR>=20&&row.averageHR<=300?Math.round(row.averageHR):undefined;
      const elevation=row.elevation!==undefined&&Number.isFinite(row.elevation)?clamp(row.elevation,-10000,100000):undefined;
      const failed=row.failed!==undefined&&Number.isFinite(row.failed)?clamp(row.failed,0,200):undefined;
      return {
        ...row,
        load:draftNumber(row.load,2000),
        reps:draftNumber(row.reps,200),
        distance:draftNumber(row.distance,1000),
        seconds:draftNumber(row.seconds,86400),
        rest:Math.round(clamp(row.rest,0,3600)),
        effort,
        averageHR,
        elevation,
        failed
      };
    })
  };
}
function setDetailsSummary(row:SetRow){
  const parts=[row.type==="warmup"?"Warm-up":row.type==="tested"?"Tested single":"Work set"];
  if(row.kind==="strength") {
    if(row.effort!==undefined) parts.push(`RPE ${row.effort}`);
    if(row.failed) parts.push(`${row.failed} failed`);
  } else {
    if(row.indoor) parts.push("Indoor");
    if(row.averageHR!==undefined) parts.push(`${row.averageHR} bpm avg HR (private)`);
    if(row.elevation!==undefined) parts.push(`${row.elevation} m elevation`);
  }
  return parts.join(" · ");
}
function PlateCalculator({load,unit}:{load:number;unit:string}){
  const [bar,setBar]=useState(unit==="kg"?20:45);
  const [inventory,setInventory]=useState(()=>(unit==="kg"?[25,20,15,10,5,2.5,1.25]:[45,35,25,10,5,2.5,1.25]).map(weight=>({weight,pairs:weight>=35?4:2})));
  const validLoad=Number.isFinite(load);
  const {plates,achieved}=platesFor(validLoad?load:NaN,bar,inventory);
  return <details className="plate-calc"><summary>Plate calculator</summary><div className="plate-calc-body"><NumberField label={`Bar (${unit})`} value={bar} onChange={setBar} step={0.25}/>
    <fieldset className="form-grid"><legend>Plate pairs available</legend>{inventory.map((plate,idx)=><NumberField key={plate.weight} label={`${plate.weight} ${unit} pairs`} value={plate.pairs}
      onChange={pairs=>setInventory(inventory.map((row,i)=>i===idx?{...row,pairs:Number.isFinite(pairs)?Math.max(0,Math.min(20,Math.floor(pairs))):0}:row))}/>)}</fieldset>
    <p>{plates.length?`Per side: ${plates.map(plate=>`${plate.pairs} × ${plate.weight} ${unit}`).join(", ")}`:"No plates per side"}</p>
    <p className="meta">{!Number.isFinite(bar)?"Enter a bar weight":!validLoad?"Enter a load":`${achieved} ${unit} total${achieved!==load?" · exact load unavailable":""}`}</p>
  </div></details>;
}

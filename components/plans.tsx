"use client";
import { useId,useState,type FormEvent } from "react";
import { api,APIError } from "@/lib/client";
import { defaultExercises,exerciseUnits,formatTrainingLoad,personalLoadInUnits,placementDesign,planLifts,previousPlanLoad,standards,strengthMovements,type Exercise } from "@/lib/training";
import type { Action,Dashboard,Plan,Profile,Template,WorkoutHistory } from "@/lib/view";
import { dayLabel,Empty,Form,Header,Icon,Link,useRevealHeading,value } from "./common";
import CsvImport from "./csv-import";
import { WorkoutText } from "./workout-text";
import { LiftingPartners } from "./lifting-partners";

type Props={data:Dashboard;club:string;profile:Profile;action:Action;start:(title:string,occurrence?:string,options?:object)=>Promise<void>;onPlaced:(date:string)=>void;workoutText?:boolean};
const weekdays=["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
const newExercise=(kind:Exercise["kind"]):Exercise=>({name:"",kind,sets:kind==="cardio"?1:3,reps:5,rest:120});
export function Train({data,club,profile,action,start,onPlaced,workoutText,initialTab="planned"}:Props&{initialTab?:string}){
  const [tab,setTab]=useState(initialTab),[form,setForm]=useState<{template?:Template;copy?:Template}|null>(null);
  const [error,setError]=useState("");
  const [importVersion,setImportVersion]=useState(0);
  const planned=data.occurrences.filter(item=>item.mine&&item.status==="scheduled"&&!item.completed&&!item.started).slice(0,8);
  const select=(next:string)=>{setTab(next);setForm(null);setError("");};
  return <><Header kicker="THE TRAINING FLOOR" title="Train" description="Design a workout, repeat a favorite, or log what you did." action={<Link href="/calendar" className="button"><Icon name="calendar"/>Calendar</Link>}/>
    <div className="tabs">{[["planned","Planned"],["quick","Quick log"],["templates","Templates"],["history","History"]].map(([v,label])=><button key={v} aria-pressed={tab===v} onClick={()=>select(v)}>{label}</button>)}</div>
    {tab==="planned"&&data.unfinished?.length>0&&<section className="card card-pad" aria-label="Unfinished workouts"><h2>Unfinished workouts</h2>{data.unfinished.map(item=><div className="list-row" key={item.id}><div><strong>{item.title}</strong><small>{dayLabel(item.local_date)} · {item.started?"In progress":"Draft"}</small></div><Link href={`/train/session/${item.id}`} className="button">Resume<span className="sr-only"> {item.title}</span></Link></div>)}</section>}
    {tab==="planned"&&<><section className="card card-pad"><div className="section-line"><h2>My upcoming training</h2><Link href="/design" className="button button-primary"><Icon name="plus"/>Design a workout</Link></div>
    {planned.length?planned.map(item=><div className="list-row" key={item.id}><div><strong>{item.title}</strong><small>{dayLabel(item.due)}{item.due<data.today?" · Missed":""}{item.partners&&!item.partners.mine?` · Lifting with ${item.partners.host}`:""}</small></div><button className="button" onClick={()=>void start(item.title,item.id).catch(e=>setError(e.message))}>Start</button></div>):<Empty>No planned sessions. Design a workout or place a template on your calendar.</Empty>}</section>
    {data.plans.length>0&&<details className="card card-pad"><summary>Existing club plans</summary><p>Previously published plans are also available as templates. Your existing calendar sessions are unchanged.</p>{data.plans.map(plan=>{
      const latest=Math.max(...data.plans.filter(row=>row.plan===plan.plan).map(row=>row.version));
      const prior=data.plans.filter(row=>row.plan===plan.plan&&row.version<plan.version&&row.joined).sort((a,b)=>b.version-a.version)[0];
      const lifts=planLifts(plan.exercises);
      const loads=lifts.map(lift=>{
        const {index,name}=lift;
        const grams=previousPlanLoad(lift,lifts,prior);
        return {index,name,initial:typeof grams==="number"?String(personalLoadInUnits(grams,profile.units)):""};
      });
      return <details className="list-row plan-row" key={plan.id}><summary><strong>{plan.title} · v{plan.version}</strong><small>{plan.weeks} weeks · {plan.weekdays.map(day=>weekdays[day-1]).join(", ")} {plan.joined?" · Joined":""}</small></summary><p>Starts {dayLabel(plan.starts_on)}.</p>
      {plan.exercises.map((row,i)=><div className="plan-exercise" key={i}>{row.name} · {row.kind==="cardio"?`${row.sets} segment(s)`:`${row.sets} × ${row.reps}${row.repsMax?`–${row.repsMax}`:""}`}{row.fraction?` · ${row.fraction*100}% of estimated max`:""}</div>)}
      <div className="actions"><button className="button" aria-pressed={plan.my_vote===true} onClick={()=>void action("vote-plan",{id:plan.id,support:true}).catch(e=>setError(e.message))}>Vote for ({plan.votes_for})</button><button className="button" aria-pressed={plan.my_vote===false} onClick={()=>void action("vote-plan",{id:plan.id,support:false}).catch(e=>setError(e.message))}>Vote against ({plan.votes_against})</button></div>
      {!plan.joined&&plan.version===latest&&<Form label={prior?`Switch to v${plan.version}`:`Join v${plan.version}`} submit={d=>action("join-plan",{id:plan.id,replaceFuture:d.has("replace"),overrides:Object.fromEntries(loads.flatMap(({index,initial})=>{
        const input=value(d,String(index));
        return input===initial?[]:[[index,input===""?null:Number(input)]];
      }))})}>
       {prior&&<><PlanDiff before={prior} after={plan} formatUnits={profile.units}/><label className="checkline"><input type="checkbox" name="replace" required/>Replace my unmodified future sessions; keep completed and rescheduled sessions</label></>}
       {loads.length>0&&<details><summary>Set personal loads</summary>{prior&&<p>Existing personal loads are carried forward. Clear a field to use the plan’s load instead.</p>}{loads.map(({index,name,initial})=><label key={index}>{index+1}. {name} ({profile.units==="metric"?"kg":"lb"})<input name={String(index)} type="number" min="0" step="any" defaultValue={initial}/></label>)}</details>}</Form>}
    </details>})}</details>}</>}
    {tab==="quick"&&<section className="card card-pad"><h2>Log a workout</h2><p>Start an empty session and add strength sets or cardio segments. Use a past date to log historical training.</p>
    <Form label="Start quick workout" submit={d=>start(value(d,"title"),undefined,{date:value(d,"when")||undefined})}><label>Workout name<input name="title" required maxLength={100} defaultValue="Quick workout"/></label><label>Date<input name="when" type="date" max={data.today} defaultValue={data.today}/></label></Form></section>}
    {tab==="templates"&&<section className="card card-pad"><div className="section-line"><h2>Saved templates</h2><button className="button button-primary" onClick={()=>setForm({})}><Icon name="plus"/>New template</button></div>
      {data.templates.length?data.templates.map(item=><details key={item.id} className="list-row plan-row"><summary><strong>{item.favorite?"★ ":""}{item.name}</strong><small>{item.exercises.length} movements · {item.library_key?"Iron Society library · 45–60 min":item.visibility==="club"?"Club":"Private"}</small></summary>
      <ul>{item.exercises.map((row,i)=><li key={i}>{row.name} · {row.kind==="strength"?`${row.sets} × ${row.reps}${row.repsMax!==undefined?`–${row.repsMax}`:""}`:`${row.sets} segment(s)`}{row.instructions&&` · ${row.instructions}`}</li>)}</ul>
      {item.library_key&&<p>Warm up for 8–12 minutes, including lighter sets of the first lift. Pick loads for the listed effort: RPE 8 means about two reps left in reserve.</p>}
      <div className="actions"><button className="button button-primary" onClick={()=>void start(item.name,undefined,{design:{template:item.id}}).catch(e=>setError(e.message))}>Start now</button>
      <button className="button" onClick={()=>void action("favorite",{id:item.id,on:!item.favorite}).catch(e=>setError(e.message))}>{item.favorite?"Unfavorite":"Favorite"}</button>
      {(item.athlete===profile.id||item.library_key&&data.members.some(member=>member.id===profile.id&&member.role==="owner"))&&<><button className="button" onClick={()=>setForm({template:item})}>Edit</button>
        <button className="button" onClick={()=>{if(confirm(`Delete ${item.name}? Calendar workouts will stay where they are.`))void action("delete-template",{id:item.id,version:item.version}).then(()=>setForm(current=>current?.template?.id===item.id?null:current)).catch(e=>setError(e.message));}}>Delete</button></>}
      <button className="button" onClick={()=>setForm({copy:item})}>Duplicate</button></div>
      <Form label="Place on calendar" submit={async d=>{const due=value(d,"date");await action("place-workout",{due,source:{template:item.id}});onPlaced(due);}}>
        <label>Workout date<input name="date" type="date" min={data.today} defaultValue={data.today} required/></label>
      </Form>
      </details>):<Empty>No saved templates yet.</Empty>}</section>}
    {tab==="history"&&<History key={`${data.historyNext}:${importVersion}`} club={club} latest={{items:data.history,next:data.historyNext}}/>}
    {tab==="history"&&<CsvImport action={action} onImported={()=>setImportVersion(n=>n+1)}/>}
    {form&&<WorkoutDesigner key={form.template?`edit:${form.template.id}`:form.copy?`copy:${form.copy.id}`:"new"} {...form} club={club} close={()=>setForm(null)} today={data.today} profile={profile} action={action} start={start} onPlaced={onPlaced} workoutText={workoutText}/>}
    {error&&<p role="alert" className="error">{error}</p>}
  </>;
}
function History({club,latest}:{club:string;latest:WorkoutHistory}){
  const [loaded,setLoaded]=useState<WorkoutHistory|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const next=loaded?loaded.next:latest.next;
  const rows=[...latest.items,...(loaded?.items??[]).filter(row=>!latest.items.some(item=>item.id===row.id))];
  async function loadOlder(){
    if(!next)return;
    setBusy(true);setError("");
    try{
      const page=await api<WorkoutHistory>("workout-history",club,undefined,{cursor:next});
      setLoaded(old=>({items:[...(old?.items??[]),...page.items],next:page.next}));
    }catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  return <section className="card card-pad"><h2>My workouts</h2>{rows.length?rows.map(item=><div className="list-row" key={item.id}><div><strong>{item.title}</strong><small>{dayLabel(item.local_date)} · {item.visibility==="club"?"Club-visible":"Private"}</small></div><Link className="button" href={`/train/session/${item.id}`}>View</Link></div>):<Empty>No completed workouts yet.</Empty>}
    {next&&<button className="button" disabled={busy} onClick={()=>void loadOlder()}>{busy?"Loading…":"Load older"}</button>}{error&&<p className="error" role="alert">{error}</p>}
  </section>;
}
function PlanDiff({before,after,formatUnits}:{before:Plan;after:Plan;formatUnits:Profile["units"]}){
  return <div className="form-grid plan-diff">{[before,after].map(plan=><div key={plan.id}><strong>v{plan.version} · {plan.title}</strong>
    <small>{plan.weeks} {plan.weeks===1?"week":"weeks"} · Starts {dayLabel(plan.starts_on)} · {plan.weekdays.map(day=>weekdays[day-1]).join(", ")}</small>
    <small>Lighter weeks: {plan.lighter_weeks.join(", ")||"None"}</small>
    <ul>{plan.exercises.map((raw,i)=>{
      const row=exerciseUnits(raw,plan.input_units,formatUnits);
      const prescription=row.kind==="cardio"?[
        `${row.sets} segments`,row.distance!==undefined&&`${row.distance} ${formatUnits==="metric"?"km":"mi"}`,row.seconds!==undefined&&`${row.seconds}s per segment`,
        row.pace&&`Pace: ${row.pace}`,row.paceFraction!==undefined&&`${row.paceFraction*100}% of mile speed`,row.zone!==undefined&&`Heart-rate zone ${row.zone}`
      ]:[
        `${row.sets} × ${row.reps}${row.repsMax?`–${row.repsMax}`:""}`,row.load!==undefined&&formatTrainingLoad(row.load,formatUnits),
        row.fraction!==undefined&&`${row.fraction*100}% of estimated max`,row.effort!==undefined&&`RPE ${row.effort}`,row.superset&&`Superset: ${row.superset}`
      ];
      return <li key={i}>{[row.name,...prescription,`Rest: ${row.rest}s`,row.substitutions&&`Substitutions: ${row.substitutions}`,row.instructions].filter(Boolean).join(" · ")}</li>;
    })}</ul>
  </div>)}</div>;
}
type DesignMode={kind:"new"}|{kind:"edit";id:string;version:number}|{kind:"duplicate";sourceId:string};
type DesignDraft={mode:DesignMode;name:string;visibility:string;date:string;rows:Exercise[];units:Profile["units"];partners?:string[]};
function normalizeDraftRange(row:Exercise):Exercise{
  return row.kind==="strength"&&row.repsMax!==undefined&&row.repsMax<row.reps?{...row,repsMax:undefined}:row;
}
export function WorkoutDesigner({club,template,copy,close,today,profile,action,start,onPlaced,workoutText,members=[],placement}:Pick<Props,"profile"|"action"|"start"|"onPlaced"|"workoutText">&{club?:string;template?:Template;copy?:Template;close?:()=>void;today:string;members?:Dashboard["members"];placement?:Dashboard["occurrences"][number]}){
  const initialMode:DesignMode=template?{kind:"edit",id:template.id,version:template.version}:copy?{kind:"duplicate",sourceId:copy.id}:{kind:"new"};
  const editorScope=template?`edit:${template.id}`:copy?`duplicate:${copy.id}`:"new";
  const storageKey=club?`iron:workout-design:${profile.id}:${club}${close?`:library:${editorScope}`:""}`:undefined;
  function blankDraft():DesignDraft{
    const source=template??copy;
    const rows=placement?.prescription?placement.prescription.exercises.map(row=>placementDesign(exerciseUnits(row,placement.prescription!.units,profile.units))):
      source?source.exercises.map(row=>exerciseUnits(row,source.input_units,profile.units)):
      close?defaultExercises.map(row=>exerciseUnits(row,"imperial",profile.units)):[{...newExercise("strength"),name:"Bench press"}];
    return {mode:initialMode,name:placement?.title??template?.name??(copy?`${copy.name.slice(0,93)} (copy)`:""),visibility:template?.visibility??"private",date:today,rows:rows.map(normalizeDraftRange),units:profile.units,partners:placement?.partners?.members};
  }
  const [draft,setDraft]=useState<DesignDraft>(()=>{
    try{
      const raw=storageKey&&localStorage.getItem(storageKey);
      if(raw){
        const saved=JSON.parse(raw) as DesignDraft;
        return {...saved,mode:saved.mode??initialMode,date:saved.date&&saved.date<today?today:saved.date,units:profile.units,
          rows:saved.rows.map(row=>normalizeDraftRange(exerciseUnits(row,saved.units,profile.units)))};
      }
    }catch{}
    return blankDraft();
  });
  const {rows}=draft;
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[message,setMessage]=useState("");
  const [activeWorkout,setActiveWorkout]=useState("");
  const heading=useRevealHeading();
  const catalog=useId();
  const title=placement?"Edit planned workout":draft.mode.kind==="edit"?"Edit template":draft.mode.kind==="duplicate"?"Duplicate template":close?"New template":"Design a workout";
  function updateDraft(patch:Partial<DesignDraft>){
    const next={...draft,...patch};
    setDraft(next);
    if(storageKey)try{localStorage.setItem(storageKey,JSON.stringify(next));}catch{}
  }
  function clearDraft(){
    if(storageKey)try{localStorage.removeItem(storageKey);}catch{}
  }
  function discardDraft(){
    clearDraft();
    setDraft(blankDraft());
    setError("");setMessage("");setActiveWorkout("");
  }
  const setRows=(rows:Exercise[])=>updateDraft({rows});
  function patch(index:number,update:Partial<Exercise>){setRows(rows.map((row,i)=>i===index?{...row,...update}:row));}
  function reorder(index:number,offset:number){
    const list=[...rows];[list[index],list[index+offset]]=[list[index+offset],list[index]];setRows(list);
  }
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const button=(event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement|null;
    const d=new FormData(event.currentTarget);
    setBusy(true);setError("");setMessage("");setActiveWorkout("");
    try{
      const name=value(d,"name");
      const design={name,exercises:rows};
      const partners=d.getAll("partners");
      if(placement){
        const original=blankDraft().rows;
        await action("placement-partners",{id:placement.id,version:placement.version,partners,design:name!==placement.title||JSON.stringify(original)!==JSON.stringify(rows)?design:undefined});
        close?.();
      }else if(button?.value==="place"){
        const due=value(d,"date");
        if(!due)throw new Error("Choose a workout date.");
        await action("place-workout",{due,source:design,partners});
        clearDraft();
        onPlaced(due);
      }else if(button?.value==="start"){
        await start(name,undefined,{design,partners});
        clearDraft();
      }else{
        const target=draft.mode.kind==="edit"?{id:draft.mode.id,version:draft.mode.version}:undefined;
        const saved=await action<{id:string;version:number}>("template",{...target,...design,visibility:template?.library_key?"club":value(d,"visibility")});
        setDraft(current=>({...current,mode:{kind:"edit",...saved}}));
        clearDraft();
        if(close)close();else setMessage("Template saved.");
      }
    }catch(e){
      setError((e as Error).message);
      if(e instanceof APIError&&e.status===409){
        const active=(e.details as {activeWorkout?:string}|undefined)?.activeWorkout;
        if(active)setActiveWorkout(active);
      }
    }finally{setBusy(false);}
  }
  return <section className="card card-pad editor-panel"><div className="section-line"><h2 ref={heading} tabIndex={-1}>{title}</h2>{close?<button className="icon-button" aria-label="Close editor" onClick={close}><Icon name="close"/></button>:<Link className="button" href="/train/templates">Browse templates</Link>}</div>
    {club&&workoutText&&<WorkoutText club={club} mode="plan" units={profile.units} apply={setRows}/>}
    <form className="form designer-form" onSubmit={submit}>
    <label>{close&&!placement?"Template name":"Workout name"}<input name="name" required maxLength={100} value={draft.name} onChange={e=>updateDraft({name:e.target.value})}/></label>
    {!placement&&(template?.library_key?<p className="meta">Iron Society library · Shared with club</p>:<label>Template visibility<select name="visibility" value={draft.visibility} onChange={e=>updateDraft({visibility:e.target.value})}><option value="private">Only me</option><option value="club">Share with club</option></select></label>)}
    <datalist id={`${catalog}-strength`}>{strengthMovements.map(name=><option key={name} value={name}/>)}</datalist>
    <datalist id={`${catalog}-cardio`}><option value="Run"/>{Object.values(standards).filter(item=>item.type==="time").map(item=><option key={item.name} value={item.name}/>)}</datalist>
    {rows.map((row,i)=><fieldset key={i}><legend>{row.kind==="strength"?"Strength exercise":"Cardio prescription"} {i+1}</legend><div className="form-grid">
      <label>Movement<input required maxLength={100} list={`${catalog}-${row.kind}`} value={row.name} onChange={e=>patch(i,{name:e.target.value})}/></label>
      <ExerciseNum label={row.kind==="strength"?"Sets":"Repeats"} value={row.sets} min={1} step={1} emptyFallback={1} change={sets=>patch(i,{sets:sets??1})}/>
      {row.kind==="strength"?<><ExerciseNum label="Minimum reps" value={row.reps} min={1} step={1} emptyFallback={1} change={reps=>patch(i,{reps:reps??1})}/><ExerciseNum label="Maximum reps (optional)" value={row.repsMax} min={row.reps} step={1} change={repsMax=>patch(i,{repsMax})}/>
      <ExerciseNum label={`Fixed load (${profile.units==="metric"?"kg":"lb"})`} value={row.load} change={load=>patch(i,{load})}/>
      <ExerciseNum label="% of estimated max (optional)" value={row.fraction===undefined?undefined:row.fraction*100} change={fraction=>patch(i,{fraction:fraction===undefined?undefined:fraction/100})}/>
      <ExerciseNum label="Effort target (RPE)" value={row.effort} change={effort=>patch(i,{effort})}/><label>Superset group<input value={row.superset??""} onChange={e=>patch(i,{superset:e.target.value})}/></label></>:
      <><ExerciseNum label={`Distance (${profile.units==="metric"?"km":"mi"})`} value={row.distance} change={distance=>patch(i,{distance})}/>
      <ExerciseNum label="Duration (seconds)" value={row.seconds} change={seconds=>patch(i,{seconds})}/><label>Target pace<input value={row.pace??""} onChange={e=>patch(i,{pace:e.target.value})}/></label>
      <ExerciseNum label="% of mile speed (optional)" value={row.paceFraction===undefined?undefined:row.paceFraction*100} change={paceFraction=>patch(i,{paceFraction:paceFraction===undefined?undefined:paceFraction/100})}/>
      <ExerciseNum label="Heart-rate zone" value={row.zone} min={1} change={zone=>patch(i,{zone})}/></>}
      <ExerciseNum label="Rest (seconds)" value={row.rest} step={1} emptyFallback={0} change={rest=>patch(i,{rest:rest??0})}/>
      <label>Substitutions<input value={row.substitutions??""} onChange={e=>patch(i,{substitutions:e.target.value})}/></label>
      </div><label>Instructions<textarea value={row.instructions??""} onChange={e=>patch(i,{instructions:e.target.value})}/></label>
      <div className="actions"><button type="button" className="button" disabled={i===0} onClick={()=>reorder(i,-1)}>Move up</button><button type="button" className="button" disabled={i===rows.length-1} onClick={()=>reorder(i,1)}>Move down</button><button type="button" className="button" disabled={rows.length===1} onClick={()=>setRows(rows.filter((_,index)=>index!==i))}>Remove</button></div>
    </fieldset>)}
    <div className="actions"><button type="button" className="button" disabled={rows.length>=24} onClick={()=>setRows([...rows,newExercise("strength")])}>Add lift</button><button type="button" className="button" disabled={rows.length>=24} onClick={()=>setRows([...rows,newExercise("cardio")])}>Add cardio</button></div>
    {!close&&<label>Workout date<input name="date" type="date" min={today} value={draft.date} onChange={e=>updateDraft({date:e.target.value})}/></label>}
    {(!close||placement)&&<LiftingPartners members={members} athlete={profile.id} selected={draft.partners} onChange={partners=>updateDraft({partners})}/>}
    <div className="actions"><button className="button button-primary" type="submit" value="save" disabled={busy}>{placement?"Save planned workout":"Save template"}</button>
      {!close&&<><button className="button" type="submit" value="place" disabled={busy}>Place on calendar</button><button className="button" type="submit" value="start" disabled={busy}>Start now</button></>}
      <button className="button" type="button" disabled={busy} onClick={discardDraft}>Discard design</button>
    </div>{error&&<p role="alert" className="error">{error}{activeWorkout&&<> <Link href={`/train/session/${activeWorkout}`}>Resume workout</Link></>}</p>}{message&&<p role="status">{message}</p>}
    </form>
  </section>;
}
function ExerciseNum({label,value,change,min=0,step="any",emptyFallback}:{label:string;value?:number;change:(v:number|undefined)=>void;min?:number;step?:number|"any";emptyFallback?:number}){
  const [cleared,setCleared]=useState(false);
  return <label>{label}<input type="number" step={step} min={min} value={cleared?"":value??""} required={emptyFallback!==undefined}
    onChange={e=>{
      const empty=e.target.value==="";
      setCleared(empty&&emptyFallback!==undefined);
      if(!empty||emptyFallback===undefined)change(empty?undefined:Number(e.target.value));
    }} onBlur={()=>{if(cleared){setCleared(false);change(emptyFallback);}}}/></label>;
}

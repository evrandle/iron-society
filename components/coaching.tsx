"use client";
import { useEffect,useState } from "react";
import { DateTime } from "luxon";
import { api } from "@/lib/client";
import { fromGrams } from "@/lib/domain";
import { standards } from "@/lib/training";
import type { AskView,CoachingView } from "@/lib/server/coaching";
import type { CoachingPlan } from "@/lib/server/coaching-plan";
import type { Club } from "@/lib/view";
import { Form,Header,Link,value } from "./common";

const fmt=(n:number)=>new Intl.NumberFormat(undefined,{maximumFractionDigits:2}).format(n);
const pct=(n:number|null)=>n===null?"No comparable result":`${fmt(n*100)}%`;
const evidenceLink=(kind:"workout"|"observation",id:string)=>`/coaching/evidence/${kind}/${id}`;
type Evidence={id:string;mine:boolean;name:string;title?:string;metric?:keyof typeof standards;protocol?:string;workout?:string|null;performed_at:string;value?:number};
function CheckEvidence({club,kind,id}:{club:string;kind:string;id:string}){
  const [record,setRecord]=useState<Evidence|null>(null),[error,setError]=useState("");
  useEffect(()=>{
    let active=true;
    api<Evidence>("coaching-evidence",club,undefined,{kind,id}).then(r=>{if(active)setRecord(r);}).catch(e=>{if(active)setError(e.message);});
    return()=>{active=false;};
  },[club,kind,id]);
  return <><Header title="Coaching evidence" kicker="SOURCE RECORD" description="Source details are shown only while you have access to the result."/><section className="card card-pad">
    {error?<p role="alert">{error}</p>:!record?<p>Loading evidence…</p>:<>
      <h2>{record.title??(record.metric&&standards[record.metric].name)}</h2><p>{record.name} · {DateTime.fromISO(record.performed_at).toLocaleString(DateTime.DATE_MED)}</p>
      {record.metric&&record.value!==undefined&&<p>{fmt(standards[record.metric].type==="load"?fromGrams(record.value,"imperial"):record.value)} {standards[record.metric].type==="load"?"lb":standards[record.metric].type} · {record.protocol}</p>}
      {kind==="observation"&&record.workout&&<p><Link href={evidenceLink("workout",record.workout)}>Source workout</Link></p>}
      {kind==="workout"&&record.mine&&<p><Link href={`/train/session/${record.id}`}>Open your workout</Link></p>}
    </>}
    <Link href="/coaching">Back to Coaching</Link></section></>;
}
function Ask({club,today}:{club:string;today:string}){
  const [kind,setKind]=useState("bench"),[answer,setAnswer]=useState<AskView|null>(null);
  return <section className="card card-pad"><h2>Ask Iron Society</h2>
    <p>Choose a supported question. Club queries only include shared results from members who have not opted out. Your personal questions stay private.</p>
    <Form label="Get evidence" submit={async d=>{setAnswer(null);setAnswer(await api<AskView>("coaching-ask",club,{kind,from:value(d,"from"),to:value(d,"to"),metric:value(d,"metric")}));}}>
      <div className="form-grid">
        <label>Question<select value={kind} onChange={e=>{setKind(e.target.value);setAnswer(null);}}>
          <option value="bench">Who improved bench most?</option><option value="friday">How often do I finish Friday workouts?</option>
          <option value="blocks">Which of my blocks saw the biggest gain?</option><option value="hypothetical">What would the event standings be?</option>
        </select></label>
        {(kind==="blocks"||kind==="hypothetical")&&<label>Benchmark<select name="metric">{Object.entries(standards).map(([metric,s])=><option key={metric} value={metric}>{s.name}</option>)}</select></label>}
        <label>From<input type="date" name="from" required max={today} defaultValue={`${today.slice(0,4)}-01-01`}/></label>
        <label>Through<input type="date" name="to" required max={today} defaultValue={today}/></label>
      </div>
    </Form>
    {answer&&<><h3>Evidence</h3><p>{answer.scope} · {answer.from} to {answer.to}</p><p>{answer.summary}</p>
      <table className="results"><thead><tr><th>Athlete or session</th><th>Result ({answer.unit})</th><th>Source</th></tr></thead>
        <tbody>{answer.rows.map((row,i)=><tr key={`${row.id}:${i}`}><td>{row.name}</td><td>{fmt(row.value)}</td><td>
          {answer.kind!=="friday"?<Link href={evidenceLink("observation",row.id)}>Result</Link>:row.workout?<Link href={evidenceLink("workout",row.workout)}>Workout</Link>:"Not completed"}
          {row.baseline&&<> · <Link href={evidenceLink("observation",row.baseline.id)}>Baseline</Link></>}
        </td></tr>)}</tbody></table>
      <p className="subtle">{answer.caveat}</p></>}
  </section>;
}
function Builder({club,today,refresh}:{club:string;today:string;refresh:()=>Promise<void>}){
  const [preview,setPreview]=useState<CoachingPlan|null>(null);
  const [approved,setApproved]=useState(false);
  return <section className="card card-pad"><h2>Plan builder</h2><p>Build one week from your availability and recent training. This is a training suggestion, not medical advice. Do not train through pain.</p>
    <Form label="Build editable preview" submit={async d=>{setPreview(await api<CoachingPlan>("coaching-plan",club,{
      goal:value(d,"goal"),equipment:value(d,"equipment"),cardio:value(d,"cardio"),minutes:Number(value(d,"minutes")),start:value(d,"start"),
      days:d.getAll("days").map(Number),limitations:value(d,"limitations"),
    }));setApproved(false);}}>
      <div className="form-grid">
        <label>Goal<select name="goal"><option value="hybrid">Hybrid · two lifts and two aerobic sessions (four days)</option><option value="ski">Ski preparation</option>
          <option value="strength">Strength</option><option value="endurance">Endurance</option></select></label>
        <label>Equipment<select name="equipment"><option value="bodyweight">Bodyweight only</option><option value="dumbbells">Dumbbells</option><option value="gym">Gym</option></select></label>
        <label>Cardio preference<select name="cardio"><option value="walk">Walk</option><option value="bike">Bike</option><option value="row">Row</option></select></label>
        <label>Minutes per session<input type="number" name="minutes" min="20" max="90" defaultValue="40" required/></label>
        <label>Start date<input type="date" name="start" min={today} defaultValue={today} required/></label>
        <label>Optional limitations (used only to lower suggested effort)<input name="limitations" maxLength={300}/></label>
      </div>
      <fieldset><legend>Available days (choose two to four)</legend><div className="actions">{["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"].map((name,i)=>
        <label key={name}><input type="checkbox" name="days" value={i+1} defaultChecked={[0,1,3,5].includes(i)}/> {name}</label>)}</div></fieldset>
    </Form>
    {preview&&!approved&&<><h3>Editable preview</h3><p>Based on {preview.history} logged workouts in the last four weeks. Nothing enters your calendar until you approve it.</p>
      <Form key={preview.id} label="Approve and add to calendar" submit={async d=>{
        await api("coaching-approve",club,{id:preview.id,confirmed:d.has("confirmation"),sessions:preview.sessions.map((s,i)=>({...s,
          title:value(d,`title-${i}`),due:value(d,`due-${i}`),exercises:s.exercises.map((e,j)=>({...e,name:value(d,`exercise-${i}-${j}`)})),
        }))});
        setApproved(true);
        void refresh().catch(()=>undefined);
      }}>
        {preview.sessions.map((s,i)=><fieldset key={s.due}><legend>Session {i+1} · {s.minutes} minutes</legend><div className="form-grid">
          <label>Session title<input name={`title-${i}`} required maxLength={100} defaultValue={s.title}/></label>
          <label>Session date<select name={`due-${i}`} defaultValue={s.due}>{preview.available.map(d=><option key={d}>{d}</option>)}</select></label>
          {s.exercises.map((e,j)=><label key={j}>Exercise {j+1}<input name={`exercise-${i}-${j}`} required maxLength={100} defaultValue={e.name}/>
            <small>{e.kind==="strength"?`${e.sets} × ${e.reps} · rest ${e.rest}s`:`${Math.floor((e.seconds??0)/60)} min easy`}{e.effort!==undefined&&` · Target RPE ${e.effort}/10`} · Substitute: {e.substitutions}</small></label>)}
        </div></fieldset>)}
        <label><input name="confirmation" type="checkbox" required/> I reviewed these sessions and approve scheduling them.</label>
      </Form></>}
    {approved&&<p role="status">Plan added to <Link href="/calendar">Calendar</Link>.</p>}
  </section>;
}
function Desk({club,today,refresh}:{club:Club;today:string;refresh:()=>Promise<void>}){
  const latest=DateTime.fromISO(today).startOf("week").minus({weeks:1}).toISODate()!;
  const [requested,setRequested]=useState(latest),[week,setWeek]=useState(latest),[report,setReport]=useState<CoachingView|null>(null),[error,setError]=useState("");
  const load=(date=week)=>api<CoachingView>("coaching",club.id,undefined,{week:date});
  useEffect(()=>{
    let active=true;
    api<CoachingView>("coaching",club.id,undefined,{week}).then(r=>{if(active){setReport(r);setError("");}}).catch(e=>{if(active){setError(e.message);setReport(null);}});
    return()=>{active=false;};
  },[club.id,week]);
  const a=report?.analyst,b=report?.bulletin;
  return <><Header title="Coaching" kicker="IRON SOCIETY TRAINING DESK" description="Your training analysis, the weekly club bulletin, and a plan you can review before scheduling."/>
    <section className="card card-pad"><h2>Weekly reports</h2>
      <Form label="Show week" submit={async()=>{if(requested===week)setReport(await load());else{setReport(null);setError("");setWeek(requested);}}}>
        <label>Week beginning Monday<input type="date" value={requested} max={latest} required onChange={e=>setRequested(e.target.value)}/></label>
      </Form>
      {error&&<p role="alert">{error}</p>}{!report&&!error&&<p>Loading weekly reports…</p>}
      {a&&report&&<><h3>Personal analyst · {report.week} to {report.end}</h3>
        <p>{a.completed} / {a.planned} planned sessions completed · {a.workouts} total workouts ({a.previous} prior week) · {fmt(a.miles)} mi logged.</p>
        <p>Comparable outdoor mile: {a.cardio.current?<Link href={evidenceLink("observation",a.cardio.current.id)}>{fmt(a.cardio.current.value)} s</Link>:"No result"}
          {a.cardio.previous&&<> · previous <Link href={evidenceLink("observation",a.cardio.previous.id)}>{fmt(a.cardio.previous.value)} s</Link></>} · <Link href="/progress">Progress charts</Link></p>
        {!!a.goals.length&&<ul>{a.goals.map(g=><li key={g.id}>{g.title}: {pct(g.progress)}{g.expected!==null&&` · ${pct(g.expected)} elapsed`}</li>)}</ul>}
        <p><strong>Next priority:</strong> {a.priority}</p>
        {!!a.evidence.length&&<details><summary>Your source workouts</summary><ul>{a.evidence.map(w=><li key={w.id}><Link href={evidenceLink("workout",w.id)}>{w.title}</Link></li>)}</ul></details>}
        <h3>Commissioner’s bulletin</h3>
        {!b?<p>No bulletin has been delivered for this week.</p>:<>
          <h4>{b.title}</h4><p>{b.workouts} eligible shared workouts · {b.prior} last week · {b.mode==="template"?"Template":"Provider-assisted headline"}</p>
          <p>Training activity standings (shared workouts, not season points):</p>
          <ul>{b.board.map(p=><li key={p.id}>#{p.rank} {p.name}: {p.count} ({p.prior} last week{p.priorRank!==null&&`, rank #${p.priorRank}`})</li>)}</ul>
          {b.spotlight&&<p>Standout effort: <Link href={evidenceLink("workout",b.spotlight)}>{b.evidence.find(w=>w.id===b.spotlight)?.title}</Link></p>}
          {b.rival&&<p>Closest to the activity leader: {b.rival.name}.</p>}
          {b.upcoming&&<p>Upcoming: {b.upcoming.name} · {b.upcoming.date}</p>}
          {!!b.evidence.length&&<details><summary>Club source workouts</summary><ul>{b.evidence.map(w=><li key={w.id}><Link href={evidenceLink("workout",w.id)}>{w.name} · {w.title}</Link></li>)}</ul></details>}
          <Form label="Save bulletin feedback" success="Feedback saved privately." submit={async d=>{await api("coaching-feedback",club.id,{week,helpful:value(d,"helpful")==="yes"});setReport(await load());}}>
            <label>Was this useful?<select name="helpful" defaultValue={b.helpful===false?"no":"yes"}><option value="yes">Yes</option><option value="no">No</option></select></label>
          </Form>
        </>}
        {!b&&club.role!=="member"&&<Form label="Publish weekly bulletin" submit={async()=>{await api("coaching-publish",club.id,{week});setReport(await load());}}/>}
      </>}
    </section>
    {report&&<section className="card card-pad"><h2>Coaching preferences</h2>
      <Form key={club.id} label="Save coaching preferences" success="Preferences saved." submit={async d=>{
        await api("coaching-preferences",club.id,{tone:value(d,"tone"),optOut:d.has("optOut"),external:d.has("external")});setReport(await load());
      }}>
        <label>Tone<select name="tone" defaultValue={report.settings.tone}><option value="straight">Straight</option><option value="sportswriter">Sportswriter</option>
          <option value="friendly roast">Friendly roast (never about a person)</option></select></label>
        <label><input type="checkbox" name="optOut" defaultChecked={report.settings.optOut}/> Leave me out of club coaching reports and comparisons</label>
        <label><input type="checkbox" name="external" defaultChecked={report.settings.external}/> Allow my shared activity to count in anonymous headline-provider totals</label>
      </Form>
    </section>}
    <Ask club={club.id} today={today}/><Builder club={club.id} today={today} refresh={refresh}/>
  </>;
}
export function Coaching({club,today,kind,id,refresh}:{club:Club;today:string;kind?:string;id?:string;refresh:()=>Promise<void>}){
  return kind&&id?<CheckEvidence key={`${kind}:${id}`} club={club.id} kind={kind} id={id}/>:<Desk club={club} today={today} refresh={refresh}/>;
}

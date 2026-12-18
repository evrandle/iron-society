"use client";
import { useState } from "react";
import { api } from "@/lib/client";
import { formatTime,fromGrams } from "@/lib/domain";
import { standards,type Metric } from "@/lib/training";
import type { Action,Club,Dashboard,Goal,Observation,Profile } from "@/lib/view";
import { dayLabel,Empty,Form,formatNumber,Header,Icon,initials,Link,State,value } from "./common";
const weekdays=["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
export function Settings({profile,club,action,onProfile,signOut,onLeave,onDelete}:{profile:Profile;club?:Club;action?:Action;onProfile:()=>Promise<unknown>;signOut:()=>Promise<void>;onLeave?:()=>Promise<void>;onDelete?:()=>Promise<void>}){
  const [error,setError]=useState("");
  return <><section className={club?"card card-pad":""}><h2>{profile.onboarded?"Your profile":"Member profile"}</h2>
    <Form className="form profile-form" label={profile.onboarded?"Save profile":"Continue"} success="Profile saved." submit={async d=>{
      await api("profile",undefined,{name:value(d,"name"),initials:value(d,"initials"),units:value(d,"units"),timezone:value(d,"timezone"),
        days:d.getAll("days").map(Number),sharing:d.has("share")?"club":"private"});await onProfile();
    }}>
      <div className="form-grid"><label>Display name<input name="name" required maxLength={70} defaultValue={profile.name}/></label><label>Avatar initials<input maxLength={3} name="initials" defaultValue={profile.initials}/></label>
      <label>Training units<select name="units" defaultValue={profile.units}><option value="imperial">Pounds and miles</option><option value="metric">Kilograms and kilometers</option></select></label>
      <label>Timezone<input name="timezone" required defaultValue={profile.timezone}/></label></div>
      <fieldset><legend>Preferred training days</legend><div className="weekday-checks">{weekdays.map((day,i)=><label key={day} className="checkline"><input type="checkbox" name="days" value={i+1} defaultChecked={profile.days.includes(i+1)}/>{day}</label>)}</div></fieldset>
      <label className="checkline"><input type="checkbox" name="share" defaultChecked={profile.sharing==="club"||!profile.onboarded}/>Share future workouts, tests, and goals with my club by default</label>
      <p className="meta"><Icon name="lock" size={15}/> Shared summaries show your display name and training totals, not your notes or heart-rate data. You can change visibility per workout.</p>
    </Form></section>
    {club&&<section className="card card-pad"><h2>Account and data</h2><p className="meta">{profile.email}</p><div className="actions">
      <button className="button" onClick={()=>void api("export",club.id).then(result=>{const url=URL.createObjectURL(new Blob([JSON.stringify(result,null,2)],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download="iron-society.json";a.click();URL.revokeObjectURL(url);}).catch(e=>setError(e.message))}>Export my data</button>
      <button className="button" onClick={()=>void signOut().catch(e=>setError(e.message))}>Sign out</button>
      {club.role!=="owner"&&<button className="button danger" onClick={()=>{if(confirm("Leave this club? You'll lose access to the club's training and activity."))void action?.("leave",{}).then(onLeave).catch(e=>setError(e.message));}}>Leave club</button>}
    </div>{club.role==="owner"&&<p className="meta">To leave this club, first transfer ownership in the <Link href="/club">Clubhouse</Link>.</p>}{error&&<p role="alert" className="error">{error}</p>}</section>}
    {!club&&<Form label="Sign out" submit={()=>signOut()}/>}
    {onDelete&&<details className="card card-pad"><summary>Delete my account</summary>
      <p>Deletion removes personal training, goals and activity, revokes sign-ins, and removes you from clubs. Transfer ownership first. Club plans others already use may be preserved as history.</p>
      <Form label="Permanently delete my account" submit={d=>value(d,"confirmation")==="DELETE"?onDelete():Promise.reject(new Error("Type DELETE to confirm."))}>
       <label>Type DELETE to confirm<input name="confirmation" required/></label></Form>
    </details>}
  </>;
}
export function Clubhouse({data,club,profile,member,action,recordsOnly=false}:{data:Dashboard;club:Club;profile:Profile;member?:string;action:Action;recordsOnly?:boolean}){
  const [invite,setInvite]=useState<{id:string;url:string}|null>(null),[error,setError]=useState(""),[copyStatus,setCopyStatus]=useState("");
  const inviteEntry=data.invites.find(item=>item.id===invite?.id);
  const shareableInvite=invite&&!inviteEntry?.revoked_at&&!inviteEntry?.accepted_by&&!inviteEntry?.expired?invite:null;
  const selected=data.members.find(item=>item.id===member);
  if(member&&!selected)return <State title="Member unavailable"><p>This profile is not available in this club.</p><Link href="/club">Back to clubhouse</Link></State>;
  const records=member?data.records.filter(item=>item.athlete===member):data.records;
  return <>
    {!recordsOnly&&<Header kicker={member?"CLUB MEMBER":"PRIVATE ATHLETIC CLUB"} title={selected?.name??club.name} description={member?"Club-visible records and goals.":"The people putting in the work alongside you."}/>}
    {!recordsOnly&&!member&&<div className="members-grid">{data.members.map(item=><article className="card card-pad member-card" key={item.id}><div className="avatar">{item.initials||initials(item.name)}</div><h2><Link href={`/club/member/${item.id}`}>{item.name}</Link></h2><span className="tag">{item.role}</span>
      {club.role==="owner"&&item.id!==profile.id&&<Form key={item.role} label="Apply" submit={async d=>{
        const operation=value(d,"operation");
        if(operation==="remove"&&!confirm(`Remove ${item.name} from the club?`))return;
        if(operation==="transfer"&&!confirm(`Transfer ownership to ${item.name}? You’ll become a commissioner.`))return;
        await action("member",{athlete:item.id,operation});
      }}><label>Manage role<select name="operation" required defaultValue=""><option value="" disabled>Choose an action</option><option value="member" disabled={item.role==="member"}>Make member</option><option value="commissioner" disabled={item.role==="commissioner"}>Make commissioner</option><option value="transfer">Transfer ownership</option><option value="remove">Remove member</option></select></label></Form>}</article>)}</div>}
    <section className="card card-pad"><h2>Club records</h2>{records.length?<table className="results"><thead><tr><th>Benchmark</th><th>Holder</th><th>Result</th></tr></thead><tbody>{records.map((item,i)=><tr key={i}><td>{metricName(item.metric)}<small>{item.protocol}</small></td><td>{item.name}</td><td>{display(item,profile.units)}</td></tr>)}</tbody></table>:<Empty>No shared records yet.</Empty>}</section>
    {member&&<section className="card card-pad"><h2>Shared goals</h2>{data.goals.filter(g=>g.athlete===member&&g.visibility==="club").map(g=><div className="list-row" key={g.id}>{g.title}<strong>{formatNumber((g.progress??0)*100,1)}%</strong></div>)}<Link href="/progress" className="button">Compare training</Link></section>}
    {!recordsOnly&&!member&&club.role!=="member"&&<section className="card card-pad"><h2>Invitations</h2><p>Create a single-use link, then copy and share it with your guest. Links expire after seven days.</p>
      <Form label="Create invitation" submit={async d=>{const result=await action<{id:string;path:string}>("invite",{recipient:value(d,"recipient")||undefined});setCopyStatus("");setInvite({id:result.id,url:new URL(result.path,window.location.href).href});}}><label>Limit to email (optional)<input type="email" name="recipient"/></label></Form>
      {shareableInvite&&<><div className="invite-link"><label>Invitation link<input readOnly value={shareableInvite.url} onFocus={e=>e.currentTarget.select()}/></label><button className="button" onClick={async()=>{
        try{await navigator.clipboard.writeText(shareableInvite.url);setCopyStatus("Link copied.");}catch{setCopyStatus("Select the invitation link to copy it manually.");}
      }}>Copy link</button></div>{copyStatus&&<p role="status" className="meta">{copyStatus}</p>}</>}
      {data.invites.map(item=><div className="list-row" key={item.id}><div>{item.recipient??"Anyone with the link"}<small>{item.revoked_at?"Revoked":item.accepted_by?"Accepted":item.expired?"Expired":`Expires ${dayLabel(item.expires_at)}`}</small></div>{!item.revoked_at&&!item.accepted_by&&!item.expired&&<button className="button" onClick={()=>void action("revoke-invite",{id:item.id}).then(()=>setInvite(current=>current?.id===item.id?null:current)).catch(e=>setError(e.message))}>Revoke</button>}</div>)}
    </section>}{error&&<p role="alert" className="error">{error}</p>}
  </>;
}
const metricName=(metric:string)=>standards[metric as Metric]?.name??metric.replaceAll("-"," ");
function display(item:{metric:string;value:string},units:string){
  const metric=standards[item.metric as Metric];
  const n=Number(item.value);
  if(metric?.type==="time"||metric?.type==="duration")return formatTime(n);
  if(!metric||metric.type==="load")return `${formatNumber(fromGrams(n,units),1)} ${units==="metric"?"kg":"lb"}`;
  return `${formatNumber(n,1)}${metric.type==="distance"?" cm":""}`;
}
export function Progress({data,profile,action}:{data:Dashboard;profile:Profile;action:Action}){
  const [metric,setMetric]=useState<Metric>("bench-press"),[overlay,setOverlay]=useState(""),[range,setRange]=useState("90"),[mode,setMode]=useState(""),[goal,setGoal]=useState<Goal|null>(null);
  const [protocolOverride,setProtocolOverride]=useState("");
  const standard=standards[metric], direction=standard.direction;
  const protocolOptions=[standard.protocol,...(standard.type==="load"?["tested-v1"]:standard.protocol==="measured-outdoor-v1"?["measured-indoor-v1"]:[])];
  const protocol=protocolOptions.includes(protocolOverride)?protocolOverride:standard.protocol;
  const own=data.observations.filter(item=>item.athlete===profile.id&&item.metric===metric&&item.protocol===protocol);
  const cutoff=Date.parse(data.today)-Number(range)*86400000;
  const series=data.observations.filter(item=>item.metric===metric&&item.protocol===protocol&&(item.athlete===profile.id||item.athlete===overlay)&&(range==="all"||Date.parse(item.performed_at)>=cutoff)).sort((a,b)=>Date.parse(a.performed_at)-Date.parse(b.performed_at));
  const best=(items:Observation[])=>[...items].sort((a,b)=>direction*(Number(b.value)-Number(a.value)))[0];
  const last=own[0], ninety=best(own.filter(item=>Date.parse(item.performed_at)>=Date.parse(data.today)-90*86400000)), lifetime=best(own);
  const values=series.map(item=>Number(item.value)), dates=series.map(item=>Date.parse(item.performed_at));
  const px=(d:number)=>20+360*(d-Math.min(...dates))/(Math.max(...dates)-Math.min(...dates)||1);
  const py=(n:number)=>105-90*(n-Math.min(...values))/(Math.max(...values)-Math.min(...values)||1);
  const ownGoals=data.goals.filter(g=>g.athlete===profile.id);
  return <><Header kicker="THE LONG GAME" title="Progress" description="See what's changing, set a target, and compare like for like."/>
    <section className="card card-pad"><div className="section-line"><h2>Benchmark history</h2><button className="button button-primary" onClick={()=>setMode("test")}><Icon name="plus"/>Record a test</button></div>
    <div className="form-grid"><label>Benchmark<select value={metric} onChange={e=>{setMetric(e.target.value as Metric);setProtocolOverride("");}}>{Object.entries(standards).map(([id,s])=><option key={id} value={id}>{s.name}</option>)}</select></label>
    {protocolOptions.length>1&&<label>History protocol<select value={protocol} onChange={e=>setProtocolOverride(e.target.value)}>{protocolOptions.map(p=><option key={p} value={p}>{p==="tested-v1"?"Tested single":p==="measured-indoor-v1"?"Measured indoor":p}</option>)}</select></label>}
    <label>History range<select value={range} onChange={e=>setRange(e.target.value)}><option value="7">Week</option><option value="30">Month</option><option value="90">Quarter</option><option value="365">Year</option><option value="all">Lifetime</option></select></label>
    <label>Compare with a friend<select value={overlay} onChange={e=>setOverlay(e.target.value)}><option value="">Just me</option>{data.members.filter(m=>m.id!==profile.id).map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label></div>
    <div className="stat-grid mini">{[[ninety,"90-day best"],[lifetime,"All-time best"],[last,"Last result"]].map(([item,label])=><div className="stat" key={String(label)}><strong>{typeof item==="object"?display(item,profile.units):"—"}</strong><span>{String(label)}</span></div>)}</div>
    {series.length?<><svg className="progress-chart" viewBox="0 0 400 125" role="img" aria-label={`${standard.name} history. See results table for exact dates and values.`}><path d="M20 15v90h360" stroke="#d6ccba" fill="none"/>
     {[profile.id,overlay].filter(Boolean).map((id,i)=>{const points=series.filter(item=>item.athlete===id);return <g key={id} stroke={i?"#9b6c28":"#17664a"} fill={i?"#9b6c28":"#17664a"}><polyline points={points.map(item=>`${px(Date.parse(item.performed_at))},${py(Number(item.value))}`).join(" ")} fill="none" strokeWidth="2"/>{points.map(item=><circle key={item.id} cx={px(Date.parse(item.performed_at))} cy={py(Number(item.value))} r="3"/>)}</g>;})}</svg>
     <details><summary>Show results table</summary><table className="results"><thead><tr><th>Athlete</th><th>Date</th><th>Result</th></tr></thead><tbody>{[...series].reverse().map(item=><tr key={item.id}><td>{item.name}{item.visibility==="private"&&<small>Private</small>}</td><td>{item.workout?<Link href={`/train/session/${item.workout}`}>{dayLabel(item.performed_at,"LLL d, yyyy")}</Link>:dayLabel(item.performed_at,"LLL d, yyyy")}</td><td>{display(item,profile.units)}</td></tr>)}</tbody></table></details></>:<Empty>No comparable results in this period.</Empty>}</section>
    {mode==="test"&&<section className="card card-pad"><div className="section-line"><h2>Record a benchmark</h2><button className="icon-button" aria-label="Close benchmark form" onClick={()=>setMode("")}><Icon name="close"/></button></div>
    <Form label="Record benchmark" submit={async d=>{await action("test",{metric,value:Number(value(d,"result")),units:profile.units,date:value(d,"date"),visibility:value(d,"visibility"),mode:value(d,"protocol")});setMode("");}}>
       <p>Selected benchmark: <strong>{standard.name}</strong> · {standard.protocol}. {standard.type==="time"?"Enter measured elapsed seconds; don't extrapolate from another distance.":"Only enter a result measured under this movement standard."}</p>
       <label>Result ({standard.type==="time"||standard.type==="duration"?"seconds":standard.type==="distance"?"cm":standard.type==="reps"?"reps":profile.units==="metric"?"kg":"lb"})<input type="number" min=".01" step="any" name="result" required/></label>
       <label>Date<input type="date" name="date" defaultValue={data.today} max={data.today} required/></label>
       <label>Protocol<select name="protocol"><option value="standard">{standard.protocol}</option>{standard.type==="load"&&<option value="tested">Tested single</option>}{standard.protocol==="measured-outdoor-v1"&&<option value="indoor">Measured indoor</option>}</select></label>
       <Visibility sharing={profile.sharing}/></Form></section>}
    <section className="card card-pad"><div className="section-line"><h2>My goals</h2><button className="button button-primary" onClick={()=>{setGoal(null);setMode("goal");}}><Icon name="plus"/>Set a goal</button></div>
      {ownGoals.length?ownGoals.map(item=><div className="goal-row" key={item.id}><div><strong>{item.title}</strong><small>{metricName(item.metric)} · {item.archived?"Archived":item.horizon} · {item.visibility==="club"?"Club":"Private"}</small></div><progress value={item.progress??0} max={1}/><strong>{formatNumber((item.progress??0)*100,1)}%</strong><button className="button" onClick={()=>{setGoal(item);setMetric(item.metric as Metric);setMode("goal");}}>Edit</button></div>):<Empty>Set your first goal to track your progress.</Empty>}
    </section>
    {mode==="goal"&&<section className="card card-pad"><h2>{goal?"Revise goal":"Set a goal"}</h2><Form key={goal?.id??"new"} label="Save goal" submit={async d=>{await action("goal",{id:goal?.id,version:goal?.version,title:value(d,"title"),metric,units:profile.units,baseline:Number(value(d,"baseline")),target:Number(value(d,"target")),
        baseline_on:value(d,"baseline_on"),horizon:value(d,"horizon"),deadline:value(d,"deadline")||null,visibility:value(d,"visibility"),archived:d.has("archive")});setMode("");}}>
      <p>Benchmark: {standard.name} · {standard.type==="time"?"seconds":standard.type==="load"?profile.units==="metric"?"kg":"lb":standard.type==="distance"?"cm":standard.type}</p>
      <label>Goal title<input name="title" required defaultValue={goal?.title}/></label>
      <div className="form-grid"><label>Baseline<input name="baseline" type="number" min=".01" step="any" required defaultValue={goal?(standard.type==="load"?fromGrams(+goal.baseline,profile.units):goal.baseline):undefined}/></label>
      <label>Target<input name="target" type="number" min=".01" step="any" required defaultValue={goal?(standard.type==="load"?fromGrams(+goal.target,profile.units):goal.target):undefined}/></label>
      <label>Baseline date<input name="baseline_on" type="date" required defaultValue={goal?.baseline_on??data.today}/></label><label>Deadline (optional)<input name="deadline" type="date" defaultValue={goal?.deadline??""}/></label>
      <label>Horizon<select name="horizon" defaultValue={goal?.horizon??"season"}><option>season</option><option>annual</option><option>lifetime</option></select></label><Visibility sharing={goal?.visibility??profile.sharing}/></div>
      {goal&&<label className="checkline"><input name="archive" type="checkbox" defaultChecked={goal.archived}/>Archive goal</label>}</Form></section>}
  </>;
}
function Visibility({sharing}:{sharing:Profile["sharing"]}){return <label>Visibility<select name="visibility" defaultValue={sharing}><option value="club">Club-visible</option><option value="private">Only me</option></select></label>;}

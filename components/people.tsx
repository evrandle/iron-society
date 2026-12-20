"use client";
import { useCallback,useRef,useState } from "react";
import { DateTime } from "luxon";
import { api } from "@/lib/client";
import { formatTime,fromGrams } from "@/lib/domain";
import { benchmarkProtocols,standards,type Metric } from "@/lib/training";
import type { Action,Club,Dashboard,Goal,Observation,Profile,SmsSettings } from "@/lib/view";
import { dayLabel,Empty,Form,formatNumber,Header,Icon,initials,Link,State,value } from "./common";
import { LegalLinks } from "./legal";
const weekdays=["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
export function Settings({profile,club,action,onProfile,signOut,onLeave,onDelete,sms}:{profile:Profile;club?:Club;action?:Action;onProfile:()=>Promise<unknown>;signOut:()=>Promise<void>;onLeave?:()=>Promise<void>;onDelete?:()=>Promise<void>;sms?:SmsSettings|null}){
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
    {sms&&(sms.available||sms.phone)&&<WorkoutSms settings={sms} refresh={onProfile}/>}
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
function WorkoutSms({settings,refresh}:{settings:SmsSettings;refresh:()=>Promise<unknown>}){
  const [challenge,setChallenge]=useState("");
  return <section className="card card-pad"><h2>Log workouts by text</h2>
    {settings.available?<p>Verify your number, then text your results to <a href={`sms:${settings.to}`}>{settings.to}</a>, for example: <strong>bench 185x5x3</strong>.</p>:<p>Workout texting is temporarily unavailable.</p>}
    <p className="meta">Texts log workouts for your most recently joined club. Finished logs use your default workout visibility. Twilio delivers texts and OpenAI parses workout notes.</p>
    <p className="meta">By selecting Send verification text, you agree to receive verification codes and replies to workouts you log by text from Iron Society. Message frequency varies. Msg &amp; data rates may apply. Reply HELP for help or STOP to cancel. <LegalLinks/></p>
    {settings.phone?<><p>Verified number: {settings.phone}</p>
      <Form label="Remove phone number" submit={async()=>{await api("sms-remove",undefined,{});setChallenge("");await refresh();}}/>
    </>:challenge?<Form key="verify" label="Verify phone number" submit={async d=>{
      await api("sms-verify",undefined,{challenge,code:value(d,"code")});setChallenge("");await refresh();
    }}>
      <label>Verification code<input ref={focusSmsCode} name="code" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}"/></label>
      {settings.sandbox&&<p className="meta">The demo verification code is in the server log.</p>}
      <button type="button" className="button" onClick={()=>setChallenge("")}>Use another number or resend</button>
    </Form>:<Form key="request" label="Send verification text" submit={async d=>{
      const result=await api<{challenge:string}>("sms-request",undefined,{phone:value(d,"phone")});setChallenge(result.challenge);
    }}><label>Phone number<input name="phone" type="tel" autoComplete="tel" required maxLength={16} placeholder="+12025550123"/></label></Form>}
  </section>;
}
const focusSmsCode=(input:HTMLInputElement|null)=>input?.focus();
export function Clubhouse({data,club,profile,member,action,recordsOnly=false}:{data:Dashboard;club:Club;profile:Profile;member?:string;action:Action;recordsOnly?:boolean}){
  const [invite,setInvite]=useState<{id:string;url:string;delivery?:"sent"|"failed"}|null>(null),[error,setError]=useState(""),[copyStatus,setCopyStatus]=useState("");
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
      <Form label="Create invitation" submit={async d=>{const result=await action<{id:string;path:string;delivery?:"sent"|"failed"}>("invite",{recipient:value(d,"recipient")||undefined});setCopyStatus("");setInvite({id:result.id,url:new URL(result.path,window.location.href).href,delivery:result.delivery});}}><label>Limit to email (optional)<input type="email" name="recipient"/></label></Form>
      {shareableInvite?.delivery&&<p role="status" className="meta">{shareableInvite.delivery==="sent"?"Invitation email sent.":"Email delivery could not be confirmed. You can copy and share the link."}</p>}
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
function BenchmarkSelect({metric,onChange}:{metric:Metric;onChange:(metric:Metric)=>void}){
  return <label>Benchmark<select value={metric} onChange={e=>onChange(e.target.value as Metric)}>{Object.entries(standards).map(([id,s])=><option key={id} value={id}>{s.name}</option>)}</select></label>;
}
function benchmarkUnit(metric:Metric,units:Profile["units"]){
  const type=standards[metric].type;
  return type==="time"||type==="duration"?"seconds":type==="distance"?"cm":type==="reps"?"reps":units==="metric"?"kg":"lb";
}
function HistoryChart({series,profile,friend,zone,metric}:{series:Observation[];profile:Profile;friend?:{id:string;name:string};zone:string;metric:Metric}){
  const points=series.map(item=>({...item,day:Date.parse(DateTime.fromISO(item.performed_at,{zone}).toISODate()!),result:Number(item.value)}));
  const dates=points.map(item=>item.day),values=points.map(item=>item.result);
  const first=Math.min(...dates),last=Math.max(...dates),min=Math.min(...values),max=Math.max(...values),singleDay=first===last;
  const x=(day:number)=>singleDay?50:100*(day-first)/(last-first);
  const y=(result:number)=>min===max?50:100*(max-result)/(max-min);
  const ticks=min===max?[min]:[max,min],days=singleDay?[first]:[first,last];
  const athletes=[{id:profile.id,name:"You"},...(friend?[friend]:[])].map((athlete,i)=>{
    const results=points.filter(item=>item.athlete===athlete.id);
    return {...athlete,results,trend:results.some(item=>item.day!==results[0].day),style:i?"chart-friend":"chart-own"};
  });
  return <figure className="history-chart">
    <div className={`history-plot${singleDay?" history-single-day":""}`} role="img" aria-label={`${standards[metric].name} history. See results table for exact dates and values.`}>
      <div className="history-scale">{ticks.map(n=><span key={n} style={{top:`${y(n)}%`}}>{display({metric,value:String(n)},profile.units)}</span>)}</div>
      <div className="history-drawing">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {ticks.map(n=><line key={n} x1="0" x2="100" y1={y(n)} y2={y(n)} stroke="#d6ccba" vectorEffect="non-scaling-stroke"/>)}
          {athletes.filter(athlete=>athlete.trend).map(({id,results,style})=><polyline key={id} className={style} points={results.map(item=>`${x(item.day)},${y(item.result)}`).join(" ")} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke"/>)}
        </svg>
        {athletes.flatMap(({results,style})=>results.map(item=><i key={item.id} className={`chart-point ${style}`} style={{left:`${x(item.day)}%`,top:`${y(item.result)}%`}} aria-hidden="true"/>))}
      </div>
      <div className="history-dates">{days.map(day=><span key={day}>{DateTime.fromMillis(day,{zone:"utc"}).toFormat("LLL d, yy")}</span>)}</div>
    </div>
    <figcaption>{athletes.map(({id,name,results,style,trend})=><span key={id}><i className={`${style}${trend?" chart-key-line":" chart-key-point"}`} aria-hidden/>{name}{!results.length?" · No results in this period":results.length===1?" · 1 result":""}</span>)}</figcaption>
  </figure>;
}
export function Progress({data,profile,action,zone}:{data:Dashboard;profile:Profile;action:Action;zone:string}){
  const [metric,setMetric]=useState<Metric>("bench-press"),[protocol,setProtocol]=useState(standards["bench-press"].protocol as string),[overlay,setOverlay]=useState(""),[range,setRange]=useState("90");
  const [editor,setEditor]=useState<{kind:"test"|"goal";metric:Metric;goal?:Goal}|null>(null),[notice,setNotice]=useState("");
  const trigger=useRef<HTMLButtonElement|null>(null);
  function open(button:HTMLButtonElement,kind:"test"|"goal",goal?:Goal){
    trigger.current=button;setNotice("");setEditor({kind,metric:goal?goal.metric as Metric:metric,goal});
  }
  function close(){setEditor(null);trigger.current?.focus();}
  const heading=useCallback((node:HTMLHeadingElement|null)=>{node?.focus();},[]);
  function selectBenchmark(next:Metric,nextProtocol:string=standards[next].protocol){setMetric(next);setProtocol(nextProtocol);}
  const standard=standards[metric], direction=standard.direction;
  const friend=data.members.find(member=>member.id===overlay);
  const comparable=data.observations.filter(item=>item.metric===metric&&item.protocol===protocol);
  const own=comparable.filter(item=>item.athlete===profile.id);
  const today=DateTime.fromISO(data.today,{zone});
  const cutoff=(days:number)=>today.minus({days:days-1});
  const series=comparable.filter(item=>(item.athlete===profile.id||item.athlete===friend?.id)&&(range==="all"||Date.parse(item.performed_at)>=cutoff(Number(range)).toMillis())).sort((a,b)=>Date.parse(a.performed_at)-Date.parse(b.performed_at));
  const best=(items:Observation[])=>[...items].sort((a,b)=>direction*(Number(b.value)-Number(a.value)))[0];
  const last=own[0], ninety=best(own.filter(item=>Date.parse(item.performed_at)>=cutoff(90).toMillis())), lifetime=best(own);
  const ownGoals=data.goals.filter(g=>g.athlete===profile.id);
  const goal=editor?.goal;
  return <><Header kicker="THE LONG GAME" title="Progress" description="See what's changing, set a target, and compare like for like."/>
    {notice&&<p className="progress-notice" role="status">{notice}</p>}
    <section className="card card-pad"><div className="section-line"><h2>Benchmark history</h2><button className="button button-primary" onClick={e=>open(e.currentTarget,"test")}><Icon name="plus"/>Record a test</button></div>
    {editor?.kind==="test"&&<section className="progress-editor" aria-label="Benchmark entry"><div className="section-line"><h3 tabIndex={-1} ref={heading}>Record a benchmark</h3><button className="icon-button" aria-label="Close benchmark form" onClick={close}><Icon name="close"/></button></div>
    <Form label="Record benchmark" submit={async d=>{
      const option=benchmarkProtocols(editor.metric).find(item=>item.mode===value(d,"protocol"))!;
      const date=value(d,"date");
      await action("test",{metric:editor.metric,value:Number(value(d,"result")),units:profile.units,date,visibility:value(d,"visibility"),mode:option.mode});
      selectBenchmark(editor.metric,option.id);
      if(range!=="all"&&date<cutoff(Number(range)).toISODate()!)setRange("all");
      setNotice("Benchmark recorded.");close();
    }}>
      <BenchmarkSelect metric={editor.metric} onChange={next=>setEditor({...editor,metric:next})}/>
      <p>{standards[editor.metric].type==="time"?"Enter measured elapsed seconds; don’t extrapolate from another distance.":"Only enter a result measured under this movement standard."}</p>
      <div className="form-grid">
        <label key={`result:${editor.metric}`}>Result ({benchmarkUnit(editor.metric,profile.units)})<input type="number" min={editor.metric==="sit-and-reach"?-1000:.01} max="1000000" step="any" name="result" required/></label>
        <label>Date<input type="date" name="date" defaultValue={data.today} max={data.today} required/></label>
        <label key={`protocol:${editor.metric}`}>Protocol<select name="protocol">{benchmarkProtocols(editor.metric).map(option=><option key={option.mode} value={option.mode}>{option.label}</option>)}</select></label>
        <Visibility sharing={profile.sharing}/>
      </div>
    </Form></section>}
    <div className="form-grid progress-filters"><BenchmarkSelect metric={metric} onChange={selectBenchmark}/>
    <label>History protocol<select value={protocol} onChange={e=>setProtocol(e.target.value)}>{benchmarkProtocols(metric).map(option=><option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
    <label>History range<select value={range} onChange={e=>setRange(e.target.value)}><option value="7">Week</option><option value="30">Month</option><option value="90">Quarter</option><option value="365">Year</option><option value="all">Lifetime</option></select></label>
    <label>Compare with a friend<select value={friend?.id??""} onChange={e=>setOverlay(e.target.value)}><option value="">Just me</option>{data.members.filter(m=>m.id!==profile.id).map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label></div>
    <div className="stat-grid mini">{[[ninety,"90-day best"],[lifetime,"All-time best"],[last,"Last result"]].map(([item,label])=><div className="stat" key={String(label)}><strong>{typeof item==="object"?display(item,profile.units):"—"}</strong><span>{String(label)}</span></div>)}</div>
    {series.length?<><HistoryChart series={series} profile={profile} friend={friend} zone={zone} metric={metric}/>
     <details><summary>Show results table</summary><table className="results history-results"><thead><tr><th>Athlete</th><th>Date</th><th>Result</th></tr></thead><tbody>{[...series].reverse().map(item=>{
       const date=DateTime.fromISO(item.performed_at,{zone}).toFormat("LLL d, yyyy");
       return <tr key={item.id}><td>{item.name}{item.visibility==="private"&&<small>Private</small>}</td><td>{item.workout?<Link href={`/train/session/${item.workout}`}>{date}</Link>:date}</td><td>{display(item,profile.units)}</td></tr>;
     })}</tbody></table></details></>:<Empty>No comparable results in this period. Try a different range or protocol, or record a test.</Empty>}</section>
    <section className="card card-pad"><div className="section-line"><h2>My goals</h2><button className="button button-primary" onClick={e=>open(e.currentTarget,"goal")}><Icon name="plus"/>Set a goal</button></div>
    {editor?.kind==="goal"&&<section className="progress-editor" key={goal?.id??"new"} aria-label="Goal editor"><div className="section-line"><h3 tabIndex={-1} ref={heading}>{goal?"Revise goal":"New goal"}</h3><button className="icon-button" aria-label="Close goal form" onClick={close}><Icon name="close"/></button></div>
    <Form label="Save goal" submit={async d=>{await action("goal",{id:goal?.id,version:goal?.version,title:value(d,"title"),metric:editor.metric,units:profile.units,baseline:Number(value(d,"baseline")),target:Number(value(d,"target")),
        baseline_on:value(d,"baseline_on"),horizon:value(d,"horizon"),deadline:value(d,"deadline")||null,visibility:value(d,"visibility"),archived:d.has("archive")});setNotice("Goal saved.");close();}}>
      {goal?<p>Benchmark: <strong>{metricName(goal.metric)}</strong> · {benchmarkProtocols(editor.metric)[0].label}</p>:<><BenchmarkSelect metric={editor.metric} onChange={next=>setEditor({...editor,metric:next})}/><p>Tracks {benchmarkProtocols(editor.metric)[0].label.toLowerCase()} results.</p></>}
      <label>Goal title<input name="title" required maxLength={100} defaultValue={goal?.title}/></label>
      <div className="form-grid">
      <label key={`baseline-${editor.metric}`}>Baseline ({benchmarkUnit(editor.metric,profile.units)})<input name="baseline" type="number" min=".01" max="1000000" step="any" required defaultValue={goal?(standards[editor.metric].type==="load"?fromGrams(+goal.baseline,profile.units):Number(goal.baseline)):undefined}/></label>
      <label key={`target-${editor.metric}`}>Target ({benchmarkUnit(editor.metric,profile.units)})<input name="target" type="number" min=".01" max="1000000" step="any" required defaultValue={goal?(standards[editor.metric].type==="load"?fromGrams(+goal.target,profile.units):Number(goal.target)):undefined}/></label>
      <label>Baseline date<input name="baseline_on" type="date" required defaultValue={goal?.baseline_on??data.today}/></label><label>Deadline (optional)<input name="deadline" type="date" defaultValue={goal?.deadline??""}/></label>
      <label>Horizon<select name="horizon" defaultValue={goal?.horizon??"season"}><option>season</option><option>annual</option><option>lifetime</option></select></label><Visibility sharing={goal?.visibility??profile.sharing}/></div>
      {goal&&<label className="checkline"><input name="archive" type="checkbox" defaultChecked={goal.archived}/>Archive goal</label>}</Form></section>}
      {ownGoals.length?ownGoals.map(item=><div className="goal-row" key={item.id}><div><strong>{item.title}</strong><small>{metricName(item.metric)} · {item.archived?"Archived":item.horizon} · {item.visibility==="club"?"Club":"Private"}</small><small>Baseline {display({metric:item.metric,value:item.baseline},profile.units)} · Target {display({metric:item.metric,value:item.target},profile.units)}</small></div><div className="goal-meter">{item.current===null?<small>No result since baseline</small>:<><progress aria-label={`Progress toward ${item.title}`} value={item.progress} max={1}/><strong>{formatNumber(item.progress*100,1)}%</strong></>}</div><button className="button" aria-label={`Edit ${item.title}`} onClick={e=>open(e.currentTarget,"goal",item)}>Edit</button></div>):<Empty>Set your first goal to track your progress.</Empty>}
    </section>
  </>;
}
function Visibility({sharing}:{sharing:Profile["sharing"]}){return <label>Visibility<select name="visibility" defaultValue={sharing}><option value="club">Club-visible</option><option value="private">Only me</option></select></label>;}

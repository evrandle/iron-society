"use client";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { DateTime } from "luxon";
import { api } from "@/lib/client";
import { anchors, defaultAnchors, weights } from "@/lib/competition";
import type { CompetitionView } from "@/lib/server/competition";
import { standards } from "@/lib/training";
import type { Action, Club, Dashboard, Profile } from "@/lib/view";
import { dayLabel, Empty, Form, formatNumber, Header, State, value } from "./common";
import { Clubhouse } from "./people";
import { Traditions } from "./traditions";

type Card=CompetitionView["personal"];
type Season=NonNullable<CompetitionView["season"]>;
const percent=(n:number|null)=>n===null?"N/A":`${formatNumber(n,1)}%`;
const labels={improvement:"Improvement",adherence:"Adherence",goals:"Goals",absolute:"Performance",challenges:"Challenges"};
const ring=(i:number,r:number)=>[100+r*Math.sin(2*Math.PI*i/7),100-r*Math.cos(2*Math.PI*i/7)];
const polygon=(values:number[])=>values.map((n,i)=>ring(i,n*.77).join(",")).join(" ");

function PlayerCard({card,name,initials,privateView,history,summary}:{card:Card;name:string;initials:string;privateView:boolean;history?:CompetitionView["cards"][number]["history"];summary?:CompetitionView["cards"][number]}){
  return <section className="card card-pad">
    <div className="competition-card-head"><div className="avatar">{initials}</div><div><span className="eyebrow">{privateView?"PERSONAL · MAY INCLUDE PRIVATE RESULTS":"CLUB CARD · SHARED RESULTS ONLY"}</span><h2>{name}</h2><p>{card.archetype??"Not yet rated"}{card.complete?"":` · Provisional · ${card.coverage}/7 attributes`}</p></div><div className="ovr"><strong>{card.ovr??"—"}</strong><span>OVR</span></div></div>
    {summary&&<p className="meta">Club rank {summary.rank??"—"} · Season change {summary.seasonDelta===null?"N/A":summary.seasonDelta>=0?`+${summary.seasonDelta}`:summary.seasonDelta} · Eight-week consistency {percent(summary.consistency.percent)}{summary.badge&&` · ${summary.badge}`}</p>}
    <div className="competition-split">
      <svg className="rating-radar" viewBox="0 0 200 200" role="img" aria-label="Attribute radar; see the table for exact scores">
        {[25,50,75,100].map(n=><polygon key={n} points={polygon(Array(7).fill(n))} fill="none" stroke="var(--line)"/>)}
        {anchors.map((anchor,i)=>{const [x,y]=ring(i,77);const [tx,ty]=ring(i,91);return <g key={anchor.metric}><path d={`M100 100L${x} ${y}`} stroke="var(--line)"/><text x={tx} y={ty} textAnchor="middle" dominantBaseline="middle" fill="var(--forest)" fontSize="10">{i+1}</text></g>;})}
        {card.coverage>0&&<polygon points={polygon(card.attributes.map(a=>a.score??0))} fill="#af854149" stroke="var(--forest)" strokeWidth="2"/>}
      </svg>
      <table className="results"><thead><tr><th>Attribute</th><th>Result</th><th>Score</th></tr></thead><tbody>{card.attributes.map((a,i)=><tr key={a.metric}><td>{i+1}. {a.label}</td><td>{a.value===null?"—":`${formatNumber(a.value,2)} ${a.unit}`}</td><td>{a.score===null?"—":formatNumber(a.score,1)}</td></tr>)}</tbody></table>
    </div>
    {card.next.length>0&&<details><summary>Benchmark changes to the next OVR point</summary><ul>{card.next.map(item=><li key={item.label}>{item.label}: {formatNumber(item.target,2)} {item.unit}</li>)}</ul></details>}
    {history&&<details><summary>Rating history</summary><table className="results"><thead><tr><th>Week of</th><th>OVR</th><th>Coverage</th></tr></thead><tbody>{history.map(item=><tr key={item.date}><td>{dayLabel(item.date,"LLL d, yyyy")}</td><td>{item.ovr??"—"}</td><td>{item.coverage}/7</td></tr>)}</tbody></table></details>}
    <p className="meta">90-day window. Scores use club game anchors, not population norms or training recommendations. Only complete club cards are ranked.</p>
  </section>;
}

function RulesForm({season,today,save}:{season?:Season;today:string;save:(input:object)=>Promise<void>}){
  const start=DateTime.fromISO(today).startOf("week").plus({weeks:1}).toISODate()!;
  const [starts,setStarts]=useState(season?.starts??start);
  return <Form label="Save draft rules" submit={d=>save({id:season?.id,name:value(d,"name"),starts,rules:{
    target:Number(value(d,"target")),tests:d.getAll("tests"),
    events:value(d,"events").split("\n").filter(line=>line.trim()).map(line=>{const i=line.indexOf("|");return {due:line.slice(0,i).trim(),name:line.slice(i+1).trim()};}),
    anchors:defaultAnchors.map(a=>({...a,zero:Number(value(d,`zero-${a.metric}`)),hundred:Number(value(d,`hundred-${a.metric}`)),protocol:value(d,`protocol-${a.metric}`)})),
  }})}>
    <div className="form-grid"><label>Season name<input name="name" required defaultValue={season?.name}/></label>
      <label>Starting Monday<input type="date" required value={starts} onChange={e=>setStarts(e.target.value)}/></label>
      <label>Target test improvement (%)<input type="number" name="target" min=".01" max="100" step="any" required defaultValue={season?.rules.target??10}/></label></div>
    <fieldset><legend>Common tests</legend>{anchors.map(a=><label className="checkline" key={a.metric}><input type="checkbox" name="tests" value={a.metric} defaultChecked={season?season.rules.tests.includes(a.metric):a.metric==="bench-press"}/>{standards[a.metric].name}</label>)}</fieldset>
    <label>Challenges (one YYYY-MM-DD | Name per line)<textarea name="events" required defaultValue={season?.rules.events.map(e=>`${e.due} | ${e.name}`).join("\n")??`${start} | Opening challenge`}/></label>
    <details><summary>Review or edit game anchors and protocols</summary>{anchors.map(a=>{
      const rule=season?.rules.anchors.find(r=>r.metric===a.metric)??defaultAnchors.find(r=>r.metric===a.metric)!;
      const standard=standards[a.metric];
      return <fieldset key={a.metric}><legend>{a.label} ({a.unit})</legend><div className="form-grid">
        <label>Zero points<input type="number" step="any" required name={`zero-${a.metric}`} defaultValue={rule.zero}/></label>
        <label>100 points<input type="number" step="any" required name={`hundred-${a.metric}`} defaultValue={rule.hundred}/></label>
        <label>Protocol<select name={`protocol-${a.metric}`} defaultValue={rule.protocol}><option>{standard.protocol}</option>{standard.type==="load"&&<option>tested-v1</option>}{standard.protocol==="measured-outdoor-v1"&&<option>measured-indoor-v1</option>}</select></label>
      </div></fieldset>;
    })}</details>
  </Form>;
}

function Championship({data,manager,pick,reload}:{data:CompetitionView;manager:boolean;pick:(id:string)=>void;reload:()=>Promise<void>}){
  const {season:s,mine}=data;
  const [draft,setDraft]=useState(false),[error,setError]=useState("");
  const clubId=useCompetitionClub();
  const change=async(operation:string,fields:object={})=>{
    await api("season-action",clubId,{id:s!.id,operation,...fields});await reload();
  };
  const quick=(operation:string,fields?:object)=>{setError("");void change(operation,fields).catch(e=>setError(e.message));};
  const active=s&&["locked","review","final"].includes(s.state);
  return <>
    <section className="card card-pad"><div className="section-line"><div><span className="eyebrow">TWELVE WEEKS · FIVE CATEGORIES</span><h2>Season standings</h2></div>{manager&&<button className="button" onClick={()=>setDraft(!draft)}>{draft?"Close draft form":"Draft a season"}</button>}</div>
      {data.seasons.length>0&&<label>Season<select value={s?.id} onChange={e=>pick(e.target.value)}>{data.seasons.map(season=><option value={season.id} key={season.id}>{season.name} · {season.state}</option>)}</select></label>}
      {!s?<Empty>No season has been published for this club.</Empty>:<><div className="section-line"><div><h3>{s.name}</h3><p className="meta">{dayLabel(s.starts,"LLL d, yyyy")} through {dayLabel(DateTime.fromISO(s.ends).minus({days:1}).toISODate()!,"LLL d, yyyy")} · {s.rules.version}</p></div><span className="tag">{s.state==="final"?`Final · revision ${s.revision}`:s.state}</span></div>
        {active&&(data.board.length?<div className="season-board">{data.board.map(row=><details className="standing-row" key={row.athlete}>
          <summary><span className="standing-rank">{row.rank===null?"—":`#${row.rank}`}</span><span><strong>{row.name}</strong><small>{row.exhibition?"Exhibition":row.provisional?"Provisional":s.state==="final"&&row.rank===1?"Champion":row.movement?`${row.movement>0?"+":""}${row.movement} rank movement`:"Ranked"}</small></span><strong>{row.score===null?"—":row.score.toFixed(1)}<small>points</small></strong></summary>
          <table className="results"><thead><tr><th>Component</th><th>Weight</th><th>Score</th></tr></thead><tbody>{(Object.keys(weights) as (keyof typeof weights)[]).map(key=><tr key={key}><td>{labels[key]}</td><td>{weights[key]}%</td><td>{percent(row.scores[key])}</td></tr>)}</tbody></table><p className="meta">Committed sessions: {row.attendance.completed} / {row.attendance.eligible}</p>
        </details>)}</div>:<Empty>No publishable standings yet.</Empty>)}
        <details><summary>View scoring rules</summary><p>Improvement 35% · Adherence 25% · Goals 20% · Absolute performance 10% · Challenges 10%.</p><p>Common tests: {s.rules.tests.map(m=>standards[m].name).join(", ")}. Target gain: {s.rules.target}%. Without a pre-season result, week one establishes your baseline for that test.</p><ul>{s.rules.events.map(e=><li key={e.name}>{e.name} · {e.due}</li>)}</ul><p>Only club-shared results contribute. Future obligations do not lower live scores. Final snapshots are subject to privacy removals.</p></details>
        {data.revisions.length>1&&<p className="meta">{data.revisions.length} audited revisions.</p>}
      </>}
      {error&&<p className="error" role="alert">{error}</p>}
    </section>
    {draft&&<section className="card card-pad"><h2>Draft a season</h2><RulesForm today={data.today} save={async input=>{const saved=await api<{id:string}>("season",clubId,input);setDraft(false);pick(saved.id);}}/></section>}
    {s&&manager&&s.state==="draft"&&<section className="card card-pad"><h2>Manage draft</h2><RulesForm key={s.id} season={s} today={data.today} save={async input=>{await api("season",clubId,input);await reload();}}/><button className="button" onClick={()=>quick("open")}>Open enrollment and freeze rules</button></section>}
    {s&&["open","locked"].includes(s.state)&&data.today<s.ends&&(!mine||s.state==="open"&&!mine.withdrawn)&&<section className="card card-pad"><h2>{mine?"Update commitments":"Enroll in this season"}</h2>
      {data.ownGoals.length?<Form label={mine?"Update enrollment":s.state==="locked"||data.today>=s.starts?"Enroll in exhibition":"Enroll"} submit={d=>change("enroll",{goals:d.getAll("goals"),weeks:d.getAll("weeks")})}>
        <p>By enrolling, you accept the published common tests and commit to the goals and weeks you choose.</p>
        <fieldset><legend>Club-visible goals</legend>{data.ownGoals.map(g=><label key={g.id} className="checkline"><input type="checkbox" name="goals" value={g.id} defaultChecked={mine?.goals.includes(g.id)}/>{g.title}</label>)}</fieldset>
        <fieldset><legend>Committed weeks</legend><div className="form-grid">{Array.from({length:12},(_,i)=>DateTime.fromISO(s.starts).plus({weeks:i}).toISODate()!).map(week=><label className="checkline" key={week}><input type="checkbox" name="weeks" value={week} defaultChecked={mine?.weeks.includes(week)??true}/>{dayLabel(week,"LLL d")}</label>)}</div></fieldset>
      </Form>:<Empty>Create a club-visible numeric goal in Progress before enrolling.</Empty>}
    </section>}
    {s&&((mine&&!mine.withdrawn)||(manager&&s.state!=="draft"))&&<section className="card card-pad"><h2>Season actions</h2>
      <div className="season-actions">
        {mine&&!mine.withdrawn&&<button className="button" onClick={()=>{if(confirm("Withdraw from this season? Your row will no longer appear."))quick("withdraw");}}>Withdraw</button>}
        {manager&&s.state==="open"&&<button className="button" onClick={()=>quick("lock")}>Lock commitments</button>}
        {manager&&s.state==="locked"&&data.today>=s.ends&&<button className="button" onClick={()=>quick("review")}>Start 72-hour review</button>}
        {manager&&s.state==="review"&&<button className="button" onClick={()=>quick("finalize")}>Finalize awards</button>}
      </div>
      {manager&&data.exemptions.length>0&&<details><summary>Recovery exemptions</summary><Form label="Update exemption" submit={d=>change("exempt",{occurrence:value(d,"occurrence"),on:value(d,"change")==="grant"})}>
        <label>Committed session<select name="occurrence">{data.exemptions.map(e=><option key={e.id} value={e.id}>{e.athlete} · {e.due}{e.exempt?" · exempt":""}</option>)}</select></label>
        <label>Action<select name="change"><option value="grant">Grant exemption</option><option value="remove">Remove exemption</option></select></label>
      </Form></details>}
      {manager&&active&&data.board.length>0&&s.rules.events.some(e=>e.due<=data.today)&&<details><summary>Record a challenge result</summary><Form label="Save score" submit={d=>change("event",{athlete:value(d,"athlete"),event:value(d,"event"),score:Number(value(d,"score")),reason:value(d,"reason")||undefined})}>
        <div className="form-grid"><label>Athlete<select name="athlete">{data.board.map(row=><option value={row.athlete} key={row.athlete}>{row.name}</option>)}</select></label>
        <label>Challenge<select name="event">{s.rules.events.filter(e=>e.due<=data.today).map(e=><option key={e.name}>{e.name}</option>)}</select></label>
        <label>Earned percentage<input type="number" name="score" min="0" max="100" step="any" required/></label>
        {s.state==="final"&&<label>Correction reason<input name="reason" required/></label>}</div>
      </Form></details>}
      {manager&&s.state==="final"&&<details><summary>Publish a revised snapshot</summary><Form label="Publish revision" submit={d=>change("revise",{reason:value(d,"reason")})}><label>Correction reason<input name="reason" required/></label></Form></details>}
    </section>}
  </>;
}

const CompetitionClub=createContext("");
const useCompetitionClub=()=>useContext(CompetitionClub);

export function Competition({club,data,profile,action}:{club:Club;data:Dashboard;profile:Profile;action:Action}){
  const [tab,setTab]=useState("standings"),[season,setSeason]=useState(""),[viewer,setViewer]=useState(profile.id);
  const [model,setModel]=useState<CompetitionView|null>(null),[error,setError]=useState("");
  const fetchModel=useCallback(()=>api<CompetitionView>("competition",club.id,undefined,season?{season}:undefined),[club.id,season]);
  const reload=useCallback(async()=>{setModel(await fetchModel());setError("");},[fetchModel]);
  useEffect(()=>{
    let active=true;
    void fetchModel().then(result=>{if(active){setModel(result);setError("");}}).catch(e=>{if(active)setError(e.message);});
    return()=>{active=false;};
  },[fetchModel,data]);
  const card=model?.cards.find(c=>c.id===viewer);
  return <CompetitionClub.Provider value={club.id}><Header kicker="THE FIELDHOUSE" title="Compete" description="Measure progress, show up for your commitments, and play the long game."/>
    <div className="competition-tabs" aria-label="Competition views">{[["standings","Standings"],["cards","Player cards"],["records","Club records"],["traditions","Traditions"]].map(([id,label])=><button key={id} className={`button ${tab===id?"button-primary":""}`} aria-pressed={tab===id} onClick={()=>setTab(id)}>{label}</button>)}</div>
    {tab==="records"?<Clubhouse data={data} profile={profile} club={club} action={action} recordsOnly/>:
     tab==="traditions"?<Traditions club={club} data={data} profile={profile}/>:
     error?<State title="Competition unavailable"><p>{error}</p><button className="button" onClick={()=>void reload().catch(e=>setError(e.message))}>Retry</button></State>:
     !model?<State title="Opening competition…"/>:
     tab==="standings"?<Championship key={model.season?.id} data={model} manager={club.role!=="member"} pick={setSeason} reload={reload}/>:
     <><section className="card card-pad"><label>Player card<select value={viewer} onChange={e=>setViewer(e.target.value)}>
       {model.cards.map(c=><option value={c.id} key={c.id}>{c.name}{c.rank!==null?` · #${c.rank}`:" · Provisional"}</option>)}<option value="personal">My personal card (may include private results)</option>
     </select></label></section>
     {viewer==="personal"?<PlayerCard card={model.personal} name={profile.name} initials={profile.initials} privateView/>:card&&<PlayerCard card={card} name={card.name} initials={card.initials} privateView={false} history={card.history} summary={card}/>}</>}
  </CompetitionClub.Provider>;
}

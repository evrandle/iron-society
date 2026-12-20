"use client";
import { useCallback,useEffect,useState } from "react";
import { flushSync } from "react-dom";
import { DateTime } from "luxon";
import { api } from "@/lib/client";
import type { TraditionsView } from "@/lib/server/traditions";
import { standards } from "@/lib/training";
import { roundRobin,standardCombine } from "@/lib/traditions";
import type { Club,Dashboard,Profile } from "@/lib/view";
import { dayLabel,Empty,Form,formatNumber,Link,State,value } from "./common";
import { AnnualRecap,DownloadCard,PhotoVault } from "./club-history";

type Event=TraditionsView["events"][number];
const scope=(e:Event)=>e.rules.kind==="combine"?"Weekend combine":e.rules.kind==="matchups"?"Weekly matchups":"Challenge";
const amount=(n:number)=>formatNumber(n,2);

function NewEvent({data,club,create}:{data:TraditionsView;club:Club;create:(input:object)=>Promise<unknown>}){
  const [kind,setKind]=useState("distance");
  const [format,setFormat]=useState("cooperative");
  const [metric,setMetric]=useState<keyof typeof standards>("bench-press");
  return <details className="card card-pad"><summary>Organize a challenge or event</summary><Form label="Publish rules" submit={d=>{
    const participants=d.getAll("athletes");
    const starts=value(d,"start");
    const start=DateTime.fromISO(starts);
    const common={name:value(d,"name"),starts};
    if(kind==="matchups")return create({...common,ends:start.plus({weeks:roundRobin(participants.map(String)).length}).minus({days:1}).toISODate(),rules:{kind,participants}});
    if(kind==="combine")return create({...common,ends:start.plus({days:1}).toISODate(),rules:{kind,participants,judges:d.getAll("judges"),
      alternatives:d.has("alternatives"),disciplines:standardCombine.map(([name,protocol,direction],i)=>({
        name,protocol,direction,day:i<5?0:1,heat:`${9+Math.floor((i%5)/2)}:${i%5%2?"30":"00"}`.padStart(5,"0"),rest:15,attempts:3,
      }))}});
    const target=Number(value(d,"target")),protocol=standards[metric].protocol;
    const measure=kind==="distance"?{mode:kind,miles:target,from:value(d,"from")||undefined,to:value(d,"to")||undefined,
      milestones:value(d,"milestones").split(",").filter(Boolean).map(Number)}:
      kind==="conditions"?{mode:kind,conditions:[{metric,protocol,target}]}:
      kind==="checklist"?{mode:kind,items:value(d,"items").split("\n").map(s=>s.trim()).filter(Boolean)}:
      kind==="adherence"?{mode:kind,target}:{mode:kind,metric,protocol,target};
    return create({...common,ends:value(d,"end"),rules:{kind:"challenge",format,participants,measure,bounty:value(d,"bounty")||undefined,
      teams:format==="team"?value(d,"teams").split(",").map(name=>name.trim()).filter(Boolean):undefined}});
  }}>
    <div className="form-grid"><label>Event name<input name="name" required maxLength={100}/></label>
      <label>Event template<select value={kind} onChange={e=>setKind(e.target.value)}>
        <option value="distance">Cumulative distance or cooperative route</option><option value="conditions">Benchmark threshold</option>
        <option value="best">Ranked best attempt</option><option value="improvement">Percentage improvement</option>
        <option value="adherence">Committed-session adherence</option><option value="checklist">Checklist</option>
        {club.role!=="member"&&<><option value="matchups">Round-robin matchups</option><option value="combine">Weekend combine</option></>}
      </select></label><label>Start date<input type="date" name="start" min={data.today} defaultValue={data.today} required/></label>
      {kind!=="matchups"&&kind!=="combine"&&<><label>End date<input type="date" name="end" min={data.today} required/></label>
        <label>Format<select value={format} onChange={e=>setFormat(e.target.value)}><option value="cooperative">Cooperative</option><option value="solo">Solo</option><option value="head-to-head">Head to head</option><option value="team">Team</option></select></label>
        {format==="team"&&<label>Team names, comma separated<input name="teams" required/></label>}
        <label>Honorary bounty (optional)<input name="bounty" maxLength={100}/></label></>}
      {["conditions","best","improvement"].includes(kind)&&<label>Benchmark<select value={metric} onChange={e=>setMetric(e.target.value as keyof typeof standards)}>
        {Object.entries(standards).map(([id,rule])=><option key={id} value={id}>{rule.name} · {rule.protocol}</option>)}</select></label>}
      {["distance","conditions","improvement","adherence"].includes(kind)&&<label>{kind==="distance"?"Distance target (mi)":kind==="conditions"?"Threshold (lb, cm, reps or seconds)":"Target (%)"}<input name="target" type="number" step="any" required/></label>}
      {kind==="distance"&&<><label>Route origin (optional)<input name="from"/></label><label>Route destination (optional)<input name="to"/></label>
        <label>Milestone miles, comma separated<input name="milestones"/></label></>}
      {kind==="checklist"&&<label>Checklist (one item per line)<textarea name="items" required/></label>}
      {kind==="combine"&&<label className="checkline"><input type="checkbox" name="alternatives"/>Offer a separate submaximal division</label>}
    </div>
    <fieldset><legend>Invite participants (empty = open to all, except matchups)</legend>{data.members.map(m=><label key={m.id} className="checkline"><input type="checkbox" name="athletes" value={m.id}/>{m.name}</label>)}</fieldset>
    {kind==="combine"&&<fieldset><legend>Additional judges</legend>{data.members.map(m=><label key={m.id} className="checkline"><input type="checkbox" name="judges" value={m.id}/>{m.name}</label>)}</fieldset>}
    <p className="meta">Rules and evidence standards are fixed when published. Review the event before enrolling. Maximal effort is never required.</p>
  </Form></details>;
}

function EventCard({e,data,club,me,mutate}:{e:Event;data:TraditionsView;club:Club;me:string;mutate:(input:object)=>Promise<unknown>}){
  const r=e.rules,act=(op:string,fields:object={})=>mutate({id:e.id,op,...fields});
  const [printing,setPrinting]=useState(false);
  const ongoing=data.today>=e.starts&&data.today<=e.ends;
  const invited=!r.participants.length||r.participants.includes(me);
  return <section className={`card card-pad${printing?" print-ready":""}`}><div className="section-line"><div><span className="eyebrow">{scope(e)}</span><h2>{e.name}</h2></div><span className="tag">{dayLabel(e.starts)} – {dayLabel(e.ends)}</span></div>
    {r.kind==="challenge"&&<>
      {r.bounty&&<p>Honorary bounty: {r.bounty}</p>}
      <p className="meta">{r.format} · {r.measure.mode} · {r.measure.mode==="checklist"?"Self-attested checklist":"Shared results only"}</p>
      {r.measure.mode==="distance"&&<><h3>{r.measure.from&&r.measure.to?`${r.measure.from} → ${r.measure.to}`:"Distance progress"} · {r.format==="cooperative"&&`${amount(e.totalMiles)} / `}{amount(r.measure.miles)} mi target</h3>
        {r.format==="cooperative"&&<progress max={r.measure.miles} value={Math.min(e.totalMiles,r.measure.miles)} aria-label="Distance progress"/>}
        {r.measure.milestones.length>0&&<p>{r.format==="cooperative"?
          r.measure.milestones.map(n=>`${n} mi: ${e.totalMiles>=n?"reached":"upcoming"}`).join(" · "):
          `Milestones: ${r.measure.milestones.map(n=>`${n} mi`).join(" · ")}`}</p>}
        <ul>{e.contributions.map(row=><li key={row.athlete}>{row.name}: {amount(row.miles)} mi</li>)}</ul></>}
      {r.measure.mode==="conditions"&&<ul>{r.measure.conditions.map((rule,i)=><li key={i}>{standards[rule.metric].name} · {rule.target} · {rule.protocol}</li>)}</ul>}
      {(r.measure.mode==="best"||r.measure.mode==="improvement")&&<p>{standards[r.measure.metric].name} · {r.measure.protocol}{r.measure.mode==="improvement"&&` · target ${r.measure.target}%`}</p>}
      {r.measure.mode==="adherence"&&<p>Target {r.measure.target}% of committed sessions.</p>}
      {r.measure.mode==="checklist"&&<ul>{r.measure.items.map(item=><li key={item}>{item}{e.enrolled&&ongoing&&(!e.attempts.some(a=>a.athlete===me&&a.discipline===item))&&
        <Form label={`Complete: ${item}`} submit={()=>act("attempt",{operation:crypto.randomUUID(),athlete:me,discipline:item,value:1})}/>}</li>)}</ul>}
      {e.teams.length>0&&<><h3>Team standings</h3><p>Distance is summed, ranked attempts use each team’s best result, and other challenges average entrant points.</p>
        <table className="results"><thead><tr><th>Team</th><th>Entrants</th><th>Rank</th><th>Points</th></tr></thead>
          <tbody>{e.teams.map(team=><tr key={team.team}><td>{team.team}</td><td>{team.members}</td><td>{team.rank??"—"}</td><td>{team.score===null?"—":amount(team.score)}</td></tr>)}</tbody></table></>}
      {e.enrolled&&data.today>=e.starts&&!e.disputes.some(d=>d.athlete===me)&&<details><summary>Dispute my challenge result</summary>
        <Form label="Send dispute to commissioners" submit={d=>act("challenge-dispute",{reason:value(d,"reason")})}>
          <label>Reason (visible only to you and staff)<input name="reason" required maxLength={100}/></label></Form></details>}
      {e.disputes.map(d=><details key={d.athlete}><summary>{data.members.find(m=>m.id===d.athlete)?.name} · {d.outcome===null?"Under review":d.outcome?"Result upheld":"Result excluded"}</summary>
        <p>{d.reason}</p>{d.decision&&<p>Decision: {d.decision}</p>}
        {d.outcome===null&&club.role!=="member"&&<Form label="Decide challenge dispute" submit={fields=>act("challenge-decision",{athlete:d.athlete,accept:value(fields,"outcome")==="accept",reason:value(fields,"reason")})}>
          <label>Outcome<select name="outcome"><option value="accept">Keep the result</option><option value="reject">Exclude the result</option></select></label>
          <label>Reason<input name="reason" required maxLength={100}/></label></Form>}</details>)}
    </>}
    {r.kind==="matchups"&&<><p>Equal scores draw. One absent entrant loses; both absent means no contest.</p>
      <ul>{e.rivalry.map(row=><li key={row.athlete}>{row.name}: {row.wins} W · {row.losses} L · {row.draws} D{row.streak&&` · ${row.streak} streak`}{row.closest&&` · Closest scored rival: ${row.closest}`}</li>)}</ul>
      {e.matches.map(round=><details key={round.round}><summary>Round {round.round} · {dayLabel(round.starts)} · {round.event}</summary>
        <ul>{round.pairs.map((pair,i)=><li key={i}>{pair.left??"Bye"} vs {pair.right??"Bye"} — {pair.status}
          {pair.leftScore!==null&&pair.rightScore!==null&&` (${amount(round.event==="Rowing"?-pair.leftScore:pair.leftScore)} vs ${amount(round.event==="Rowing"?-pair.rightScore:pair.rightScore)})`}
          {pair.canRematch&&<Form label="Schedule rematch" success="Rematch scheduled." submit={()=>act("rematch",{round:round.round,a:pair.a,b:pair.b})}/>}</li>)}</ul></details>)}</>}
    {r.kind==="combine"&&<>
      <p>RSVP in an available division. Only confirmed or commissioner-accepted results score.</p>
      <ul>{r.disciplines.map(d=><li key={d.name}>{d.day===0?"Sat":"Sun"} {d.heat} · {d.name} · {d.protocol} · {d.attempts} attempts · {d.rest} min rest</li>)}</ul>
      {e.canJudge&&ongoing&&e.standings.length>0&&<Form label="Record attempt" submit={d=>act("attempt",{operation:crypto.randomUUID(),athlete:value(d,"athlete"),discipline:value(d,"discipline"),value:Number(value(d,"result"))})}>
        <div className="form-grid"><label>Entrant<select name="athlete">{e.standings.map(p=><option key={p.athlete} value={p.athlete}>{p.name}</option>)}</select></label>
          <label>Discipline<select name="discipline">{r.disciplines.map(d=><option key={d.name}>{d.name}</option>)}</select></label>
          <label>Result (in published protocol units)<input type="number" name="result" min="0" step="any" required/></label></div></Form>}
      {e.attempts.length>0&&<details><summary>Review attempts</summary><ul>{e.attempts.map(a=><li key={a.id}>
        {e.standings.find(p=>p.athlete===a.athlete)?.name} · {a.discipline}: {a.value} · {a.state}
        {a.state==="pending"&&a.athlete===me&&<div className="actions">
          <Form label="Confirm attempt" submit={()=>act("confirm",{attempt:a.id})}/><Form label="Dispute attempt" submit={()=>act("dispute",{attempt:a.id})}/></div>}
        {a.state==="disputed"&&club.role!=="member"&&<Form label="Resolve dispute" submit={d=>act("resolve",{attempt:a.id,accept:value(d,"outcome")==="accept",reason:value(d,"reason")})}>
          <label>Outcome<select name="outcome"><option value="accept">Accept</option><option value="reject">Reject</option></select></label>
          <label>Decision reason<input name="reason" required maxLength={100}/></label></Form>}
      </li>)}</ul></details>}
      <button className="button" onClick={()=>{
        flushSync(()=>setPrinting(true));try{window.print();}finally{setPrinting(false);}
      }}>Print scorecard</button>
      <article className="printed-scorecard" aria-label={`${e.name} printable scorecard`}>
        <p>IRON SOCIETY / WEEKEND COMBINE</p><h1>{e.name}</h1><p>{dayLabel(e.starts,"DD")} – {dayLabel(e.ends,"DD")}</p>
        <h2>Schedule and protocols</h2>
        <table><thead><tr><th>Heat</th><th>Event</th><th>Protocol</th><th>Attempts</th><th>Rest</th></tr></thead>
          <tbody>{r.disciplines.map(d=><tr key={d.name}><td>{d.day===0?"Sat":"Sun"} {d.heat}</td><td>{d.name}</td><td>{d.protocol}</td><td>{d.attempts}</td><td>{d.rest} min</td></tr>)}</tbody></table>
        <h2>Valid results by athlete</h2>
        {e.standings.map(p=><section key={p.athlete}><h3>{p.name} · {p.division} · Rank {p.rank??"—"}</h3>
          <table><thead><tr><th>Event</th><th>Best result</th><th>Points</th></tr></thead>
            <tbody>{p.details.map(d=><tr key={d.name}><td>{d.name}</td><td>{d.value??"—"}</td><td>{amount(d.points)}</td></tr>)}</tbody></table></section>)}
      </article>
    </>}
    {r.kind!=="matchups"&&e.standings.length>0&&<table className="results"><thead><tr><th>Athlete</th><th>Rank</th><th>Points</th></tr></thead>
      <tbody>{e.standings.map(p=><tr key={p.athlete}><td>{p.name}{p.team&&` · ${p.team}`}{r.kind==="combine"&&` · ${p.division}`}</td><td>{p.rank??"—"}</td><td>{p.review??(p.score===null?"—":amount(p.score))}</td></tr>)}</tbody></table>}
    {!e.enrolled&&invited&&data.today<=e.ends&&(r.kind!=="matchups"||data.today<e.starts)&&<Form label={r.kind==="combine"?"RSVP":"Accept rules and enter"} submit={d=>act("enter",{division:value(d,"division")||"open",team:value(d,"team")||undefined})}>
      {r.kind==="challenge"&&r.teams&&<label>Team<select name="team">{r.teams.map(team=><option key={team}>{team}</option>)}</select></label>}
      {r.kind==="combine"&&r.alternatives&&<label>Division<select name="division"><option value="open">Open</option><option value="submaximal">Submaximal</option></select></label>}</Form>}
    {e.enrolled&&<p className="meta">Enrolled{e.team&&` · ${e.team}`}{r.kind==="combine"&&` · ${e.enrolled} division`}</p>}
  </section>;
}

function ShareCard({club,history}:{club:Club;history:Dashboard["history"]}){
  const [card,setCard]=useState<{title?:string;distance?:number}|null>(null);
  return <section className="card card-pad"><h2>Share a workout card</h2>{history.length?
    <Form label="Preview share card" submit={async d=>setCard(await api("workout-share-card",club.id,{id:value(d,"workout"),title:d.has("title"),distance:d.has("distance")}))}>
      <label>Your workout<select name="workout">{history.map(w=><option key={w.id} value={w.id}>{w.title}</option>)}</select></label>
      <label className="checkline"><input type="checkbox" name="title"/>Include title</label>
      <label className="checkline"><input type="checkbox" name="distance"/>Include distance</label>
    </Form>:<Empty>Complete a workout to share a card.</Empty>}
    {card&&<DownloadCard filename="iron-society-workout.svg" lines={[...(card.title?[card.title]:[]),...(card.distance===undefined?[]:[`${amount(card.distance)} mi`]) ]}/>}
  </section>;
}

export function Traditions({club,data,profile}:{club:Club;data:Dashboard;profile:Profile}){
  const [model,setModel]=useState<TraditionsView|null>(null),[error,setError]=useState("");
  const reload=useCallback(()=>api<TraditionsView>("traditions",club.id).then(setModel),[club.id]);
  useEffect(()=>{let active=true;void api<TraditionsView>("traditions",club.id).then(m=>{if(active)setModel(m);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[club.id]);
  const change=async(input:object)=>{await api("club-event-action",club.id,input);await reload();};
  if(error)return <State title="Traditions unavailable"><p>{error}</p></State>;
  if(!model)return <State title="Opening traditions…"/>;
  return <>
    <p><Link href="/quick" className="button">Open quick view</Link></p>
    <NewEvent data={model} club={club} create={async input=>{await api("club-event",club.id,input);await reload();}}/>
    {model.events.length?model.events.map(e=><EventCard key={e.id} e={e} data={model} club={club} me={profile.id} mutate={change}/>):<Empty>No events on the calendar yet.</Empty>}
    <section className="card card-pad"><h2>Trophy cabinet</h2><p className="meta">Trophies and traveling belt custody in date order.</p>
      {model.awards.length?<ol>{model.awards.map(a=><li key={a.id}>{a.kind==="belt"?"Traveling belt":"Trophy"} · {a.name} · {a.recipient} · {DateTime.fromISO(String(a.at)).toLocaleString(DateTime.DATE_MED)}</li>)}</ol>:<Empty>No awards yet.</Empty>}
      {club.role!=="member"&&<Form label="Record award" submit={d=>change({op:"award",athlete:value(d,"athlete"),kind:value(d,"kind"),name:value(d,"name")})}>
        <div className="form-grid"><label>Recipient<select name="athlete">{model.members.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
          <label>Award type<select name="kind"><option value="trophy">Trophy</option><option value="belt">Traveling belt</option></select></label>
          <label>Award name<input name="name" required maxLength={100}/></label></div></Form>}
    </section>
    <section className="card card-pad"><h2>{profile.name.split(" ")[0]}’s on-this-day memories</h2>
      {model.memories.length?<ul>{model.memories.map(m=><li key={m.id}><Link href={`/train/session/${m.id}`}>{m.title} · {m.date}</Link></li>)}</ul>:<Empty>No completed workouts on this date yet.</Empty>}</section>
    <ShareCard club={club} history={data.history}/>
    <AnnualRecap club={club} today={model.today}/>
    <PhotoVault club={club} today={model.today} owner={profile.id} members={data.members}/>
  </>;
}

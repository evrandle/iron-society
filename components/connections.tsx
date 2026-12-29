"use client";
import { useEffect,useState } from "react";
import { api } from "@/lib/client";
import type { ConnectionsView } from "@/lib/server/connections";
import { Form,Header,Link } from "./common";

export function Connections({club,refresh}:{club:string;refresh:()=>Promise<void>}){
  const [view,setView]=useState<ConnectionsView|null>(null),[error,setError]=useState(""),[code,setCode]=useState("");
  const [telegram,setTelegram]=useState<{configured:boolean;linked:boolean}|null>(null);
  useEffect(()=>{
    let active=true;
    api<ConnectionsView>("connections",club).then(r=>{if(active)setView(r);}).catch(e=>{if(active)setError(e.message);});
    return()=>{active=false;};
  },[club]);
  useEffect(()=>{
    let active=true;
    const load=()=>api<{configured:boolean;linked:boolean}>("telegram-status").then(status=>{
      if(active)setTelegram(status);
    }).catch(()=>undefined);
    void load();
    window.addEventListener("focus",load);
    return()=>{active=false;window.removeEventListener("focus",load);};
  },[]);
  const reload=async()=>{setView(await api<ConnectionsView>("connections",club));setError("");void refresh().catch(()=>undefined);};
  const auth=typeof window!=="undefined"?new URLSearchParams(window.location.search).get("strava"):null;
  return <><Header title="Connections" kicker="PRIVATE TRAINING IMPORTS" description="Import workouts from a device or service. Connected activity stays private and does not feed club standings."/>
    {auth==="connected"&&<p role="status">Strava connected. Retry sync to import your recent activities.</p>}
    {auth==="denied"&&<p role="status">Strava permission was not granted; nothing was connected.</p>}
    {error&&<p role="alert">{error}</p>}{!view&&!error&&<p>Loading connections…</p>}
    {telegram&&(telegram.configured||telegram.linked)&&<section className="card card-pad">
      <h2>Telegram</h2>
      <p>{telegram.linked?"Linked":"Not linked"} · Log workouts and attach photos in a private chat with @IronSocietyBot.</p>
      {telegram.linked?<Form label="Unlink Telegram" submit={async()=>{
        await api("telegram-unlink",undefined,{});setTelegram({...telegram,linked:false});
      }}/>:<Form label="Connect Telegram" submit={async()=>{
        const {url}=await api<{url:string}>("telegram-link",undefined,{});window.location.assign(url);
      }}/>}
    </section>}
    {view&&(["strava","apple-health"] as const).map(provider=>{
      const conn=view.connections.find(c=>c.provider===provider);
      const strava=provider==="strava";
      return <section key={provider} className="card card-pad"><h2>{strava?"Strava":"Apple Health"}</h2>
        <p><strong>{conn?.status??"Not connected"}</strong> · {strava?view.stravaConfigured?"Adapter available":"Blocked until this server is configured":"Requires the separately installed iOS companion"}</p>
        <p>Scopes: {conn?.scopes.join(", ")||"none"} · Last successful sync: {conn?.last_sync?new Date(conn.last_sync).toLocaleString():"not yet"}</p>
        {conn?.error&&<p role="status">{conn.error}{conn.next_sync&&` · scheduled retry ${new Date(conn.next_sync).toLocaleString()}`}</p>}
        {!strava&&<p>Only supported workout summaries are synced. You can choose whether to grant workout access in iOS.</p>}
        {strava&&view.stravaConfigured&&conn?.status!=="active"&&<Form label="Connect Strava" submit={async()=>{
          const {url}=await api<{url:string}>("strava-connect",club,{});window.location.assign(url);
        }}/>}
        {!strava&&<Form label={conn?.status==="active"?"Pair a replacement iPhone":"Create one-time pairing code"} submit={async()=>{
          setCode((await api<{code:string}>("apple-pair-code",club,{})).code);
        }}/>}
        {!strava&&code&&<p>Copy this code into the companion within five minutes: <code>{code}</code></p>}
        {conn&&<div className="actions">
          {strava&&conn.status==="active"&&<Form label="Retry Strava sync" submit={async()=>{await api("connection-action",club,{provider,operation:"retry"});await reload();}}/>}
          {conn.status==="active"&&<Form label="Disconnect" submit={async()=>{await api("connection-action",club,{provider,operation:"disconnect"});setCode("");await reload();}}/>}
          {conn.status==="active"&&<Form label="Revoke and remove provider data" submit={async()=>{
            if(!window.confirm("Revoke access and delete workouts imported from this connection?"))return;
            await api("connection-action",club,{provider,operation:"revoke"});setCode("");await reload();
          }}/>}
          <Form label="Delete imported data" submit={async()=>{
            if(!window.confirm("Disconnect and delete workouts imported from this connection?"))return;
            await api("connection-action",club,{provider,operation:"delete-data"});setCode("");await reload();
          }}/>
        </div>}
      </section>;
    })}
    {view&&<section className="card card-pad"><h2>Possible duplicate workouts</h2>
      <p>Review overlapping starts and durations. Merging keeps your manual or CSV workout and hides the connected copy. You can undo the decision.</p>
      {!view.reviews.length?<p>No matches yet.</p>:<ul>{view.reviews.map(row=><li key={`${row.imported}:${row.candidate}`}>
        <p>{row.importedTitle} ↔ {row.candidateTitle} · {row.sport} · {new Date(row.at).toLocaleString()}{row.decision&&` · ${row.decision==="merge"?"Merged":"Kept separate"}`}</p>
        <div className="actions">{(row.decision?["Undo"]:["Merge","Keep separate"]).map(label=><Form key={label} label={label} submit={async()=>{
          await api("activity-review",club,{imported:row.imported,candidate:row.candidate,decision:label==="Merge"?"merge":label==="Undo"?"undo":"separate"});await reload();
        }}/>)}</div>
      </li>)}</ul>}
    </section>}
    <section className="card card-pad"><h2>Other providers</h2>
      <ul><li>Garmin: blocked pending API access and testing.</li><li>WHOOP: blocked pending provider setup and testing.</li><li>Oura: blocked pending provider setup and testing.</li></ul>
      <p>Use <Link href="/train">Train → History → Import historical workouts from CSV</Link> for unsupported exports.</p>
    </section>
  </>;
}

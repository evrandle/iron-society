"use client";
import { useCallback,useEffect,useState } from "react";
import { api } from "@/lib/client";
import type { PhotoPage,Recap,RecapCard } from "@/lib/server/club-history";
import type { CompetitionView } from "@/lib/server/competition";
import type { TraditionsView } from "@/lib/server/traditions";
import type { Club,Dashboard } from "@/lib/view";
import { dayLabel,Empty,Form,formatNumber,Header,Link,value } from "./common";

export function DownloadCard({lines,filename}:{lines:string[];filename:string}){
  const download=()=>{
    const ns="http://www.w3.org/2000/svg",svg=document.createElementNS(ns,"svg");
    const height=100+lines.length*42;
    svg.setAttribute("width","720");svg.setAttribute("height",String(height));
    const bg=document.createElementNS(ns,"rect");bg.setAttribute("width","720");bg.setAttribute("height",String(height));bg.setAttribute("fill","#123b30");svg.append(bg);
    ["IRON SOCIETY",...lines].forEach((line,i)=>{
      const label=document.createElementNS(ns,"text");label.textContent=line;
      label.setAttribute("x","32");label.setAttribute("y",String(56+i*42));label.setAttribute("fill","#faf7ed");
      label.setAttribute("font-size",i?"22":"25");svg.append(label);
    });
    const href=URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)],{type:"image/svg+xml"}));
    const link=document.createElement("a");link.href=href;link.download=filename;link.click();URL.revokeObjectURL(href);
  };
  return <div className="share-preview"><h3>Share card preview</h3><ul>{lines.map((line,i)=><li key={i}>{line}</li>)}</ul>
    <button className="button" onClick={download}>Download share card</button></div>;
}

export function AnnualRecap({club,today}:{club:Club;today:string}){
  const current=Number(today.slice(0,4));
  const [recap,setRecap]=useState<Recap|null>(null),[card,setCard]=useState<RecapCard|null>(null);
  return <section className="card card-pad"><h2>Annual recap</h2><p>Only workouts you currently share with this club count toward your recap.</p>
    <Form label="Show annual recap" submit={async d=>{
      setCard(null);setRecap(await api<Recap>("annual-recap",club.id,undefined,{year:value(d,"year")}));
    }}><label>Recap year<input name="year" type="number" min="1900" max={current} defaultValue={current} required/></label></Form>
    {recap&&<><h3>{recap.year} in training</h3><p>{recap.workouts} shared workouts · {formatNumber(recap.miles,2)} mi · {recap.awards.length} awards</p>
      {!!recap.awards.length&&<ul>{recap.awards.map((award,i)=><li key={i}>{award.name}</li>)}</ul>}
      <Form label="Preview recap card" submit={async d=>setCard(await api("recap-share-card",club.id,{year:recap.year,
        fields:{workouts:d.has("workouts"),miles:d.has("miles"),awards:d.has("awards")}}))}>
        <label className="checkline"><input type="checkbox" name="workouts"/>Include number of workouts</label>
        <label className="checkline"><input type="checkbox" name="miles"/>Include distance</label>
        <label className="checkline"><input type="checkbox" name="awards"/>Include award count</label>
      </Form></>}
    {card&&<DownloadCard filename={`iron-society-${card.year}.svg`} lines={[`${card.year} annual recap`,
      ...(card.workouts===undefined?[]:[`${card.workouts} shared workouts`]),
      ...(card.miles===undefined?[]:[`${formatNumber(card.miles,2)} mi`]),...(card.awards===undefined?[]:[`${card.awards} awards`]) ]}/>}
  </section>;
}

function encode(file:File){
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error("Could not read this image."));
    reader.onload=()=>resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(file);
  });
}
export function PhotoVault({club,today,owner}:{club:Club;today:string;owner:string}){
  const [page,setPage]=useState<PhotoPage|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
  const photos=page?.items;
  const fetchPhotos=useCallback((cursor?:string)=>api<PhotoPage>("progress-photos",club.id,undefined,cursor?{cursor}:undefined),[club.id]);
  const reload=async(firstPageOnly=false)=>{
    let updated=await fetchPhotos();
    while(!firstPageOnly&&updated.next&&updated.items.length<(photos?.length??0)){
      const next=await fetchPhotos(updated.next);
      updated={items:[...updated.items,...next.items],next:next.next};
    }
    setPage(updated);setError("");
  };
  const loadOlder=async()=>{
    if(!page?.next||busy)return;
    setBusy(true);setError("");
    try{
      const next=await fetchPhotos(page.next);
      setPage(current=>current===page?{items:[...page.items,...next.items],next:next.next}:current);
    }catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  };
  useEffect(()=>{
    let active=true;
    fetchPhotos().then(p=>{if(active)setPage(p);}).catch(e=>{if(active)setError(e.message);});
    return()=>{active=false;};
  },[fetchPhotos]);
  const change=async(id:string,visibility:"club"|"private"|null)=>{
    await api("change-photo",club.id,{id,visibility});await reload();
  };
  return <section className="card card-pad"><h2>Progress photo vault</h2>
    <p>Adding photos is optional. Each photo starts private. If you choose to share one, active members of this club can view it until you make it private again.</p>
    <Form label="Upload privately" success="Photo saved privately." submit={async d=>{
      const file=d.get("image");
      if(!(file instanceof File)||file.size===0||file.size>4*1024*1024)throw new Error("Choose a photo no larger than 4 MB.");
      await api("upload-photo",club.id,{caption:value(d,"caption"),takenOn:value(d,"date"),data:await encode(file)});await reload(true);
    }}>
      <div className="form-grid"><label>Photo (JPEG, PNG or WebP)<input name="image" type="file" accept="image/jpeg,image/png,image/webp" required aria-label="Progress photo file"/></label>
        <label>Photo date<input name="date" type="date" defaultValue={today} max={today} required/></label>
        <label>Caption (optional)<input name="caption" maxLength={100}/></label></div>
    </Form>
    {error&&<p role="alert">{error}</p>}
    {photos?.length===0&&<Empty>No photos to show.</Empty>}
    {!!photos?.length&&<div className="actions"><Form label="Refresh photo links" submit={()=>reload()}/></div>}
    <div className="photo-grid">{photos?.map(photo=><figure key={photo.id}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={photo.url} alt={photo.caption||`Progress photo by ${photo.name}`} loading="lazy" referrerPolicy="no-referrer"/>
      <figcaption>{photo.caption||"Progress photo"} · {photo.name} · {dayLabel(photo.taken_on,"LLL d, yyyy")}{photo.athlete===owner&&` · ${photo.visibility}`}</figcaption>
      {photo.athlete===owner&&<div className="actions">
        <Form label={photo.visibility==="private"?"Share to club":"Make photo private"} submit={()=>change(photo.id,photo.visibility==="private"?"club":"private")}/>
        <Form label="Delete photo" submit={async()=>{if(window.confirm("Delete this photo permanently?"))await change(photo.id,null);}}/>
      </div>}
    </figure>)}</div>
    {page?.next&&<button className="button" disabled={busy} onClick={()=>void loadOlder()}>{busy?"Loading older photos…":"Load older photos"}</button>}
  </section>;
}

export function QuickView({club,data,start}:{club:Club;data:Dashboard;start:(title:string,id?:string)=>Promise<unknown>}){
  const [competition,setCompetition]=useState<CompetitionView|null>(null);
  const [traditions,setTraditions]=useState<TraditionsView|null>(null),[error,setError]=useState("");
  useEffect(()=>{
    let active=true;
    Promise.all([api<CompetitionView>("competition",club.id),api<TraditionsView>("traditions",club.id)]).then(([board,events])=>{
      if(active){setCompetition(board);setTraditions(events);}
    }).catch(e=>{if(active)setError(e.message);});
    return()=>{active=false;};
  },[club.id]);
  const todays=data.occurrences.filter(o=>o.mine&&o.due===data.today&&o.status==="scheduled");
  const board=competition?.board.filter(row=>row.rank!==null).slice(0,3)??[];
  const next=[...(competition?.season?.state!=="draft"?(competition?.season?.rules.events??[]).map(e=>({name:e.name,date:e.due})):[]),
    ...(traditions?.events??[]).map(e=>({name:e.name,date:e.starts}))].filter(e=>e.date>=data.today).sort((a,b)=>a.date.localeCompare(b.date))[0];
  return <><Header kicker="AT A GLANCE" title="Quick view" description={club.name}/>
    <section className="card card-pad"><h2>Today’s workout</h2>
      {data.running?<Link href={`/train/session/${data.running.id}`}>Resume {data.running.title}</Link>:
       todays.length?<ul>{todays.map(o=><li key={o.id}>{o.title} {o.completed?<Link href={`/train/session/${o.completed}`}>View completed workout</Link>:
        <Form label="Start workout" submit={()=>start(o.title,o.id)}/>}</li>)}</ul>:<Empty>Nothing planned today. <Link href="/train">Open Train</Link>.</Empty>}
    </section>
    <section className="card card-pad"><h2>Standings</h2>{board.length?<ul>{board.map(row=><li key={row.athlete}>{row.rank}. {row.name}</li>)}</ul>:
      <p>{competition?"No ranked athletes yet.":error?"Standings unavailable.":"Loading standings…"}</p>}<Link href="/compete">Open competition</Link></section>
    <section className="card card-pad"><h2>Next milestone</h2>{next?<p>{next.name} · {dayLabel(next.date)}</p>:
      <p>{traditions?"No upcoming club milestone.":error?"Milestones unavailable.":"Loading milestones…"}</p>}</section>
  </>;
}

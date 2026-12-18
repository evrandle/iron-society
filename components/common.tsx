"use client";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { DateTime } from "luxon";
import { navigate } from "@/lib/client";

const paths:Record<string,string>={
  applaud:"M7 10v11H3V10zm0 0 5-7h1a2 2 0 0 1 2 2l-1 4h5a2 2 0 0 1 2 2l-2 8a2 2 0 0 1-2 2H7",down:"m5 9 7 7 7-7",
  home:"M3 10 12 3l9 7v10H3zm6 10v-7h6v7",train:"M3 9v6m4-8v10m10-10v10m4-8v6M7 12h10",calendar:"M4 6h16v15H4zM8 3v6m8-6v6M4 11h16",club:"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-4m-6-8a4 4 0 1 1-8 0 4 4 0 0 1 8 0zm4-4a4 4 0 0 1 0 8",progress:"M3 3v18h18M7 16l5-5 4 2 5-6",settings:"M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM9 2h6l1 4 4 1 2 4-3 3 1 4-4 3-4-2-4 2-4-3 1-4-3-3 2-4 4-1z",compete:"M8 3h8v7a4 4 0 0 1-8 0zm0 2H4v2a4 4 0 0 0 4 4m8-6h4v2a4 4 0 0 1-4 4m-4 3v6m-5 0h10",more:"M4 12h1m6 0h2m6 0h1",plus:"M12 5v14M5 12h14",arrow:"m9 5 7 7-7 7",left:"m15 5-7 7 7 7",check:"m5 12 4 4L19 6",clock:"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 4v5l3 2",lock:"M6 10h12v11H6zm2 0V7a4 4 0 1 1 8 0v3",menu:"M4 6h16M4 12h16M4 18h16",fire:"M12 2c1 5 5 5 6 10 4-1 2 9-6 9-8 0-10-7-6-11 0 3 3 3 3 3-2-4 2-7 3-11z",record:"m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z",close:"m6 6 12 12M18 6 6 18"
};
export function Icon({name,size=20}:{name:string;size?:number}) {return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={paths[name]??paths.arrow}/></svg>;}
export function Link({href,children,className,active,onNavigate}:{href:string;children:ReactNode;className?:string;active?:boolean;onNavigate?:()=>void}) {
  return <a className={className} href={href} aria-current={active?"page":undefined} onClick={e=>{if(e.button===0&&!e.metaKey&&!e.ctrlKey&&!e.altKey&&!e.shiftKey){e.preventDefault();onNavigate?.();navigate(href);}}}>{children}</a>;
}
export function Header({kicker,title,description,action}:{kicker:string;title:string;description:string;action?:ReactNode}) {
  return <header className="pagehead"><div><div className="eyebrow">{kicker}</div><h1>{title}</h1><p>{description}</p></div>{action}</header>;
}
export function useRevealHeading(){
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{
    heading.current?.focus({preventScroll:true});
    heading.current?.scrollIntoView({block:"start",behavior:window.matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth"});
  },[]);
  return heading;
}
export function Empty({children}:{children:ReactNode}){return <div className="empty">{children}</div>;}
export function State({title,children}:{title:string;children?:ReactNode}){return <section className="card state" role="status"><h2>{title}</h2>{children}</section>;}
export function NumberField({label,value,onChange,step=1,min=0,max}:{label:string;value:number;onChange:(value:number)=>void;step?:number;min?:number;max?:number}) {
  return <label>{label}<input type="number" value={Number.isNaN(value)?"":value} min={min} max={max} step={step} onChange={e=>onChange(e.target.value===""?NaN:Number(e.target.value))}/></label>;
}
export function Form({children,submit,label="Save",className,success}:{children?:ReactNode;submit:(data:FormData)=>Promise<unknown>;label?:string;className?:string;success?:string}) {
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[done,setDone]=useState(false);
  async function send(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();setBusy(true);setError("");setDone(false);
    try{await submit(new FormData(e.currentTarget));setDone(true);}catch(err){setError(err instanceof Error?err.message:"Try again.");}finally{setBusy(false);}
  }
  return <form className={className??"form"} onSubmit={send}>{children}<button className="button button-primary" type="submit" disabled={busy}>{busy?"Working…":label}</button>{error&&<p className="error" role="alert">{error}</p>}{done&&success&&<p role="status">{success}</p>}</form>;
}
export function initials(name:string){return name.trim().split(/\s+/).slice(0,2).map(piece=>piece[0]).join("").toUpperCase();}
export function dayLabel(date:string,format="ccc, LLL d"){return DateTime.fromISO(date).toFormat(format);}
export function formatNumber(value:number,digits=0){return new Intl.NumberFormat("en-US",{maximumFractionDigits:digits}).format(value);}
export function value(data:FormData,name:string){return String(data.get(name)??"").trim();}

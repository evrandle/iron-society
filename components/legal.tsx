import Link from "next/link";
import type { ReactNode } from "react";

export function Badge(){return <svg viewBox="0 0 40 47" width="40" height="47" aria-hidden><path d="M2 2h36v23c0 9-8 15-18 20C10 40 2 34 2 25z" fill="none" stroke="currentColor" strokeWidth="1.2"/><text x="20" y="25" fill="currentColor" textAnchor="middle" fontFamily="Georgia, serif" fontWeight="700" fontSize="19">IS</text><path d="M8 31h24m-20-4v8m4-9v10m8-10v10m4-9v8" stroke="currentColor" strokeWidth="1.15"/></svg>;}

export function LegalLinks(){
  return <><Link href="/privacy">Privacy Policy</Link>{" · "}<Link href="/terms">Terms of Service</Link></>;
}

export function LegalPage({title,children}:{title:string;children:ReactNode}){
  return <main className="auth">
    <div className="auth-brand"><Badge/><div>IRON SOCIETY<small>PRIVATE ATHLETIC CLUB</small></div></div>
    <article className="card auth-card"><h1>{title}</h1>{children}</article>
    <footer className="meta"><Link href="/home">Back to Iron Society</Link>{" · "}<LegalLinks/></footer>
  </main>;
}

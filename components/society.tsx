"use client";
import { Badge,LegalLinks } from "./legal";
import { useCallback,useEffect,useRef,useState } from "react";
import { usePathname } from "next/navigation";
import { DateTime } from "luxon";
import { api,APIError,local,navigate } from "@/lib/client";
import type { Action,Bootstrap,Club,Dashboard,InvitationPreview } from "@/lib/view";
import { Form,Header,Icon,initials,Link,State,value } from "./common";
import { Calendar,Home } from "./clubhouse";
import { Train,WorkoutDesigner } from "./plans";
import { WorkoutEditor,type LocalWorkout } from "./workout";
import { WorkoutPhotos } from "./workout-photos";
import { Clubhouse,Progress,Settings } from "./people";
import { Competition } from "./competition";
import { QuickView } from "./club-history";
import { Coaching } from "./coaching";
import { Connections } from "./connections";

const links=[["home","Home"],["train","Train"],["calendar","Calendar"],["compete","Compete"],["progress","Progress"],["club","Clubhouse"],["coaching","Coaching"],["connections","Connections"],["settings","Settings"]];
export default function Society(){
  const path=usePathname();
  const selected=path.split("/")[1]||"home";
  const workoutId=path.match(/^\/train\/session\/([\w-]+)$/)?.[1];
  const plannedRoute=path.match(/^\/calendar\/([\w-]+)\/(\d{4}-\d{2}-\d{2})\/([\w-]+)$/);
  const plannedWeek=plannedRoute&&DateTime.fromISO(plannedRoute[2]).startOf("week").toISODate();
  const invite=selected==="invite"?path.split("/")[2]??"":undefined;
  const [boot,setBoot]=useState<Bootstrap|null>(null),[clubId,setClubId]=useState(""),[snapshot,setData]=useState<{scope:string;data:Dashboard}|null>(null);
  const [previousHomeClub,setPreviousHomeClub]=useState<string>();
  const [error,setError]=useState<Error|null>(null),[startWeek,setWeek]=useState(""),[more,setMore]=useState(false),[offline,setOffline]=useState(false);
  const [cached,setCached]=useState<LocalWorkout|null>(null);
  const [workoutRoute,setWorkoutRoute]=useState<{id:string;club?:Club;own?:boolean;error?:string}|null>(null);
  const [retrying,setRetrying]=useState(false);
  const latestRequest=useRef(0);
  const reloadBoot=useCallback(async()=>{
    const next=await api<Bootstrap>("bootstrap");
    const remembered=next.actor&&sessionStorage.getItem("iron-club");
    if(remembered)setClubId(current=>current||remembered);
    setBoot(next);
    return next;
  },[]);
  useEffect(()=>{
    if(clubId)sessionStorage.setItem("iron-club",clubId);
  },[clubId]);
  useEffect(()=>{
    let live=true;
    Promise.resolve().then(reloadBoot).catch(async(e)=>{
      const id=window.location.pathname.match(/^\/train\/session\/([\w-]+)$/)?.[1];
      if(id&&!navigator.onLine) {
        const pending=await local<LocalWorkout>("get",id).catch(()=>null);
        if(live&&pending){setCached(pending);setOffline(true);return;}
      }
      if(live) setError(e);
    });
    const update=()=>{
      const nextOffline=!navigator.onLine;
      setOffline(nextOffline);
      if(!nextOffline) void reloadBoot().then(()=>{if(live)setError(null);}).catch(e=>{if(live)setError(e);});
    };
    window.addEventListener("online",update);window.addEventListener("offline",update);
    return()=>{live=false;window.removeEventListener("online",update);window.removeEventListener("offline",update);};
  },[reloadBoot]);
  const actorId=boot?.actor?.id;
  useEffect(()=>{
    if(!actorId||!workoutId||!navigator.onLine)return;
    let active=true;
    api<Club&{own:boolean}>("workout-club",undefined,undefined,{id:workoutId}).then(({own,...club})=>{if(active){setWorkoutRoute({id:workoutId,club,own});setClubId(club.id);}})
      .catch(e=>{if(active){setWorkoutRoute({id:workoutId,error:e.message});if(e instanceof APIError&&[401,403,404].includes(e.status))void local("delete",workoutId).catch(()=>undefined);}});
    return()=>{active=false;};
  },[actorId,workoutId,offline]);
  const sessionRoute=workoutRoute?.id===workoutId?workoutRoute:null;
  const homeClub=boot?.clubs.find(item=>item.id===(plannedRoute?.[1]??path.match(/^\/home\/club\/([\w-]+)$/)?.[1]))?.id;
  if(homeClub!==previousHomeClub){
    setPreviousHomeClub(homeClub);
    if(homeClub)setClubId(homeClub);
  }
  const currentClub=boot?.clubs.find(item=>item.id===clubId)??boot?.clubs[0];
  const activeClub=sessionRoute?.club??currentClub;
  const scope=activeClub?.id;
  const data=snapshot?.scope===scope?snapshot?.data??null:null;
  const role=data?.members.find(item=>item.id===actorId)?.role;
  const club=activeClub&&role?{...activeClub,role}:activeClub;
  const calendarWeek=selected==="calendar"?(plannedWeek||startWeek):"";
  const refresh=useCallback(async()=>{
    if(!scope) return;
    const request=++latestRequest.current;
    try {
      const result=await api<Dashboard>("dashboard",scope,undefined,calendarWeek?{start:calendarWeek,end:DateTime.fromISO(calendarWeek).plus({days:6}).toISODate()!}:undefined);
      if(request===latestRequest.current){setData({scope,data:result});setError(null);}
    } catch(error) {
      if(request===latestRequest.current)throw error;
    }
  },[scope,calendarWeek]);
  useEffect(()=>{
    if(!scope) return;
    let active=true;
    const load=()=>{if(navigator.onLine)refresh().catch(e=>{if(active)setError(e);});};
    load();
    const interval=setInterval(load,8000);
    window.addEventListener("online",load);
    return()=>{active=false;clearInterval(interval);window.removeEventListener("online",load);};
  },[refresh,scope]);
  async function retry(){setRetrying(true);try{await refresh();}catch(e){setError(e as Error);}finally{setRetrying(false);}}
  const action:Action=async(name,body)=>{const result=await api(name,scope,body);if(name!=="leave")void refresh().catch(setError);return result as never;};
  function selectClub(id:string){
    if(!id)sessionStorage.removeItem("iron-club");
    setClubId(id);
    if(id!==scope){latestRequest.current++;setData(null);setError(null);setWeek("");}
  }
  function switchClub(id:string){selectClub(id);setMore(false);navigate("/home");}
  async function clearSession(destination="/home"){
    await api("logout",undefined,{});await local("clear");
    setCached(null);selectClub("");setMore(false);await reloadBoot();
    if(path!==destination)navigate(destination);
  }
  async function signOut(destination="/home"){
    const drafts=await local<LocalWorkout[]>("all").catch(()=>undefined);
    if(drafts?.some(item=>item.dirty||item.pending)&&
        !confirm("Some workout changes have not synced. Cancel and reopen the workout to sync them, or continue to sign out and discard the local changes."))return;
    await clearSession(destination);
  }
  async function deleteAccount(){await api("delete-account",undefined,{confirmation:"DELETE"});await clearSession();}
  async function start(title:string,occurrence?:string,options?:object){
    const active=await action<{id:string}>("start",{operation:crypto.randomUUID(),title,occurrence,deferStart:true,units:boot?.actor?.units??"imperial",...options});
    navigate(`/train/session/${active.id}`);
  }
  const profile=boot?.actor??cached?.profile;
  if(!boot&&cached&&workoutId&&profile) return <main className="offline-shell"><WorkoutEditor key={workoutId} id={workoutId} club={cached.club} profile={profile} latest={{}} refresh={async()=>{await reloadBoot();}} today={cached.workout.local_date} initial={cached}/></main>;
  if(!boot&&offline) return <main className="auth"><State title="You're offline"><p>Reconnect to browse the clubhouse.</p>{cached&&<Link href={`/train/session/${cached.workout.id}`} className="button button-primary">Return to active workout</Link>}<button className="button" onClick={()=>window.location.reload()}>Try again</button></State></main>;
  if(!boot) return <main className="auth"><State title={error?"Could not reach the clubhouse":"Opening the clubhouse…"}>{error&&<button className="button" onClick={()=>window.location.reload()}>Try again</button>}</State></main>;
  if(invite!==undefined) return <Gate><Invite key={invite} token={invite} boot={boot} signedIn={reloadBoot} switchAccount={()=>signOut(path)} accept={async()=>{const result=await api<{id:string}>("accept-invite",undefined,{token:invite});selectClub(result.id);await reloadBoot();navigate("/home");}}/></Gate>;
  if(!profile) return <Gate><SignIn boot={boot} signedIn={reloadBoot}/></Gate>;
  const canDelete=!boot.demoAthletes.some(account=>account.email===profile.email);
  if(!profile.onboarded) return <Gate><h1>Make yourself at home.</h1><p>Tell your club what to call you. Sensitive training details stay private.</p><Settings profile={profile} onProfile={reloadBoot} signOut={signOut} onDelete={canDelete?deleteAccount:undefined}/></Gate>;
  if(!club&&workoutId) return <Gate><State title={sessionRoute?.error?"Workout unavailable":"Opening your workout…"}>{sessionRoute?.error&&<><p>{sessionRoute.error}</p><Link href="/home" className="button">Back to Iron Society</Link></>}</State></Gate>;
  if(!club) return <Gate><Header kicker="MEMBER SETUP" title="Start a club." description="Create a private space, or open an invitation link from a friend."/><Form label="Create my club" submit={async data=>{const result=await api<{id:string}>("create-club",undefined,{name:value(data,"name"),timezone:profile.timezone});selectClub(result.id);await reloadBoot();}}><label>Club name<input name="name" required maxLength={70}/></label></Form><Form label="Sign out" submit={()=>signOut()}/></Gate>;
  const running=data?.running;
  const staleProgress=selected==="progress"&&data&&error&&!(error instanceof APIError&&[401,403,404].includes(error.status));
  const retryButton=<button className="button" disabled={retrying} onClick={()=>void retry()}>{retrying?"Retrying…":"Try again"}</button>;
  const activeHref=running?`/train/session/${running.id}`:"/design";
  const onPlaced=(date:string)=>{setWeek(DateTime.fromISO(date).startOf("week").toISODate()!);navigate("/calendar");};
  return <div className="layout">
    <aside className="sidebar">
      <Link href="/home" className="brand"><Badge/><span>IRON<br/>SOCIETY<small>ATHLETIC CLUB</small></span></Link>
      <label className="club-select"><span>YOUR CLUB</span><select aria-label="Switch club" value={club.id} onChange={e=>switchClub(e.target.value)}>{boot.clubs.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <div className="rail-label">CLUBHOUSE</div>
      <nav aria-label="Primary">{links.map(([url,label])=><Link key={url} active={selected===url} className="navlink" href={`/${url}`}><Icon name={url}/>{label}</Link>)}</nav>
      <Link className="rail-start" href={activeHref}><Icon name={running?"train":"plus"}/>{running?"Resume workout":"Start workout"}</Link>
      <div className="sidebar-bottom"><div className="avatar">{profile.initials||initials(profile.name)}</div><div><strong>{profile.name}</strong><small>{club.role}</small></div></div>
    </aside>
    <div className="workspace">
      <div className="topbar"><div className="trail"><span>Clubhouse</span><Icon name="arrow" size={14}/><strong>{links.find(([url])=>url===selected)?.[1]??"Home"}</strong></div><Link className="mobile-brand" href="/home"><Badge/>IRON SOCIETY</Link><div className="top-actions">{boot.demo&&<span className="tag demo">DEMO MODE</span>}<Link href="/settings" className="avatar" ><span className="sr-only">Settings for </span>{profile.initials||initials(profile.name)}</Link></div></div>
      <main className="content" id="content">
        {running&&selected!=="home"&&!workoutId&&<p className="running-banner"><span><Icon name="clock" size={17}/>{running.started?"Workout in progress":"Workout draft"}</span><Link href={activeHref}>Resume workout <Icon name="arrow" size={16}/></Link></p>}
        {workoutId?sessionRoute?.error?<State title="Workout unavailable"><p>{sessionRoute.error}</p><Link href="/train" className="button">Back to Train</Link></State>:
         !sessionRoute&&!offline?<State title="Opening your workout…"/>:
         sessionRoute?.own===false?(offline?<State title="Reconnect to view this workout"/>:<WorkoutPhotos key={`${club.id}:${workoutId}`} club={club.id} id={workoutId} profile={profile} own={false}/>):
         <WorkoutEditor key={`${club.id}:${workoutId}`} id={workoutId} club={club} profile={profile} workoutText={boot.workoutText} otherWorkout={running?.started&&running.id!==workoutId?running.id:undefined} latest={data?.latest??{}} refresh={refresh} today={data?.today??DateTime.now().toISODate()!}/>:
         error&&!staleProgress?<State title={error instanceof APIError&&error.status===403?"Access denied":selected==="progress"?"Could not load Progress":"Could not load the clubhouse"}><p>{error.message}</p><div className="actions">{retryButton}<button className="button" onClick={()=>void reloadBoot().then(()=>{setError(null);navigate("/home");}).catch(setError)}>Refresh memberships</button></div></State>:
         !data?<State title={selected==="progress"?"Loading Progress…":"Opening the clubhouse…"}><p>Loading training data.</p></State>:
         selected==="design"?<WorkoutDesigner key={`${profile.id}:${club.id}`} club={club.id} today={data.today} profile={profile} action={action} start={start} onPlaced={onPlaced} workoutText={boot.workoutText} members={data.members}/>:
         selected==="train"?<Train key={`${club.id}:${path}`} initialTab={path==="/train/templates"?"templates":"planned"} club={club.id} data={data} profile={profile} action={action} start={start} onPlaced={onPlaced} workoutText={boot.workoutText}/>:
         selected==="calendar"?<Calendar key={plannedRoute?.[3]} data={data} profile={profile} startWeek={calendarWeek}
           initialOccurrence={plannedRoute?.[3]} setWeek={week=>{if(plannedRoute) navigate("/calendar");setWeek(week);}} action={action} start={start}/>:
         selected==="progress"?<>{staleProgress&&<State title="Could not refresh Progress"><p>Showing your last loaded results.</p>{retryButton}</State>}<Progress data={data} profile={profile} action={action} zone={club.timezone}/></>:
         selected==="club"?<Clubhouse key={club.id} data={data} profile={profile} club={club} member={path.split("/")[3]} action={action}/>:
         selected==="settings"?<><Header kicker="MEMBER PREFERENCES" title="Settings" description="Manage what the club sees and take your data with you."/><Settings key={club.id} profile={profile} club={club} action={action} sms={boot.sms} onProfile={reloadBoot} signOut={signOut} onDelete={canDelete?deleteAccount:undefined} onLeave={async()=>{selectClub("");await reloadBoot();navigate("/home");}}/></>:
         selected==="compete"?<Competition key={club.id} club={club} data={data} profile={profile} action={action}/>:
         selected==="coaching"?<Coaching key={club.id} club={club} today={data.today} kind={path.split("/")[3]} id={path.split("/")[4]} refresh={refresh}/>:
         selected==="connections"?<Connections key={club.id} club={club.id} refresh={refresh}/>:
         selected==="quick"?<QuickView key={club.id} club={club} data={data} start={start}/>:
         <Home data={data} club={club} profile={profile} action={action} start={start}/>}
      </main>
      {offline&&<aside className="offline-flag">Offline · Workout drafts are kept on this device</aside>}
    </div>
    {more&&<nav className="more-menu" aria-label="More pages">{links.slice(4).map(([url,label])=><Link key={url} href={`/${url}`} active={selected===url} onNavigate={()=>setMore(false)}><Icon name={url}/>{label}</Link>)}{boot.clubs.length>1&&<label>Switch club<select value={club.id} onChange={e=>switchClub(e.target.value)}>{boot.clubs.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}</nav>}
    <nav className="bottomnav" aria-label="Mobile navigation">{links.slice(0,4).map(([url,label])=><Link key={url} active={selected===url} href={`/${url}`}><Icon name={url}/>{label}</Link>)}<button aria-expanded={more} onClick={()=>setMore(!more)}><Icon name={more?"close":"more"}/>More</button></nav>
  </div>;
}
function Gate({children}:{children:React.ReactNode}){return <main className="auth"><div className="auth-brand"><Badge/><div>IRON SOCIETY<small>PRIVATE ATHLETIC CLUB</small></div></div><section className="card auth-card">{children}</section></main>;}
function SignIn({boot,signedIn}:{boot:Bootstrap;signedIn:()=>Promise<unknown>}){
  const [email,setEmail]=useState(""),[delivery,setDelivery]=useState<boolean|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
  async function demo(address:string){setBusy(true);setError("");try{await api("demo-login",undefined,{email:address});await signedIn();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  return <><div className="eyebrow">EST. FOR THE LONG RUN</div><h1>Better together.</h1><p className="subtle">Make a plan, put in the work, and celebrate the people who show up.</p>
    {boot.emailLogin&&(!email?<Form label="Send sign-in code" submit={async d=>{const address=value(d,"email");const result=await api<{sent:boolean}>("request-code",undefined,{email:address});setDelivery(result.sent);setEmail(address);}}>
      <label>Email address<input name="email" type="email" autoComplete="email" required/></label>{!boot.sandbox&&<button type="button" className="button" onClick={event=>{
        const form=event.currentTarget.form;
        if(form?.reportValidity()){setDelivery(null);setEmail(value(new FormData(form),"email"));}
      }}>Use a code I already have</button>}</Form>:<Form label="Verify and sign in" submit={async d=>{await api("verify",undefined,{email,code:value(d,"code")});await signedIn();}}>
      <p>{boot.sandbox?`A sandbox code for ${email} is in the server log.`:delivery===null?`Enter your sign-in code for ${email}.`:delivery?`Check ${email} for your sign-in code.`:`We couldn't confirm delivery. Check ${email} or enter a code you already received.`}</p><label>Verification code<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required/></label><button type="button" className="button" onClick={()=>setEmail("")}>Use another email</button></Form>)}
    {boot.demo&&<div className="demo-picker"><span className="eyebrow">DEMO MODE · FICTIONAL ACCOUNTS</span><div>{boot.demoAthletes.map(athlete=><button className="button" key={athlete.email} disabled={busy} onClick={()=>void demo(athlete.email)}>{athlete.name}</button>)}</div></div>}
    {!boot.demo&&!boot.emailLogin&&<State title="Sign-in unavailable"><p>Ask your club owner to enable email delivery.</p></State>}{error&&<p role="alert" className="error">{error}</p>}
    <footer className="meta"><LegalLinks/></footer></>;
}
function Invite({token,boot,signedIn,switchAccount,accept}:{token:string;boot:Bootstrap;signedIn:()=>Promise<unknown>;switchAccount:()=>Promise<void>;accept:()=>Promise<void>}) {
  const actorId=boot.actor?.id;
  const [preview,setPreview]=useState<{actorId:string|undefined;event:InvitationPreview|null;error?:string}>();
  useEffect(()=>{
    let active=true;
    api<InvitationPreview|null>("invite",undefined,undefined,{token}).then(event=>{
      if(active)setPreview({actorId,event});
    }).catch(e=>{if(active)setPreview({actorId,event:null,error:e.message});});
    return()=>{active=false;};
  },[token,actorId]);
  const result=preview?.actorId===actorId?preview:undefined;
  const event=result?.event;
  const memberClub=event?.memberClub;
  async function signInFromInvite(){
    await signedIn();
    const invitation=await api<InvitationPreview|null>("invite",undefined,undefined,{token});
    if(invitation?.memberClub)navigate(`/home/club/${invitation.memberClub}`);
  }
  return <><div className="eyebrow">CLUB INVITATION</div><h1>{event?.name??"Your invitation"}</h1>
    {!result?<p role="status">Checking the invitation…</p>:result.error?<p role="alert" className="error">{result.error}</p>:
      !event?<p>This invitation is unavailable or has already been used. {boot.actor?"Ask a club owner or commissioner for a new link.":"If you already accepted it, sign in to return to your club."}</p>:
      event.status==="wrong-account"?<p>This invitation was sent to a different email address. Switch accounts to continue.</p>:
      event.status==="accepted"?<p>You&apos;re already a member.</p>:<p>You&apos;ve been invited to join this private athletic club.</p>}
    {event?.status==="wrong-account"?<Form label="Switch account" submit={switchAccount}/>:
      memberClub?<Link className="button button-primary" href={`/home/club/${memberClub}`}>Go to the club</Link>:
      boot.actor?(event?.status==="available"?<Form label="Accept invitation" submit={accept}/>:
        result&&!result.error&&!event&&<Form label="Use a different account" submit={switchAccount}/>):
      result&&!result.error&&<SignIn boot={boot} signedIn={signInFromInvite}/>}
    {result&&!event&&<Link href="/home" className="button">Back to Iron Society</Link>}</>;
}

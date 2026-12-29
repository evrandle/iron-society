"use client";
import { useEffect,useId,useState } from "react";
import { DateTime } from "luxon";
import { api,APIError } from "@/lib/client";
import { formatTime,fromGrams,fromMillimeters } from "@/lib/domain";
import { formatTrainingLoad } from "@/lib/training";
import type { Action,Club,Dashboard,Feed,FeedItem,Meetup,Occurrence,Profile,Workout } from "@/lib/view";
import { PhotoGallery } from "./workout-photos";
import { ExerciseLedger,RecapText,ShareWorkout } from "./workout-recap";
import { dayLabel,Empty,Form,formatNumber,Header,Icon,initials,Link,useRevealHeading,value } from "./common";
import { WorkoutDesigner } from "./plans";

type Shared={data:Dashboard;profile:Profile;action:Action;start:(title:string,occurrence?:string,options?:object)=>Promise<void>};
function resultTotals(item:Pick<Workout,"volume_g"|"distance_mm">,profile:Profile){
  const metric=profile.units==="metric";
  return [
    Number(item.volume_g)>0&&`${formatNumber(fromGrams(Number(item.volume_g),profile.units))} ${metric?"kg":"lb"} lifted`,
    Number(item.distance_mm)>0&&`${formatNumber(fromMillimeters(Number(item.distance_mm),profile.units),2)} ${metric?"km":"mi"}`,
  ].filter(Boolean).join(" · ");
}
function ActivityPost({item,club,profile,action,grouped=false}:{item:FeedItem;club:Club;profile:Profile;action:Action;grouped?:boolean}) {
  const [expanded,setExpanded]=useState(false),[draft,setDraft]=useState(""),[error,setError]=useState("");
  const thread=useId();
  function feedback(name:string,body:object) {
    setError("");
    void action(name,body).catch(e=>setError(e.message));
  }
  const totals=resultTotals(item,profile);
  const Container=grouped?"div":"article";
  return <Container className="post">
    <div className="avatar post-avatar">{item.initials||initials(item.name)}</div><div className="post-content">
      <div className="post-top"><strong>{item.name}</strong><span>{dayLabel(item.performed_at)}</span></div>
      {!grouped&&<p>{item.title}</p>}{totals&&<div className="meta">{totals}</div>}
      {item.recap&&<RecapText recap={item.recap}/>}
      {item.exercises&&<ExerciseLedger exercises={item.exercises}/>}
      {!!item.photos?.length&&<PhotoGallery photos={item.photos}/>}
      {item.prs.length>0&&<span className="tag record"><Icon name="record" size={14}/> Personal record · {item.prs.join(", ").replaceAll("-"," ")}</span>}
      <div className="post-controls">
        <button className={item.reacted?"reaction reacted":"reaction"} aria-pressed={item.reacted} aria-label={`Applaud · ${item.reactions} reactions`} onClick={()=>feedback("react",{id:item.id,on:!item.reacted})}><Icon name="applaud" size={15}/>{item.reactions}</button>
        <button className="comment-toggle" aria-expanded={expanded} aria-controls={thread} onClick={()=>setExpanded(!expanded)}><Icon name={expanded?"down":"arrow"} size={14}/>Comments ({item.comments.length})</button>
      </div>
      <ShareWorkout club={club.id} id={item.id}/>
      <div id={thread} hidden={!expanded} className="comment-thread">
        {item.comments.map(comment=><p key={comment.id}><strong>{comment.name}</strong> {comment.body}{(comment.athlete===profile.id||club.role!=="member")&&<button className="text-button" onClick={()=>feedback("remove-comment",{id:comment.id})}>Delete</button>}</p>)}
        <Form label="Post" submit={async d=>{
          const submitted=draft;
          await action("comment",{id:item.id,body:value(d,"comment")});
          setDraft(current=>current===submitted?"":current);
        }}><label>Comment<input name="comment" value={draft} onChange={e=>setDraft(e.target.value)} required maxLength={1000}/></label></Form>
      </div>
      {error&&<p className="error" role="alert">{error}</p>}
    </div>
  </Container>;
}
export function Home({data,club,profile,action,start}:Shared&{club:Club}){
  const [older,setOlder]=useState<Feed|null>(null),[cursor,setCursor]=useState(""),[error,setError]=useState("");
  const [pageRevision,setPageRevision]=useState(0);
  useEffect(()=>{
    if(!cursor)return;
    let active=true;
    const reload=()=>void api<Feed>("feed",club.id,undefined,{cursor}).then(page=>{if(active)setOlder(page);}).catch(e=>{if(active){setOlder(null);setCursor("");setError(e.message);}});
    reload();
    const poll=setInterval(reload,8000);
    return()=>{active=false;clearInterval(poll);};
  },[club.id,cursor,pageRevision]);
  const updateActivity:Action=async(name,body)=>{
    const result=await action(name,body);
    if(cursor)setPageRevision(revision=>revision+1);
    return result as never;
  };
  const upcoming=data.occurrences.filter(item=>item.mine&&item.due>=data.today&&item.status==="scheduled"&&!item.completed);
  const today=upcoming.find(item=>item.due===data.today);
  const tomorrow=upcoming.find(item=>item.due>data.today);
  const meetup=data.meetups.find(item=>item.due>=data.today);
  const lifting=formatNumber(fromGrams(Number(data.totals.volume),profile.units));
  const distance=formatNumber(fromMillimeters(Number(data.totals.distance),profile.units),1);
  const feed=cursor?older?.items??[]:data.activity.items;
  const next=cursor?older?.next:data.activity.next;
  const firstName=profile.name.split(" ")[0];
  return <>
    <Header kicker={`${dayLabel(data.today,"cccc, LLLL d").toUpperCase()}  /  TRAIN TOGETHER`} title={`Welcome back, ${firstName}.`} description="Good company. Honest work." action={<Link href="/calendar" className="button"><Icon name="calendar" size={17}/>View calendar</Link>}/>
    <section className="hero">
      <div className="hero-art" aria-hidden><svg viewBox="0 0 440 260"><defs><pattern id="grid" width="16" height="16" patternUnits="userSpaceOnUse"><path d="M16 0H0v16" fill="none" stroke="currentColor" strokeWidth=".6"/></pattern></defs><path d="M35 20h365v220H35z" fill="url(#grid)" opacity=".28"/><g fill="none" stroke="currentColor"><circle cx="265" cy="123" r="100" opacity=".55"/><circle cx="265" cy="123" r="109" opacity=".3" strokeDasharray="2 5"/><path d="M265 6v235M145 123h235" opacity=".5"/><g transform="rotate(-22 261 124)"><path d="M98 120h310v8H98z" fill="#c2a369" opacity=".65"/><rect x="147" y="78" width="20" height="92" rx="5"/><rect x="172" y="67" width="25" height="114" rx="5"/><rect x="202" y="56" width="27" height="136" rx="6"/><rect x="277" y="56" width="27" height="136" rx="6"/><rect x="309" y="67" width="25" height="114" rx="5"/><rect x="339" y="78" width="20" height="92" rx="5"/><path d="M212 65v118m80-118v118" opacity=".45"/></g></g><text x="342" y="232" fill="currentColor" fontSize="10" fontFamily="monospace" letterSpacing="2">FIG. 01</text></svg></div>
      <div className="hero-content"><span className="hero-kicker"><i/> TODAY’S TRAINING</span><h2>{today?.title??(data.running?.title||"The work starts here.")}</h2>
      <p>{today?.prescription?today.prescription.exercises.map(item=>item.name).join(" · "):"A little better than yesterday. Pick a template or log your own session."}</p>
      {data.running?<Link href={`/train/session/${data.running.id}`} className="button button-gold"><Icon name="train"/>Resume workout <Icon name="arrow" size={15}/></Link>:
       <div className="actions"><Link href="/design" className="button button-gold"><Icon name="plus"/>Start workout <Icon name="arrow" size={15}/></Link>
       {today&&<button className="button button-hero-secondary" onClick={()=>void start(today.title,today.id).catch(e=>setError(e.message))}>Start scheduled workout</button>}</div>}
      </div>
    </section>
    {error&&<p className="error" role="alert">{error}</p>}
    <div className="section-line weekly-heading"><div><span className="eyebrow">THE CLUB IN NUMBERS</span><h2>This week</h2></div><span className="meta">{club.name} · Club-visible only</span></div>
    <div className="stat-grid">
      {[["check",`${data.totals.linked} / ${data.totals.planned}`,"Planned sessions completed"],["train",lifting,profile.units==="metric"?"Kilograms lifted":"Pounds lifted"],["progress",distance,profile.units==="metric"?"Kilometers run":"Miles run"],["record",data.totals.prs,"Personal records"]].map(([icon,amount,label])=><div className="card stat" key={icon}><Icon name={String(icon)}/><strong>{amount}</strong><span>{label}</span></div>)}
    </div>
    <details className="weekly-detail"><summary>See weekly totals by athlete</summary><table className="results"><thead><tr><th>Athlete</th><th>Done / planned</th><th>{profile.units==="metric"?"kg":"lb"}</th><th>{profile.units==="metric"?"km":"mi"} run</th><th>PRs</th></tr></thead><tbody>
      {data.weekly.map(row=><tr key={row.name}><td>{row.name}</td><td>{row.linked} / {row.planned}</td><td>{formatNumber(fromGrams(Number(row.volume),profile.units))}</td><td>{formatNumber(fromMillimeters(Number(row.distance),profile.units),1)}</td><td>{row.prs}</td></tr>)}
    </tbody></table></details>
    <div className="home-columns">
      <section><div className="section-line"><div><span className="eyebrow">THE CLUBHOUSE</span><h2>Club activity</h2></div><span className="tag"><i/> LIVE FEED</span></div>
        <div className="card feed">{cursor&&!older?<div className="empty" role="status">Loading older activity…</div>:feed.length?
          feed.map(item=>item.group?<article key={item.id} className="card-pad">
            <span className="eyebrow">GROUP SESSION · {dayLabel(item.group.due)}</span><h3>{item.title}</h3>
            {item.group.results.map(result=><ActivityPost key={result.id} item={result} club={club} profile={profile} action={updateActivity} grouped/>)}
          </article>:<ActivityPost key={item.id} item={item} club={club} profile={profile} action={updateActivity}/>):
          <Empty>{cursor?"No shared workouts on this page.":"No shared workouts yet. Finish a workout and share it to get the conversation started."}</Empty>}
        {cursor&&<button className="button feed-more" onClick={()=>{setOlder(null);setCursor("");}}>Back to latest activity</button>}
        {next&&<button className="button feed-more" onClick={()=>{setOlder(null);setCursor(next);}}>Load older activity</button>}</div>
      </section>
      <aside><div className="section-line"><div><span className="eyebrow">ON THE DOCKET</span><h2>Up next</h2></div></div><div className="card schedule-mini">
        {upcoming.slice(0,4).map(item=><div key={item.id}><time><b>{dayLabel(item.due,"d")}</b>{dayLabel(item.due,"LLL")}</time><div><strong>{item.title}</strong><small>{item.due===data.today?"Today":dayLabel(item.due)}</small></div><Link href="/calendar"><span className="sr-only">View calendar</span><Icon name="arrow" size={16}/></Link></div>)}
        {!upcoming.length&&<Empty>No upcoming workouts. Join a plan in Train.</Empty>}
        <Link className="text-link" href="/calendar">Open calendar <Icon name="arrow" size={16}/></Link>
      </div><div className="card note-card"><Icon name={meetup?"calendar":"record"}/><h3>{meetup?.title??"Built for the long run."}</h3>{meetup?<p>{dayLabel(meetup.due)} · {meetup.attending} going <Link className="text-link" href="/calendar">See meetup</Link></p>:<p>{tomorrow?"One session at a time adds up. Your plan is ready when you are.":"Put the next training day on the calendar before you call it a week."}</p>}</div></aside>
    </div>
    {data.members.length<=1&&<section className="card card-pad"><h2>Set up your club</h2><ul><li><Link href="/club">Create an invitation for a training partner</Link></li><li><Link href="/progress">Set your first goal</Link></li><li><Link href="/train">Plan your first training day</Link></li></ul></section>}
  </>;
}
export function Calendar({data,profile,startWeek,initialOccurrence,setWeek,action,start}:Shared&{startWeek:string;initialOccurrence?:string;setWeek:(week:string)=>void}){
  const [editingId,setEditing]=useState<string|null>(initialOccurrence??null),[error,setError]=useState(""),[creating,setCreating]=useState(false);
  const editing=data.occurrences.find(item=>item.id===editingId&&item.mine);
  const week=DateTime.fromISO(startWeek||data.today).startOf("week");
  const days=Array.from({length:7},(_,i)=>week.plus({days:i}));
  const forDay=(date:string)=>data.occurrences.filter(item=>item.due===date&&(item.mine||item.status==="scheduled"));
  const missed=data.occurrences.filter(item=>item.mine&&item.due<data.today&&!item.completed&&!item.started&&item.status==="scheduled");
  const meetups=data.meetups.filter(item=>item.due>=days[0].toISODate()!&&item.due<=days[6].toISODate()!);
  const changeWeek=(next:string)=>{setEditing(null);setError("");setWeek(next);};
  const session=(item:Occurrence)=>item.mine?<button className={`session-chip ${item.completed?"done":item.status==="skipped"?"skipped":""}`} onClick={()=>{setEditing(item.id);setError("");}}>{item.completed&&<Icon name="check" size={14}/>}<span>{item.title}{item.status==="skipped"?<small>Skipped</small>:item.partners&&!item.partners.mine?<small>Lifting with {item.partners.host}</small>:null}</span></button>:<span className="session-chip other">Training</span>;
  return <><Header kicker="PLAN TOGETHER" title="Training calendar" description="Make time for the work, and see when the club is training." action={<div className="actions"><Link href="/design" className="button button-primary"><Icon name="plus"/>Design a workout</Link><Link href="/train/templates" className="button">Browse templates</Link></div>}/>
    <div className="card calendar"><div className="calendar-toolbar"><div><div className="eyebrow">WEEK OF</div><h2>{week.toFormat("LLLL d")} – {week.plus({days:6}).toFormat("LLL d")}</h2></div><div className="week-controls"><button className="icon-button" aria-label="Previous week" onClick={()=>changeWeek(week.minus({weeks:1}).toISODate()!)}><Icon name="left"/></button><button className="button" onClick={()=>changeWeek("")}>Today</button><button className="icon-button" aria-label="Next week" onClick={()=>changeWeek(week.plus({weeks:1}).toISODate()!)}><Icon name="arrow"/></button></div></div>
    <table className="week-grid"><thead><tr><th scope="col">Athlete</th>{days.map(date=><th scope="col" key={date.toISODate()} className={date.toISODate()===data.today?"is-today":""}>{date.toFormat("ccc")}<strong>{date.toFormat("d")}</strong></th>)}</tr></thead><tbody>
      {[...data.members].sort((a,b)=>Number(b.id===profile.id)-Number(a.id===profile.id)).map(member=><tr key={member.id}><th scope="row"><span className="avatar">{member.initials||initials(member.name)}</span>{member.name.split(" ")[0]}</th>{days.map(date=><td key={date.toISODate()} className={date.toISODate()===data.today?"is-today":""}>{forDay(date.toISODate()!).filter(item=>item.athlete===member.id).map(item=><div key={item.id}>{session(item)}</div>)}</td>)}</tr>)}</tbody></table>
    <div className="mobile-agenda">{days.map(date=><section key={date.toISODate()} className={date.toISODate()===data.today?"is-today":""}><h3>{date.toFormat("ccc, LLL d")} {date.toISODate()===data.today&&<small>Today</small>}</h3>{forDay(date.toISODate()!).length?forDay(date.toISODate()!).map(item=><div key={item.id}><span>{item.mine?"You":data.members.find(member=>member.id===item.athlete)?.name}</span>{session(item)}</div>):<p className="meta">Nothing scheduled</p>}</section>)}</div></div>
    {editing&&<OccurrenceDetails key={`${editing.id}:${editing.version}`} occurrence={editing} today={data.today} members={data.members} profile={profile} action={action} start={start} close={()=>setEditing(current=>current===editing.id?null:current)}/>}
    <section className="card card-pad"><div className="section-line"><h2>Group meetups</h2><button className="button" aria-expanded={creating} onClick={()=>setCreating(!creating)}>{creating?"Close form":"Schedule a meetup"}</button></div>
    {creating&&<Form label="Invite the club" submit={async d=>{await action("meetup",{title:value(d,"title"),due:value(d,"date"),workout:meetupSource(d)});setCreating(false);}}>
      <div className="form-grid"><label>Meetup title<input name="title" required maxLength={100}/></label><label>Date<input name="date" type="date" min={data.today} defaultValue={data.today} required/></label><MeetupWorkout data={data}/></div>
      <p className="meta">An attached workout adds a personal calendar session for everyone going. Attendees log their own results and choose whether to share them. Attachments are shared with the attendees; coordinate precise locations privately.</p>
    </Form>}
    {meetups.length?meetups.map(item=><MeetupCard key={item.id} meetup={item} data={data} profile={profile} action={action} onError={setError}/>):<Empty>No group meetups this week.</Empty>}</section>
    {missed.length>0&&<section className="card card-pad"><h2>Missed sessions</h2><div className="missed">{missed.map(item=><div key={item.id}>{dayLabel(item.due)} {session(item)}</div>)}</div></section>}
    {error&&<p role="alert" className="error">{error}</p>}
  </>;
}
function meetupSource(form:FormData){
  const [kind,id]=value(form,"workout").split(":");
  return id?{kind,id}:null;
}
function MeetupWorkout({data,workout}:{data:Dashboard;workout?:Meetup["workout"]}){
  const selected=workout?.id?`${workout.kind}:${workout.id}`:"";
  const known=workout?.kind==="template"?data.templates.some(t=>t.id===workout.id):data.plans.some(p=>p.id===workout?.id);
  return <label>Attached workout<select name="workout" defaultValue={selected}>
    <option value="">Meetup only</option>
    {selected&&!known&&<option value={selected}>{workout?.name} (saved attachment)</option>}
    {data.templates.length>0&&<optgroup label="Templates">{data.templates.map(t=><option key={t.id} value={`template:${t.id}`}>{t.name}</option>)}</optgroup>}
    {data.plans.length>0&&<optgroup label="Existing plan sessions">{data.plans.map(p=><option key={p.id} value={`plan:${p.id}`}>{p.title} · v{p.version}</option>)}</optgroup>}
  </select></label>;
}
function MeetupCard({meetup,data,profile,action,onError}:{meetup:Meetup;data:Dashboard;profile:Profile;action:Action;onError:(message:string)=>void}){
  return <section className="meetup-card" aria-label={meetup.title}>
    <div className="section-line"><div><h3>{meetup.title}</h3><p className="meta">{dayLabel(meetup.due)} · {meetup.host} · {meetup.attending} going</p></div>
      {meetup.due>=data.today&&<div className="actions">{[true,false].map(attending=><button key={String(attending)} className="button" aria-pressed={meetup.my_rsvp===attending}
        onClick={()=>void action("rsvp",{id:meetup.id,attending}).catch(e=>onError(e.message))}>{attending?"Going":"Can’t go"}</button>)}</div>}</div>
    {meetup.workout&&<p>Group workout: {meetup.workout.name}</p>}
    {meetup.attendees.length>0&&<ul>{meetup.attendees.map(({id,name,result})=><li key={id}>{name}{result&&<>
      {" · "}{resultTotals(result,profile)||"Workout completed"}{id===profile.id&&<> · {result.visibility==="private"?"Only you can see this result":"Shared with the club"}
        {" · "}<Link href={`/train/session/${result.id}`}>View your workout</Link></>}
      {result.rows&&result.rows.length>0&&<details><summary>Logged results · {name}</summary><ul>{result.rows.map(row=><li key={row.id}>{row.exercise} · {row.kind==="strength"?
        `${row.reps} reps at ${formatTrainingLoad(Number(row.load),result.units)}`:
        `${row.distance} ${result.units==="metric"?"km":"mi"} in ${formatTime(Number(row.seconds))}`}</li>)}</ul></details>}
    </>}</li>)}</ul>}
    {meetup.mine&&meetup.due>data.today&&<details><summary>Change attached workout</summary><Form label="Save attached workout" submit={async d=>{
      const selected=meetupSource(d);
      if(selected?.id===meetup.workout?.id&&selected?.kind===meetup.workout?.kind)return;
      await action("meetup-workout",{id:meetup.id,workout:selected});
    }}><MeetupWorkout key={meetup.workout?.id??"none"} data={data} workout={meetup.workout}/></Form></details>}
  </section>;
}
function OccurrenceDetails({occurrence,today,members,profile,action,start,close}:Pick<Shared,"action"|"start"|"profile">&{occurrence:Occurrence;today:string;members:Dashboard["members"];close:()=>void}){
  const [error,setError]=useState(""),[overlap,setOverlap]=useState(false),[designing,setDesigning]=useState(false);
  const heading=useRevealHeading();
  const {id,title,due,original_due,completed,started,flexible,status,prescription,version,partners}=occurrence;
  const scheduled=status==="scheduled";
  const guest=partners&&!partners.mine;
  return <section className="card card-pad edit-occurrence"><div className="section-line"><h2 ref={heading} tabIndex={-1}>{title}</h2><button className="icon-button" aria-label="Close workout details" onClick={close}><Icon name="close"/></button></div>
    {status==="skipped"&&<span className="occurrence-status">Skipped</span>}
    <p>{dayLabel(due)}{due!==original_due&&` · originally ${dayLabel(original_due)}`}</p>
    {guest&&<p>Lifting with {partners.host}</p>}
    {partners?.mine&&partners.members.length>0&&<p>Lifting with {members.filter(member=>partners.members.includes(member.id)).map(member=>member.name).join(", ")}</p>}
    {prescription?.exercises.map((item,i)=><p key={i}>{item.name} · {item.kind==="strength"?`${item.sets} × ${item.reps}`:`${item.sets} segment(s)${item.seconds?` × ${item.seconds}s`:""}`}{item.load!==undefined&&` at ${formatTrainingLoad(item.load,prescription.units)}`}{item.effort!==undefined&&` · Target RPE ${item.effort}/10`}{item.source&&` · ${item.source}`}</p>)}
    {completed?<Link className="button" href={`/train/session/${completed}`}>View completed workout</Link>:started?<Link className="button" href={`/train/session/${started}`}>Resume workout</Link>:<>{scheduled&&<button className="button button-primary" onClick={()=>void start(title,id).catch(e=>setError(e.message))}>Start workout</button>}
    {!guest&&<Form label="Reschedule" submit={async d=>{try{await action("move",{id,due:value(d,"when"),version,future:d.has("future"),allowOverlap:d.has("overlap")});close();}catch(e){setOverlap(e instanceof APIError&&(e.details as {overlap?:boolean}|undefined)?.overlap===true);throw e;}}}>
      <label>New date<input name="when" type="date" min={flexible?today:undefined} required defaultValue={due}/></label>{!flexible&&<label className="checkline"><input type="checkbox" name="future"/>This and future occurrences</label>}
      {overlap&&<label className="checkline"><input type="checkbox" name="overlap"/>Schedule despite overlap</label>}</Form>}
    {scheduled&&<button className="button" onClick={()=>void (guest?action("rsvp",{id:partners.id,attending:false}):action(flexible?"remove-placement":"skip",{id,version})).then(close).catch(e=>setError(e.message))}>{guest||flexible?"Remove from calendar":"Skip session"}</button>}
    {scheduled&&!guest&&flexible&&due>=today&&prescription&&<button className="button" aria-expanded={designing} onClick={()=>setDesigning(!designing)}>Edit workout and lifting partners</button>}
    {designing&&<WorkoutDesigner placement={occurrence} close={()=>setDesigning(false)} members={members} today={today} profile={profile} action={action} start={start} onPlaced={()=>undefined}/>}</>}
    <details><summary>Copy to another date</summary><Form label="Copy session" submit={async d=>{await action("copy-occurrence",{id,due:value(d,"date"),allowOverlap:d.has("overlap")});close();}}>
      <label>Copy date<input name="date" type="date" min={today} required/></label><label className="checkline"><input type="checkbox" name="overlap"/>Schedule despite an existing workout</label>
    </Form></details>
    {error&&<p role="alert" className="error">{error}</p>}
  </section>;
}

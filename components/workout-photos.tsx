"use client";
import { useCallback,useEffect,useRef,useState,type ReactNode } from "react";
import { api } from "@/lib/client";
import { fromGrams,fromMillimeters } from "@/lib/domain";
import { prepareWorkoutPhoto,workoutPhotoLimit } from "@/lib/photo-image";
import type { PhotoWorkout,Profile,WorkoutPhoto } from "@/lib/view";
import { dayLabel,Form,formatNumber,Header,Link,State,value } from "./common";
import { WorkoutRecapSection } from "./workout-recap";

function PhotoImage({photo,large=false}:{photo:WorkoutPhoto;large?:boolean}){
  /* eslint-disable-next-line @next/next/no-img-element */
  return <img src={photo.url} alt={photo.caption||`Progress photo by ${photo.name}`} loading={large?"eager":"lazy"} referrerPolicy="no-referrer"/>;
}

export function PhotoGallery({photos,controls,workoutLinks=false,owner}:{photos:WorkoutPhoto[];controls?:(photo:WorkoutPhoto)=>ReactNode;workoutLinks?:boolean;owner?:string}){
  const [selected,setSelected]=useState<string>();
  const dialog=useRef<HTMLDialogElement>(null),opener=useRef<HTMLButtonElement|null>(null);
  const current=photos.find(photo=>photo.id===selected);
  useEffect(()=>{
    const viewer=dialog.current;
    if(current&&!viewer?.open)viewer?.showModal();
    if(!current&&viewer?.open)viewer.close();
  },[current]);
  if(!photos.length&&!selected)return null;
  return <><div className="photo-grid">{photos.map(photo=><figure key={photo.id}>
    <button type="button" className="photo-preview" aria-label={`View photo: ${photo.caption||photo.name}`} onClick={event=>{opener.current=event.currentTarget;setSelected(photo.id);}}>
      <PhotoImage photo={photo}/>
    </button>
    <figcaption>{photo.caption||"Progress photo"} · {photo.name} · {dayLabel(photo.taken_on,"LLL d, yyyy")}{photo.athlete===owner&&` · ${photo.visibility}`}
      {workoutLinks&&photo.workout&&<> · <Link href={`/train/session/${photo.workout}`}>View workout</Link></>}
    </figcaption>
    {controls?.(photo)}
  </figure>)}</div>
  <dialog ref={dialog} className="photo-viewer" aria-label="Photo viewer" onClose={()=>{setSelected(undefined);opener.current?.focus();}}>
    <button type="button" className="button" onClick={()=>dialog.current?.close()}>Close photo</button>
    {current&&<><PhotoImage photo={current} large/><p>{current.caption||"Progress photo"} · {current.name}</p></>}
  </dialog></>;
}

export function WorkoutPhotos({club,id,profile,own,revision,onChange}:{club:string;id:string;profile:Profile;own:boolean;revision?:string;onChange?:()=>Promise<void>}){
  const [workout,setWorkout]=useState<PhotoWorkout|null>(null),[error,setError]=useState("");
  const fetchPhotos=useCallback(()=>api<PhotoWorkout>("workout-photos",club,undefined,{id}),[club,id]);
  useEffect(()=>{
    let live=true;
    const load=()=>void fetchPhotos().then(data=>{if(live){setWorkout(data);setError("");}}).catch(e=>{if(live){setWorkout(null);setError(e.message);}});
    load();
    window.addEventListener("focus",load);
    const timer=setInterval(load,4*60_000);
    return()=>{live=false;clearInterval(timer);window.removeEventListener("focus",load);};
  },[fetchPhotos,revision]);
  const reload=async()=>{setWorkout(await fetchPhotos());setError("");void onChange?.().catch(()=>undefined);};
  if(!workout&&!own)return <State title={error?"Workout unavailable":"Opening shared workout…"}>{error&&<p>{error}</p>}</State>;
  const ownCount=workout?.photos.filter(photo=>photo.workout===id).length??0;
  return <>
    {!own&&workout&&<><Link href="/home" className="text-link back">Back to Home</Link>
      <Header kicker="CLUB WORKOUT" title={workout.title} description={`${workout.name} · ${dayLabel(workout.local_date,"cccc, LLLL d")}`}/>
      <p className="meta">{formatNumber(fromGrams(Number(workout.volume_g),profile.units),1)} {profile.units==="metric"?"kg":"lb"} work volume · {formatNumber(fromMillimeters(Number(workout.distance_mm),profile.units),2)} {profile.units==="metric"?"km":"mi"}</p>
      <section className="card card-pad"><WorkoutRecapSection club={club} id={id}/></section>
    </>}
    <section className="card card-pad"><h2>Workout photos</h2>
      {own&&<p className="meta">Up to {workoutPhotoLimit} photos. Only you can see them before you finish. Afterward, they follow the workout’s visibility.</p>}
      {error&&<p role="alert" className="error">{error}</p>}
      {own&&workout&&ownCount<workoutPhotoLimit&&<Form key={ownCount} label="Add photo" submit={async data=>{
        const file=data.get("image");
        if(!(file instanceof File)||!file.size)throw new Error("Choose a photo.");
        await api("upload-photo",club,{workout:id,caption:value(data,"caption"),data:await prepareWorkoutPhoto(file)});
        await reload();
      }}><div className="form-grid"><label>Workout photo<input name="image" type="file" accept="image/*" required/></label>
        <label>Caption (optional)<input name="caption" maxLength={100}/></label></div></Form>}
      {workout?.photos.length===0&&!own&&<p className="meta">No shared photos yet.</p>}
      <PhotoGallery photos={workout?.photos??[]} controls={photo=>photo.athlete===profile.id&&photo.workout===id&&
        <Form label="Delete photo" submit={async()=>{
          if(!window.confirm("Delete this photo permanently?"))return;
          await api("change-photo",club,{id:photo.id,visibility:null});await reload();
        }}/>} />
    </section>
  </>;
}

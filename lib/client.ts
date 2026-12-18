export class APIError extends Error {
  constructor(public status:number,message:string,public details?:unknown){super(message);}
}
export async function api<T=unknown>(action:string,club?:string,body?:object,query?:Record<string,string>):Promise<T> {
  const params=new URLSearchParams(query);
  if(club) params.set("club",club);
  const response=await fetch(`/api/${action}?${params}`,body===undefined?{cache:"no-store"}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const data=await response.json();
  if(!response.ok) throw new APIError(response.status,data.error,data.details);
  return data as T;
}
export function navigate(path:string){
  window.history.pushState(null,"",path);
  window.scrollTo(0,0);
}
export const wallClock=()=>Date.now();
function database():Promise<IDBDatabase> {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open("iron-training",1);
    request.onupgradeneeded=()=>request.result.createObjectStore("drafts");
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}
export async function local<T>(operation:"get"|"all"|"put"|"delete"|"clear",key?:string,value?:T):Promise<T|undefined>{
  const store=await database();
  return new Promise((resolve,reject)=>{
    const transaction=store.transaction("drafts",operation==="get"||operation==="all"?"readonly":"readwrite");
    const table=transaction.objectStore("drafts");
    const request=operation==="get"?table.get(key!):operation==="all"?table.getAll():operation==="put"?table.put(value,key!):operation==="delete"?table.delete(key!):table.clear();
    transaction.oncomplete=()=>{store.close();resolve(request.result as T|undefined);};
    transaction.onerror=()=>{store.close();reject(transaction.error);};
  });
}
export async function prepareOffline(){
  if(!("serviceWorker" in navigator)) return false;
  try {
    await navigator.serviceWorker.register("/worker.js");
    const registration=await navigator.serviceWorker.ready;
    const channel=new MessageChannel();
    return await new Promise<boolean>(resolve=>{
      channel.port1.onmessage=()=>{channel.port1.close();resolve(true);};
      setTimeout(()=>{channel.port1.close();resolve(false);},5000);
      registration.active?.postMessage({type:"prepare",assets:performance.getEntriesByType("resource").map(entry=>entry.name)},[channel.port2]);
    });
  } catch {return false;}
}

import { competitionRanks } from "./domain";

export const matchupEvents=["Adherence","Cardio improvement","Strict pull-ups","Relative lifting improvement","Rowing","Combined event"];
export function roundRobin(athletes:string[]){
  const ring:(string|null)[]=[...new Set(athletes)];
  if(ring.length<2)return [];
  if(ring.length%2)ring.push(null);
  return Array.from({length:ring.length-1},(_,round)=>{
    const pairs=ring.slice(0,ring.length/2).map((athlete,i)=>[athlete,ring[ring.length-1-i]] as const);
    ring.splice(1,0,ring.pop()!);
    return {round:round+1,event:matchupEvents[round%matchupEvents.length],pairs};
  });
}

export function uniqueDistance(workouts:{id:string;distance:number}[]){
  return [...new Map(workouts.map(w=>[w.id,w.distance])).values()].reduce((sum,n)=>sum+n,0);
}

export function rankPoints(scores:(number|null)[]){
  const values=scores.flatMap(score=>score===null?[]:[score]);
  const ranks=competitionRanks(values);
  return scores.map(score=>score===null?0:scores.length===1?100:100*(scores.length-ranks[values.indexOf(score)])/(scores.length-1));
}

export const standardCombine=[
  ["Bench press","tested-v1",1],["Back squat","tested-v1",1],["Deadlift","tested-v1",1],
  ["Strict pull-ups","strict-v1",1],["Broad jump","standing-v1",1],["400 m","measured-outdoor-v1",-1],
  ["Mile","measured-outdoor-v1",-1],["2K row","ergometer-v1",-1],["Farmer carry","fixed-load-v1",1],["Dead hang","strict-v1",1],
] as const;

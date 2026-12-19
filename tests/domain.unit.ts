import { describe,expect,it } from "vitest";
import { competitionRanks,estMax,fromGrams,fromMillimeters,goalProgress,intervalSeconds,roundLoad,toGrams,toMillimeters,weekBounds } from "../lib/domain";
import { exerciseUnits,formatTrainingLoad,planLifts,prepare,previousPlanLoad,type Exercise,type SetRow } from "../lib/training";
import { elapsedWorkoutSeconds,summarize } from "../lib/workout-math";
import { autoMapping,parseCSV,parseWorkouts } from "../lib/csv";
import { platesFor } from "../lib/plates";
import { adherence,attribute,playerCard,seasonScore } from "../lib/competition";
import { rankPoints,roundRobin,uniqueDistance } from "../lib/traditions";
import { groupFeedRows,type FeedRow } from "../lib/group-sessions";
import { placementInput,placementPartnersInput,templateInput } from "../lib/server/plans";

it("rejects inverted ranges in new designs and omits them from opened legacy prescriptions",()=>{
  const row:Exercise={name:"Bench press",kind:"strength",sets:1,reps:10,repsMax:8,rest:120,instructions:"Pause at the chest."};
  const design={name:"Bench",exercises:[row]};
  expect(templateInput.safeParse({...design,visibility:"private"}).success).toBe(false);
  expect(placementInput.safeParse({due:"2026-12-24",source:design}).success).toBe(false);
  const [set]=prepare([row],"imperial").rows;
  expect(set.targetReps).toBeUndefined();
  expect(set).toMatchObject({reps:10,instructions:row.instructions});
});

describe("workout placements",()=>{
  it("accepts a reusable template or a valid workout prescription for a calendar date",()=>{
    const due="2026-12-24";
    expect(placementInput.safeParse({due,source:{template:"00000000-0000-4000-8000-000000000001"}}).success).toBe(true);
    const source={name:"Easy run",exercises:[{name:"Run",kind:"cardio",sets:1,reps:5,rest:0,seconds:600}]};
    expect(placementInput.parse({due,source})).toMatchObject({due,source});
    expect(placementInput.safeParse({due,source:{...source,exercises:[]}}).success).toBe(false);
  });
  it("validates lifting partner ids and the optional revised workout prescription",()=>{
    const id="00000000-0000-4000-8000-000000000001", partner="00000000-0000-4000-8000-000000000002";
    expect(placementPartnersInput.parse({id,version:1,partners:[partner]})).toEqual({id,version:1,partners:[partner]});
    expect(placementPartnersInput.safeParse({id,version:1,partners:["not a member id"]}).success).toBe(false);
    expect(placementPartnersInput.safeParse({id,version:1,partners:Array(51).fill(partner)}).success).toBe(false);
    expect(placementPartnersInput.safeParse({id,version:1,partners:[],design:{name:"Lift",exercises:[]}}).success).toBe(false);
  });
});

describe("group session feed",()=>{
  it("keeps participant results inside one post without merging their identities",()=>{
    const at="2026-01-05T12:00:00.000Z";
    const row:FeedRow={id:"alex-workout",post_id:"meetup",post_at:at,group_title:"Together",group_due:"2026-01-05",
      title:"Together",local_date:"2026-01-05",visibility:"club",volume_g:"100",distance_mm:"0",performed_at:at,
      athlete:"alex",name:"Alex",initials:"AM",reactions:1,reacted:false,prs:[],comments:[]};
    const posts=groupFeedRows([row,{...row,id:"bea-workout",athlete:"bea",name:"Bea",volume_g:"200"},
      {...row,id:"solo",post_id:"solo",group_title:null,group_due:null}]);
    expect(posts.map(p=>p.item.id)).toEqual(["meetup","solo"]);
    expect(posts[0].item.group?.results.map(({id,athlete,volume_g})=>[id,athlete,volume_g]))
      .toEqual([["alex-workout","alex","100"],["bea-workout","bea","200"]]);
  });
});

describe("M3 club scoring",()=>{
  it("rotates byes and uses every pair only once",()=>{
    const rounds=roundRobin(["A","B","C","D","E"]);
    expect(rounds).toHaveLength(5);
    const pairs=rounds.flatMap(r=>r.pairs);
    expect(new Set(pairs.filter(pair=>pair.every(Boolean)).map(pair=>[...pair].sort().join(""))).size).toBe(10);
    expect(new Set(pairs.filter(pair=>pair.includes(null)).flat().filter(Boolean)).size).toBe(5);
  });
  it("awards shared ranked points, zero for missing scores and once-only distance",()=>{
    expect(rankPoints([12,12,5,null])).toEqual([100,100,100/3,0]);
    expect(uniqueDistance([{id:"run",distance:1000},{id:"run",distance:1000},{id:"bike",distance:2000}])).toBe(3000);
  });
});

describe("M2.1 competition scoring",()=>{
  it("uses the five frozen weights and normalizes when there are no due challenges",()=>{
    const scores={improvement:80,adherence:90,goals:50,absolute:75,challenges:100};
    expect(seasonScore(scores)).toEqual({score:78,provisional:false});
    expect(seasonScore({...scores,challenges:null})).toEqual({score:68/0.9,provisional:true});
    expect(seasonScore({...scores,challenges:null},true)).toEqual({score:68,provisional:false});
  });
  it("deduplicates committed occurrences and excludes future obligations",()=>{
    const due="2026-01-05",completed={id:"session",completed:true,exempt:false,due};
    expect(adherence([completed,completed,{...completed,id:"future",completed:false,due:"2026-01-06"}],due))
      .toEqual({completed:1,eligible:1,percent:100});
    expect(adherence([{...completed,exempt:true}],due).percent).toBeNull();
  });
  it("interpolates lower-is-better anchors and leaves missing attributes provisional",()=>{
    expect(attribute(1740,2400,1080)).toBe(50);
    expect(attribute(450,120,55)).toBe(0);
    const card=playerCard([{id:"mile",metric:"5k",protocol:"measured-outdoor-v1",value:1740,at:"2026-01-05",visibility:"club"}]);
    expect(card).toMatchObject({ovr:50,coverage:1,complete:false,archetype:"Engine"});
  });
});

const row: SetRow={id:"fixture",exercise:"Bench press",kind:"strength",type:"work",done:true,load:225,reps:5,rest:120,distance:0,seconds:0};
describe("training calculation contract",()=>{
  it("starts elapsed time only after Start and excludes paused time",()=>{
    const start="2026-07-01T12:00:00.000Z", stamp=Date.parse(start);
    expect(elapsedWorkoutSeconds(null,stamp+60000,0)).toBeNull();
    expect(elapsedWorkoutSeconds(start,stamp,0)).toBe(0);
    expect(elapsedWorkoutSeconds(start,stamp+12500,5000)).toBe(7);
  });
  it("keeps an entry's personal load when its movement is renamed to a canonical alias",()=>{
    const entry:Exercise={entryId:crypto.randomUUID(),name:"Strict pull-up",kind:"strength",sets:3,reps:5,rest:90};
    const prior={id:crypto.randomUUID(),exercises:[entry],load_overrides_g:{[entry.entryId!]:4500}};
    const renamed=planLifts([{...entry,name:"Strict pull-ups"}]);
    expect(previousPlanLoad(renamed[0],renamed,prior)).toBe(4500);
  });
  it("only counts successful work reps and separates estimated from tested maxes",()=>{
    const results=summarize({units:"imperial",rows:[row,row,row,{...row,type:"warmup"},{...row,reps:0},{...row,done:false}],restEnd:null,pausedAt:null,pausedMs:0,note:""});
    expect(fromGrams(results.volume,"imperial")).toBeCloseTo(3375);
    expect(results.observations).toHaveLength(1);
    expect(results.observations[0].protocol).toBe("estimated-v1");
    expect(fromGrams(results.observations[0].value,"imperial")).toBeCloseTo(262.5);
    expect(estMax(225,0)).toBeNull();
    expect(estMax(225,11)).toBeNull();
    const withBlank=summarize({units:"imperial",rows:[{...row,load:NaN,reps:5},{...row,kind:"cardio",distance:NaN,seconds:NaN}],restEnd:null,pausedAt:null,pausedMs:0,note:""});
    expect(withBlank.volume).toBe(0);
    expect(withBlank.distance).toBe(0);
    expect(withBlank.moving).toBe(0);
  });
  it("rounds scaled prescriptions to practical increments",()=>{
    expect([275,225,315].map(n=>roundLoad(n,.75))).toEqual([205,170,235]);
    expect(roundLoad(230,.75)).toBe(175);
    expect(intervalSeconds(420,1609.344,400,1)).toBeCloseTo(104.39);
  });
  it("maps benchmark display names to the stored workout metrics",()=>{
    const result=summarize({units:"imperial",rows:[{...row,exercise:"Strict overhead press"},{...row,exercise:"Strict pull-ups",load:0}],restEnd:null,pausedAt:null,pausedMs:0,note:""});
    expect(result.observations.map(o=>[o.metric,o.protocol])).toEqual([["overhead-press","estimated-v1"],["strict-pull-up","strict-v1"]]);
  });
  it("counts added weight in volume without creating a rep benchmark",()=>{
    const result=summarize({units:"imperial",rows:[{...row,exercise:"Strict pull-ups",load:25,reps:5},
      {...row,exercise:"Consecutive push-ups",load:10,reps:1,type:"tested"},{...row,exercise:"Strict pull-up",load:0,reps:8}],
      restEnd:null,pausedAt:null,pausedMs:0,note:""});
    expect(fromGrams(result.volume,"imperial")).toBeCloseTo(135);
    expect(result.observations).toEqual([{metric:"strict-pull-up",protocol:"strict-v1",attempt:"best",value:8}]);
  });
  it("round trips imperial through metric without early rounding",()=>{
    expect(fromGrams(toGrams(fromGrams(toGrams(225,"imperial"),"metric"),"metric"),"imperial")).toBeCloseTo(225,9);
    expect(fromMillimeters(toMillimeters(fromMillimeters(toMillimeters(1,"imperial"),"metric"),"metric"),"imperial")).toBe(1);
  });
  it("uses an exclusive local week across DST",()=>{
    expect(weekBounds("2026-03-08T09:00:00Z","America/Los_Angeles")).toEqual({date:"2026-03-02",start:"2026-03-02T08:00:00.000Z",end:"2026-03-09T07:00:00.000Z"});
  });
  it("checks lower-is-better goal progress and ties",()=>{
    expect(goalProgress(465,425,390)).toBeCloseTo(.533333);
    expect(goalProgress(null,425,390)).toBeNull();
    expect(goalProgress(465,500,390)).toBe(0);
    expect(competitionRanks([300,300,250])).toEqual([1,1,3]);
  });
});
describe("training utilities",()=>{
  it("formats metric loads to one decimal place without rounding the stored prescription",()=>{
    const movement={name:"Press",kind:"strength",sets:3,reps:5,load:100,rest:60} as const;
    const converted=exerciseUnits(movement,"imperial","metric");
    expect(converted.load).toBe(45.359);
    expect(formatTrainingLoad(converted.load!,"metric")).toBe("45.4 kg");
    expect(formatTrainingLoad(60,"metric")).toBe("60 kg");
    expect(formatTrainingLoad(0,"metric")).toBe("0 kg");
    expect(formatTrainingLoad(62.5,"imperial")).toBe("62.5 lb");
  });
  it("maps quoted CSV columns and retains work and warm-up rows",()=>{
    const csv='exercise,title,date,kind,reps,load,type,units\nBench press,"Monday, upper",2025-01-03,strength,5,135,warmup,lb\nBench press,"Monday, upper",2025-01-03,strength,5,225,work,lb\nRun,Thursday,2025-01-05,cardio,,,,kg';
    const result=parseWorkouts({csv,mapping:autoMapping(parseCSV(csv)[0])},"2025-01-06");
    expect(result.workouts.map(row=>row.title)).toEqual(["Monday, upper"]);
    expect(result.workouts[0].draft.rows.map(row=>row.type)).toEqual(["warmup","work"]);
    expect(result.errors).toEqual([{line:4,error:"Use lb/kg for strength or mi/km for cardio."}]);
  });
  it("chooses balanced plates within inventory without exceeding the target",()=>{
    expect(platesFor(225,45,[{weight:45,pairs:2},{weight:25,pairs:2}])).toEqual({achieved:225,plates:[{weight:45,pairs:2}]});
    expect(platesFor(224,45,[{weight:45,pairs:2},{weight:25,pairs:1}]).achieved).toBe(185);
  });
});

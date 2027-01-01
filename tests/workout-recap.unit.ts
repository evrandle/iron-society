import { afterEach,expect,it,vi } from "vitest";
import { completedExercises,generateWorkoutRecap,recapFacts } from "../lib/server/workout-recap";
import { blankRow,draft } from "../lib/training";

const bench={...blankRow({name:"Bench press",kind:"strength",sets:1,reps:5,load:100,rest:90}),done:true};
const workout=recapFacts(draft.parse({units:"imperial",rows:[
  bench,{...bench,id:crypto.randomUUID(),type:"warmup",load:40},
  {...bench,id:crypto.randomUUID(),exercise:"Custom label: private name",load:80},
  {...bench,id:crypto.randomUUID(),load:190,done:false}
],note:"Private note"}));
const facts={workout,units:{load:"lb",distance:"mi"},recent:[{volume:700,distance:0}],records:[],partners:0};
afterEach(()=>vi.unstubAllEnvs());

it("uses completed work and saved exercise names for analysis without including notes",()=>{
  expect(workout).toMatchObject({completed:3,volume:900,movements:[
    {movement:"Bench press",sets:1,reps:5,peakLoad:100},{movement:"Custom label: private name",sets:1,peakLoad:80}
  ]});
  expect(JSON.stringify(workout)).not.toContain("Private note");
});
it("produces contextual fake copy and keeps stats available without a configured provider",async()=>{
  vi.stubEnv("IRON_DEPLOYMENT","");
  vi.stubEnv("RENDER","");
  vi.stubEnv("IRON_LLM_MODE","fake");
  const fetcher=vi.fn();
  expect(await generateWorkoutRecap(facts,fetcher)).toMatchObject({
    analysis:expect.stringContaining("700 lb"),quips:[expect.stringContaining("Bench press")]
  });
  expect((await generateWorkoutRecap({...facts,workout:{...workout,volume:4625}},fetcher))?.analysis).toContain("4,625 lb");
  vi.stubEnv("IRON_DEPLOYMENT","production");
  expect(await generateWorkoutRecap(facts,fetcher)).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
});
it("lists saved exercise names in order, including warmups, without exposing instructions",()=>{
  const run={...blankRow({name:"Run",kind:"cardio",sets:1,reps:1,rest:0}),done:true,distance:3,seconds:1620};
  const rows=[...Array.from({length:5},()=>({...bench,id:crypto.randomUUID(),load:185})),run,
    {...bench,id:crypto.randomUUID(),exercise:"Barbell row",type:"warmup",load:50},
    {...bench,id:crypto.randomUUID(),exercise:"Private custom label",load:70},
    {...bench,id:crypto.randomUUID(),exercise:"Another private custom label",load:80,instructions:"Private cue"},
    {...bench,id:crypto.randomUUID(),exercise:"Deadlift",load:100},
    {...bench,id:crypto.randomUUID(),exercise:"Deadlift",load:110,reps:3},
    {...bench,id:crypto.randomUUID(),load:200,done:false}];
  expect(completedExercises(draft.parse({units:"imperial",rows}))).toEqual([
    {name:"Bench press",details:["5×5 @ 185 lb"]},{name:"Run",details:["3 mi · 27:00"]},
    {name:"Barbell row",details:["1×5 @ 50 lb (warm-up)"]},{name:"Private custom label",details:["1×5 @ 70 lb"]},
    {name:"Another private custom label",details:["1×5 @ 80 lb"]},{name:"Deadlift",details:["100 lb × 5","110 lb × 3"]}
  ]);
});
it("does not pair total cardio distance with only part of its duration",()=>{
  const run={...blankRow({name:"Run",kind:"cardio",sets:1,reps:1,rest:0}),done:true,distance:3,seconds:1620};
  const rows=[run,{...run,id:crypto.randomUUID(),distance:2,seconds:0}];
  expect(completedExercises(draft.parse({units:"imperial",rows}))).toEqual([{name:"Run",details:["3 mi · 27:00","2 mi"]}]);
});
it("reports completed distance-only cardio separately from timed totals",()=>{
  const run={...blankRow({name:"Run",kind:"cardio",sets:1,reps:1,rest:0}),done:true,distance:3,seconds:1620};
  const rows=[run,{...run,id:crypto.randomUUID(),distance:2,seconds:0}];
  expect(recapFacts(draft.parse({units:"imperial",rows}))).toMatchObject({
    distance:3,movingSeconds:1620,
    movements:[{movement:"Run",kind:"cardio",sets:2,distance:3,distanceSeconds:1620,untimedDistance:2,timeOnlySeconds:0}]
  });
});
it("excludes time-only segments from the time associated with a measured distance",()=>{
  const run={...blankRow({name:"Run",kind:"cardio",sets:1,reps:1,rest:0}),done:true,distance:3,seconds:1620};
  const rows=[run,{...run,id:crypto.randomUUID(),distance:0,seconds:600}];
  expect(recapFacts(draft.parse({units:"imperial",rows}))).toMatchObject({
    distance:3,movingSeconds:2220,
    movements:[{movement:"Run",kind:"cardio",sets:2,distance:3,distanceSeconds:1620,untimedDistance:0,timeOnlySeconds:600}]
  });
});
it("keeps the reps attached to the heaviest set and separates cardio movements",()=>{
  const run={...blankRow({name:"Run",kind:"cardio",sets:1,reps:1,rest:0}),done:true,distance:3,seconds:1620};
  const rows=[bench,{...bench,id:crypto.randomUUID(),reps:10,load:80},run,
    {...run,id:crypto.randomUUID(),exercise:"Bike",distance:9,seconds:1800}];
  expect(recapFacts(draft.parse({units:"imperial",rows})).movements).toEqual([
    {movement:"Bench press",kind:"strength",sets:2,reps:15,peakLoad:100,peakReps:5},
    {movement:"Run",kind:"cardio",sets:1,distance:3,distanceSeconds:1620,untimedDistance:0,timeOnlySeconds:0},
    {movement:"Bike",kind:"cardio",sets:1,distance:9,distanceSeconds:1800,untimedDistance:0,timeOnlySeconds:0}
  ]);
});
it("rotates recap styles and sends only fixed recent phrasing cues, not previous recap text",async()=>{
  vi.stubEnv("IRON_LLM_MODE","openai");
  vi.stubEnv("OPENAI_API_KEY","unit-key");
  const fetcher=vi.fn().mockResolvedValue(new Response(null,{status:503}));
  const random=vi.spyOn(Math,"random").mockReturnValueOnce(0).mockReturnValueOnce(0.99);
  try{
    const context={...facts,recentRecaps:[null,
      {analysis:"You logged a sensitive workout detail.",quips:["Private quip"]},
      {analysis:"Nice work!",quips:[]},
      {analysis:"Strong sessional performance.",quips:[]},
      {analysis:"Unmatched private opener.",quips:[]}]};
    await generateWorkoutRecap(context,fetcher);
    await generateWorkoutRecap(context,fetcher);
    const [first,second]=fetcher.mock.calls.map(([,request])=>JSON.parse(request.body));
    expect(JSON.parse(first.input)).toMatchObject({style:expect.any(String),avoidOpeners:["you logged","nice work"]});
    expect(JSON.parse(second.input).style).not.toBe(JSON.parse(first.input).style);
    expect(first.input).not.toMatch(/recentRecaps|sensitive workout detail|Private quip|Unmatched private opener/);
    expect(first.instructions).toContain("clubhouse ledger");
  }finally{random.mockRestore();}
});
it("shares the workout model override and falls back on a provider error or malformed recap",async()=>{
  vi.stubEnv("IRON_LLM_MODE","openai");
  vi.stubEnv("IRON_LLM_MODEL","test-model");
  vi.stubEnv("OPENAI_API_KEY","unit-key");
  const recap={analysis:"You logged 900 lb of work.",quips:["The ledger gets a workout too."]};
  const response=(value:object)=>Response.json({status:"completed",output:[
    {type:"message",content:[{type:"output_text",text:JSON.stringify(value)}]}
  ]});
  const fetcher=vi.fn().mockResolvedValueOnce(response(recap)).mockResolvedValueOnce(response({...recap,quips:[]}))
    .mockResolvedValueOnce(new Response(null,{status:503}));
  expect(await generateWorkoutRecap(facts,fetcher)).toEqual(recap);
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({
    model:"test-model",store:false,text:{format:{name:"workout_recap",strict:true}}
  });
  expect(JSON.parse(JSON.parse(fetcher.mock.calls[0][1].body).input).workout.movements).toEqual(workout.movements);
  expect(await generateWorkoutRecap(facts,fetcher)).toBeNull();
  expect(await generateWorkoutRecap(facts,fetcher)).toBeNull();
});

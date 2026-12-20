import { afterEach,expect,it,vi } from "vitest";
import { generateWorkoutRecap,recapFacts } from "../lib/server/workout-recap";
import { blankRow,draft } from "../lib/training";

const bench={...blankRow({name:"Bench press",kind:"strength",sets:1,reps:5,load:100,rest:90}),done:true};
const workout=recapFacts(draft.parse({units:"imperial",rows:[
  bench,{...bench,id:crypto.randomUUID(),type:"warmup",load:40},
  {...bench,id:crypto.randomUUID(),exercise:"Custom label: private name",load:80},
  {...bench,id:crypto.randomUUID(),load:190,done:false}
],note:"Private note"}));
const facts={workout,units:{load:"lb",distance:"mi"},recent:[{volume:700,distance:0}],records:[],partners:0};
afterEach(()=>vi.unstubAllEnvs());

it("uses only completed work for analysis, without notes or arbitrary labels",()=>{
  expect(workout).toMatchObject({completed:3,volume:900,movements:[
    {movement:"bench-press",sets:1,reps:5,peakLoad:100},{movement:"other strength",sets:1,peakLoad:80}
  ]});
  expect(JSON.stringify(workout)).not.toContain("Private note");
});
it("produces contextual fake copy and keeps stats available without a configured provider",async()=>{
  vi.stubEnv("IRON_DEPLOYMENT","");
  vi.stubEnv("RENDER","");
  vi.stubEnv("IRON_LLM_MODE","fake");
  const fetcher=vi.fn();
  expect(await generateWorkoutRecap(facts,fetcher)).toMatchObject({
    analysis:expect.stringContaining("700 lb"),quips:[expect.stringContaining("bench press")]
  });
  vi.stubEnv("IRON_DEPLOYMENT","production");
  expect(await generateWorkoutRecap(facts,fetcher)).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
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
  expect(await generateWorkoutRecap(facts,fetcher)).toBeNull();
  expect(await generateWorkoutRecap(facts,fetcher)).toBeNull();
});

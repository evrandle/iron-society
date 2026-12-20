import { afterEach,describe,expect,it,vi } from "vitest";
import { fakeWorkoutText,parseWorkoutText,textInput,workoutTextAvailable } from "../lib/server/workout-text";
import { applyTextResults,extractedText,mapWorkoutText } from "../lib/workout-text";
import { blankRow,maxWorkoutSets,prepare } from "../lib/training";

afterEach(()=>vi.unstubAllEnvs());
describe("workout notes",()=>{
  it("validates requests and extracted JSON",()=>{
    expect(textInput.safeParse({mode:"plan",text:"a".repeat(2001)}).success).toBe(false);
    expect(textInput.safeParse({mode:"log",text:"bench 100x5"}).success).toBe(false);
    const output=fakeWorkoutText("bench 5x5 @185","plan");
    expect(extractedText.safeParse(output).success).toBe(true);
    expect(extractedText.safeParse({...output,entries:[{...output.entries[0],load:"185"}]}).success).toBe(false);
    expect(extractedText.safeParse({...output,unexpected:true}).success).toBe(false);
  });
  it("maps catalog aliases, units, rest and flags incomplete fragments",()=>{
    const result=mapWorkoutText(fakeWorkoutText("bench 5x5 @185 lb rest 2 min, rows 3x10, 2 mi easy run; some lifts","plan"),"plan","metric");
    expect(result.exercises).toMatchObject([
      {name:"Bench press",sets:5,reps:5,load:83.915,rest:120},
      {name:"rows",sets:3,reps:10},
      {name:"Run",distance:3.218688,pace:"easy"}
    ]);
    expect(result.issues).toEqual(["Could not read: some lifts"]);
  });
  it("fills unchecked prescribed sets and appends extra sets without overwriting results",()=>{
    const entry={name:"Bench press",kind:"strength" as const,load:75,reps:4,rest:60,sets:2};
    const completed={...blankRow(entry),done:true};
    const unchecked=blankRow(entry);
    const {exercises,issues}=mapWorkoutText(fakeWorkoutText("bench 185x5,4; rows 135x10x3; 2 mi easy run","log"),"log","imperial");
    expect(issues).toHaveLength(1);
    const rows=applyTextResults([completed,unchecked],exercises,"imperial","imperial");
    expect(rows[0]).toBe(completed);
    expect(rows[1]).toMatchObject({id:unchecked.id,load:185,reps:5,done:true});
    expect(rows[2]).toMatchObject({exercise:"Bench press",load:185,reps:4,done:true});
    expect(rows.slice(3)).toHaveLength(3);
    expect(rows[5]).toMatchObject({exercise:"rows",load:135,reps:10,done:true});
  });
  it("matches equivalent Unicode names without conflating distinct or empty movement keys",()=>{
    const row=(name:string)=>blankRow({name,kind:"strength",sets:1,reps:5,rest:60});
    const original=["推举","深蹲 ２","--"].map(row);
    const prescribed=original.map(({exercise:name,kind})=>({name,kind}));
    const {exercises}=mapWorkoutText(fakeWorkoutText("深蹲 2 135x5; 卧推 100x4; !! 10x3","log"),"log","imperial",prescribed);
    expect(exercises.map(entry=>entry.name)).toEqual(["深蹲 ２","卧推","!!"]);
    const logged=applyTextResults(original,exercises,"imperial","imperial");
    expect(logged.map(({exercise,done})=>[exercise,done])).toEqual([
      ["推举",false],["深蹲 ２",true],["--",false],["卧推",true],["!!",true]
    ]);
  });
  it("previews only the sets that fit within a workout and flags omitted sets",()=>{
    for(const mode of ["plan","log"] as const){
      const notes=Array(7).fill(mode==="plan"?"bench 20x5 @185":"bench 185x5x20")
        .concat(Array(2).fill(mode==="plan"?"rows 15x10":"rows 135x10x15")).join("; ");
      const {exercises,issues}=mapWorkoutText(fakeWorkoutText(notes,mode),mode,"imperial");
      expect(exercises.map(entry=>entry.sets)).toEqual([20,20,20,20,20,20,20,15,5]);
      expect(issues).toContain("Some exercises or sets exceeded the workout limit and were not included.");
      const rows=mode==="plan"?prepare(exercises,"imperial").rows:applyTextResults([],exercises,"imperial","imperial");
      expect(rows).toHaveLength(maxWorkoutSets);
    }
  });
  it("retains overlapping and repeated flagged fragments in their original order",()=>{
    const notes="bench 185x5\nbench\nrows maybe\nbench";
    const result=mapWorkoutText(fakeWorkoutText(notes,"log"),"log","imperial",[],notes);
    expect(result.exercises).toMatchObject([{name:"Bench press",load:185,reps:5}]);
    expect(result.unapplied).toEqual(["bench","rows maybe","bench"]);
  });
  it("retains a rejected exercise when only its whitespace-normalized quote matches",()=>{
    const text="bench 185x5; 2 mi\t easy run";
    const extracted=fakeWorkoutText(text,"log");
    extracted.entries[1].source="  2 mi easy run  ";
    const result=mapWorkoutText(extracted,"log","imperial",[],text);
    expect(result.exercises).toHaveLength(1);
    expect(result.unapplied).toEqual(["  2 mi easy run  "]);
  });
  it("replays clarification replies against the original notes without duplicating parsed entries",async()=>{
    vi.stubEnv("IRON_LLM_MODE","fake");
    const input={mode:"log" as const,text:"bench 185x5; 2 mi easy run; unclear rows"};
    const initial=await parseWorkoutText(input,"imperial");
    const replies=["The run took 20 minutes."];
    const partial=await parseWorkoutText({...input,clarification:{previous:initial,replies}},"imperial");
    expect(partial.unapplied).toEqual(["unclear rows"]);
    const clarification={previous:partial,replies:[...replies,"unclear rows means barbell row 135x10x3"]};
    const resolved=await parseWorkoutText({...input,clarification},"imperial");
    expect(resolved.issues).toEqual([]);
    expect(resolved.exercises).toMatchObject([
      {name:"Bench press",load:185,reps:5},
      {name:"Run",distance:2,seconds:1200},
      {name:"Barbell row",sets:3,load:135,reps:10}
    ]);
    const log={...input,workout:"123e4567-e89b-42d3-a456-426614174000"};
    expect(textInput.safeParse({...log,clarification}).success).toBe(true);
    expect(textInput.safeParse({...log,clarification:{...clarification,replies:["  "]}}).success).toBe(false);
    expect(textInput.safeParse({...log,clarification:{...clarification,replies:["a".repeat(1001)]}}).success).toBe(false);
  });
  it("uses strict OpenAI Responses output and does not expose provider errors",async()=>{
    vi.stubEnv("IRON_LLM_MODE","openai");vi.stubEnv("OPENAI_API_KEY","test-key");vi.stubEnv("IRON_LLM_MODEL","");
    const input={mode:"plan" as const,text:"bench 5x5 @185; ambiguous lift"};
    const fetcher=vi.fn<typeof fetch>().mockResolvedValue(Response.json({status:"completed",output:[
      {type:"message",content:[{type:"output_text",text:JSON.stringify({...fakeWorkoutText(input.text,input.mode),
        issues:["ambiguous lift","Interpreted the load as pounds.","}]}]}]"]})}]}
    ]}));
    const result=await parseWorkoutText(input,"imperial",[],fetcher);
    expect(result.exercises[0]).toMatchObject({name:"Bench press",load:185});
    expect(result.issues).toEqual(["Could not read: ambiguous lift"]);
    const [url,request]=fetcher.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(JSON.parse(request!.body as string)).toMatchObject({model:"gpt-5.6-sol",store:false,text:{format:{strict:true,type:"json_schema"}}});
    const clarification={previous:result,replies:["The second exercise was a strict press.","Use 65 pounds."]};
    fetcher.mockResolvedValueOnce(Response.json({status:"completed",output:[
      {type:"message",content:[{type:"output_text",text:JSON.stringify(fakeWorkoutText("bench 5x5 @185; strict overhead press 3x5 @65",input.mode))}]}
    ]}));
    await parseWorkoutText({...input,clarification},"imperial",[],fetcher);
    expect(JSON.parse(JSON.parse(fetcher.mock.calls[1][1]!.body as string).input)).toMatchObject(JSON.parse(JSON.stringify({text:input.text,clarification})));
    fetcher.mockResolvedValue(Response.json({error:"private provider detail"},{status:400}));
    await expect(parseWorkoutText(input,"imperial",[],fetcher)).rejects.toMatchObject({status:502,message:"Couldn't convert these workout notes. Try again or enter the workout manually."});
    vi.stubEnv("OPENAI_API_KEY","");vi.stubEnv("IRON_LLM_MODE","fake");vi.stubEnv("IRON_DEPLOYMENT","production");
    expect(workoutTextAvailable()).toBe(false);
  });
});

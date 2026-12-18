const action={coaching:"coaching-job",strava:"connection-job"}[process.argv[2]];
const token=process.env.IRON_JOB_TOKEN;
const base=URL.parse(process.env.IRON_JOB_URL??"");
if(!action||!token||base?.protocol!=="https:"||base.username||base.password){
  throw new Error("Render job requires an action, HTTPS service URL and bearer token.");
}
const response=await fetch(new URL(`/api/${action}`,base),{
  method:"POST",headers:{Authorization:`Bearer ${token}`},redirect:"error",signal:AbortSignal.timeout(230_000),
}).catch(()=>null);
if(!response?.ok)throw new Error(response?`Render job failed (HTTP ${response.status}).`:"Render job could not reach the web service.");
console.info("Render job completed.");

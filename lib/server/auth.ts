import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { db, now, Problem, transaction } from "./db";
import { deliverLoginCode,emailLoginAvailable } from "./email";

export const demoAthletes = [
  { name:"Alex Morgan", email:"alex@iron.example", initials:"AM" },
  { name:"Bea Santos", email:"bea@iron.example", initials:"BS" },
  { name:"Cal Turner", email:"cal@iron.example", initials:"CT" },
  { name:"Dani Park", email:"dani@iron.example", initials:"DP" },
  { name:"Eli Cross", email:"eli@iron.example", initials:"EC" },
  { name:"Frankie Jones", email:"frankie@iron.example", initials:"FJ" }
];
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const token = () => randomBytes(32).toString("base64url");
export function isDemoEmail(email: string) {
  return process.env.IRON_DEMO === "1" && demoAthletes.some((athlete) => athlete.email === email);
}
export async function throttle(bucket: string, max: number, windowMs: number, client:Pick<typeof db,"query">=db) {
  const { rows:[row] } = await client.query(
    `insert into auth_limits(bucket,time_window) values($1,$2) on conflict(bucket,time_window)
     do update set hits=auth_limits.hits+1 returning hits`, [digest(bucket),Math.floor(now().getTime()/windowMs)]);
  if(row.hits > max) throw new Problem(429,"Too many requests. Try again later.");
}
const maxCodeTries=5;
export async function sendCode(email: string) {
  if(!emailLoginAvailable())throw new Problem(503,"Email delivery is unavailable.");
  const makeCode=()=>String(randomInt(0,1000000)).padStart(6,"0");
  if(process.env.IRON_EMAIL_MODE==="sandbox"){
    await throttle(`email:${email}`,5,3600000);
    const code=makeCode();
    await transaction(async client=>{
      await client.query(
        `insert into email_codes(email,digest,expires_at) values($1,$2,$3)
         on conflict(email) do update set digest=excluded.digest,expires_at=excluded.expires_at,tries=0`,
        [email,digest(email+":"+code),new Date(now().getTime()+600000)]);
      await client.query("delete from email_code_deliveries where email=$1",[email]);
    });
    await deliverLoginCode(email,code);
    return "sent";
  }
  const id=randomUUID();
  const code=await transaction(async client=>{
    const at=now();
    const {rows:[previous]}=await client.query(
      `insert into email_codes(email,digest,expires_at) values($1,'',$2)
       on conflict(email) do update set email=excluded.email returning digest,expires_at,tries`,[email,at]);
    await client.query("delete from email_code_deliveries where email=$1 and expires_at<=$2",[email,at]);
    const {rows}=await client.query<{digest:string;expires_at:Date}>("select digest,expires_at from email_code_deliveries where email=$1",[email]);
    const active=new Set(rows.map(row=>row.digest));
    if(previous.expires_at>at)active.add(previous.digest);
    if(active.size&&previous.tries>=maxCodeTries){
      const expires=Math.max(+previous.expires_at,...rows.map(row=>+row.expires_at));
      const minutes=Math.ceil((expires-+at)/60_000);
      throw new Problem(429,`Too many attempts, try again in ${minutes} ${minutes===1?"minute":"minutes"}.`);
    }
    await throttle(`email:${email}`,5,3600000,client);
    if(!active.size&&previous.tries)await client.query("update email_codes set tries=0 where email=$1",[email]);
    let code:string,hash:string;
    do {
      code=makeCode();
      hash=digest(email+":"+code);
    }while(active.has(hash));
    await client.query("insert into email_code_deliveries(id,email,digest,expires_at) values($1,$2,$3,$4)",
      [id,email,hash,new Date(+at+600000)]);
    return code;
  });
  const delivery=await deliverLoginCode(email,code);
  if(delivery==="rejected"){
    await db.query("delete from email_code_deliveries where id=$1",[id]);
    throw new Problem(503,"We couldn't send a sign-in code. Try again later.");
  }
  return delivery;
}
export async function login(email: string, code: string | null) {
  if (code === null && !isDemoEmail(email)) throw new Problem(403,"Demo sign-in is not available.");
  const verified = await transaction(async (client) => {
    if(code !== null) {
      const { rows:[challenge] } = await client.query("select * from email_codes where email=$1 for update",[email]);
      if(!challenge||challenge.tries>=maxCodeTries)return null;
      const at=now(),hash=digest(email+":"+code);
      if(!(challenge.expires_at>at&&challenge.digest===hash)&&!(await client.query(
        "select 1 from email_code_deliveries where email=$1 and digest=$2 and expires_at>$3",[email,hash,at])).rowCount){
        await client.query("update email_codes set tries=tries+1 where email=$1",[email]);
        return null;
      }
      await client.query("delete from email_codes where email=$1",[email]);
    }
    const { rows:[athlete] } = await client.query(
      "insert into athletes(email,name) values($1,$2) on conflict(email) do update set email=excluded.email returning id",
      [email,email.split("@")[0]]);
    const session = token();
    await client.query("insert into logins values($1,$2,$3)",[digest(session),athlete.id,new Date(+now()+30*86400000)]);
    return session;
  });
  if(!verified) throw new Problem(403,"That verification code is invalid or expired.");
  return verified;
}
export async function viewer(session: string | undefined) {
  if(!session) return null;
  const { rows:[actor] } = await db.query(
    `select a.* from logins l join athletes a on a.id=l.athlete where l.digest=$1 and l.expires_at>$2`,
    [digest(session),now()]);
  return actor ?? null;
}
export async function logout(session: string | undefined) {
  if(session) await db.query("delete from logins where digest=$1",[digest(session)]);
}

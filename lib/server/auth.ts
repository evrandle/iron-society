import { createHash, randomBytes, randomInt } from "node:crypto";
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
export async function throttle(bucket: string, max: number, windowMs: number) {
  const { rows:[row] } = await db.query(
    `insert into auth_limits(bucket,time_window) values($1,$2) on conflict(bucket,time_window)
     do update set hits=auth_limits.hits+1 returning hits`, [digest(bucket),Math.floor(now().getTime()/windowMs)]);
  if(row.hits > max) throw new Problem(429,"Too many requests. Try again later.");
}
export async function sendCode(email: string) {
  if(!emailLoginAvailable())throw new Problem(503,"Email delivery is unavailable.");
  await throttle(`email:${email}`,5,3600000);
  const code = String(randomInt(0,1000000)).padStart(6,"0");
  const sandbox=process.env.IRON_EMAIL_MODE==="sandbox";
  if(!sandbox&&!await deliverLoginCode(email,code))throw new Problem(503,"We couldn't send a sign-in code. Try again later.");
  await db.query(
    `insert into email_codes(email,digest,expires_at) values($1,$2,$3)
     on conflict(email) do update set digest=excluded.digest,expires_at=excluded.expires_at,tries=0`,
    [email,digest(email+":"+code),new Date(now().getTime()+600000)]);
  if(sandbox)await deliverLoginCode(email,code);
}
export async function login(email: string, code: string | null) {
  if (code === null && !isDemoEmail(email)) throw new Problem(403,"Demo sign-in is not available.");
  const verified = await transaction(async (client) => {
    if(code !== null) {
      const { rows:[challenge] } = await client.query("select * from email_codes where email=$1 for update",[email]);
      if(!challenge || +challenge.expires_at <= +now() || challenge.tries>=5) return null;
      if(challenge.digest !== digest(email+":"+code)) {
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

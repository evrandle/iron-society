import { z } from "zod";
import type { PoolClient } from "pg";
import { stopMemberConnections } from "./connections";
import { db, now, Problem, transaction } from "./db";
import { digest, throttle, token } from "./auth";
import { deliverInvite } from "./email";
import { clearSmsPhone } from "./sms-phones";
import { sharing, units, uuid } from "../training";
import type { InvitationPreview } from "../view";

export type ClubContext = { id:string; name:string; timezone:string; role:"owner"|"commissioner"|"member"; athlete:string };
const timezone = z.string().max(80).refine((zone) => {
  try { new Intl.DateTimeFormat("en",{timeZone:zone}); return true; } catch { return false; }
});
export const profileInput = z.object({ name:z.string().trim().min(1).max(70), initials:z.string().trim().max(3),
  timezone, units, days:z.array(z.number().int().min(1).max(7)).max(7), sharing });
export const clubInput = z.object({ name:z.string().trim().min(1).max(70), timezone });
export const membershipInput = z.object({ athlete:uuid, operation:z.enum(["member","commissioner","remove","transfer"]) });
export async function clubsFor(athlete: string,client:Pick<typeof db,"query">=db): Promise<ClubContext[]> {
  const { rows } = await client.query<ClubContext>(
    `select c.*,m.role,m.athlete from clubs c join memberships m on m.club=c.id
     where m.athlete=$1 and m.status='active' order by m.created_at,c.id`,[athlete]);
  return rows;
}
export async function clubFor(athlete: string, club: string) {
  const context = (await clubsFor(athlete)).find((item)=>item.id===club);
  if(!context) throw new Problem(403,"You no longer have access to this club.");
  return context;
}
export async function updateProfile(actor: string, input:z.infer<typeof profileInput>) {
  await db.query(`update athletes set name=$2,initials=$3,timezone=$4,units=$5,days=$6,sharing=$7,onboarded=true where id=$1`,
    [actor,input.name,input.initials,input.timezone,input.units,input.days,input.sharing]);
}
export async function createClub(athlete: string,input:z.infer<typeof clubInput>) {
  return transaction(async(client)=>{
    const { rows:[club] }=await client.query("insert into clubs(name,timezone) values ($1,$2) returning id",[input.name,input.timezone]);
    await client.query("insert into memberships(club,athlete,role) values($1,$2,'owner')",[club.id,athlete]);
    return club;
  });
}
export async function previewInvite(raw:string,actor:{id:string;email:string}|null):Promise<InvitationPreview|null> {
  const {rows:[invite]}=await db.query<{name:string;club:string;recipient:string|null;accepted_by:string|null;expires_at:Date}>(
    `select c.name,c.id club,i.recipient,i.accepted_by,i.expires_at from invites i join clubs c on c.id=i.club
     where i.digest=$1 and ((i.revoked_at is null and i.accepted_by is null and i.expires_at>$2)
       or (i.accepted_by=$3 and exists(select 1 from memberships m where m.club=i.club and m.athlete=$3 and m.status='active')))`,
    [digest(raw),now(),actor?.id??null]);
  if(!invite)return null;
  const status=invite.accepted_by?"accepted":actor&&invite.recipient&&invite.recipient!==actor.email?"wrong-account":"available";
  return {name:invite.name,status,expires_at:invite.expires_at.toISOString(),memberClub:status==="accepted"?invite.club:null};
}
export async function createInvite(context:ClubContext,recipient?:string) {
  if(context.role==="member") throw new Problem(403,"Only an owner or commissioner can invite members.");
  await throttle(`invites:${context.athlete}`,20,3600000);
  const raw=token();
  const {rows:[invite]}=await db.query(
    "insert into invites(club,inviter,digest,recipient,expires_at) values($1,$2,$3,$4,$5) returning id,expires_at",
    [context.id,context.athlete,digest(raw),recipient??null,new Date(+now()+7*86400000)]);
  const path=`/invite/${raw}`;
  const delivery=recipient?await deliverInvite(recipient,context.name,path):undefined;
  return {...invite,path,delivery};
}
export async function acceptInvite(athlete:string,email:string,raw:string) {
  return transaction(async(client)=>{
    const {rows:[invite]}=await client.query("select * from invites where digest=$1 for update",[digest(raw)]);
    if(!invite) throw new Problem(410,"This invitation is unavailable.");
    if(invite.accepted_by===athlete) {
      const {rowCount}=await client.query("select 1 from memberships where club=$1 and athlete=$2 and status='active'",[invite.club,athlete]);
      if(rowCount) return {id:invite.club};
      throw new Problem(403,"You no longer have access to this club.");
    }
    if(invite.accepted_by || invite.revoked_at || +invite.expires_at<=+now() || (invite.recipient && invite.recipient!==email)) {
      throw new Problem(410,"This invitation is unavailable.");
    }
    await client.query("insert into memberships(club,athlete) values($1,$2) on conflict(club,athlete) do update set status='active'",[invite.club,athlete]);
    await client.query("update invites set accepted_by=$2 where id=$1",[invite.id,athlete]);
    return {id:invite.club};
  });
}
export async function revokeInvite(context:ClubContext,id:string) {
  if(context.role==="member") throw new Problem(403,"Only an owner or commissioner can revoke invitations.");
  await db.query("update invites set revoked_at=$3 where id=$1 and club=$2 and accepted_by is null",[id,context.id,now()]);
}
async function removeMembership(client:PoolClient,club:string,athlete:string){
  await client.query("select id from athletes where id=$1 for update",[athlete]);
  await client.query("update memberships set status='removed',role='member' where club=$1 and athlete=$2",[club,athlete]);
  if(!(await client.query("select 1 from memberships where athlete=$1 and status='active'",[athlete])).rowCount)
    await clearSmsPhone(client,athlete);
  await stopMemberConnections(client,club,athlete);
  await client.query("update workouts set status='discarded' where club=$1 and athlete=$2 and status='active'",[club,athlete]);
  await client.query("update invites set revoked_at=$3 where club=$1 and inviter=$2 and accepted_by is null and revoked_at is null",[club,athlete,now()]);
}
export async function manageMember(context:ClubContext,input:z.infer<typeof membershipInput>) {
  if(context.role!=="owner" || input.athlete===context.athlete) throw new Problem(403,"Only the owner can manage another member.");
  return transaction(async(client)=>{
    await client.query("select id from clubs where id=$1 for update",[context.id]);
    const {rows}=await client.query("select athlete,role from memberships where club=$1 and athlete=any($2::uuid[]) and status='active'",[context.id,[context.athlete,input.athlete]]);
    if(rows.length!==2 || !rows.some(row=>row.athlete===context.athlete&&row.role==="owner")) throw new Problem(409,"Membership changed. Refresh to continue.");
    if(input.operation==="transfer") {
      await client.query("update memberships set role='commissioner' where club=$1 and athlete=$2",[context.id,context.athlete]);
      await client.query("update memberships set role='owner' where club=$1 and athlete=$2",[context.id,input.athlete]);
    } else if(input.operation==="remove") {
      await removeMembership(client,context.id,input.athlete);
    } else {
      await client.query("update memberships set role=$3 where club=$1 and athlete=$2",[context.id,input.athlete,input.operation]);
    }
  });
}
export async function leaveClub(c:ClubContext) {
  return transaction(async client=>{
    await client.query("select id from clubs where id=$1 for update",[c.id]);
    const {rows:[current]}=await client.query("select role from memberships where club=$1 and athlete=$2 and status='active'",[c.id,c.athlete]);
    if(!current)return;
    if(current.role==="owner")throw new Problem(409,"Transfer ownership before leaving.");
    await removeMembership(client,c.id,c.athlete);
  });
}
export async function eraseAccount(athlete:string,address:string) {
  return transaction(async client=>{
    await client.query("select id from athletes where id=$1 for update",[athlete]);
    await client.query("select c.id from clubs c join memberships m on m.club=c.id where m.athlete=$1 and m.status='active' order by c.id for update of c",[athlete]);
    if((await client.query("select 1 from memberships where athlete=$1 and role='owner' and status='active'",[athlete])).rowCount)
      throw new Problem(409,"Transfer ownership of your clubs before deleting this account.");
    await client.query("update memberships set status='removed',role='member' where athlete=$1",[athlete]);
    await client.query("delete from email_codes where email=$1",[address]);
    await client.query("delete from invites where inviter=$1 or recipient=$2",[athlete,address]);
    await client.query(`delete from connection_events e using training_connections c where c.athlete=$1 and c.external_owner=e.owner_id
      and not exists(select 1 from training_connections other where other.external_owner=e.owner_id and other.athlete<>$1 and other.status='active')`,[athlete]);
    await client.query("delete from connection_states where athlete=$1",[athlete]);
    await client.query("delete from training_connections where athlete=$1",[athlete]);
    await client.query(`update coaching_reports r set sources=array(select unnest(r.sources) except select id from workouts where athlete=$1), style=null
      where exists(select 1 from workouts w where w.athlete=$1 and w.id=any(r.sources))`,[athlete]);
    await clearSmsPhone(client,athlete);
    for(const table of ["logins","sms_receipts","comments","reactions","group_rsvps","group_workouts","plan_votes","operation_receipts","favorites","season_entries","club_event_entries","club_awards","progress_photos","coaching_feedback","coaching_proposals","coaching_preferences","observations","goals","workouts","occurrences","templates","enrollments"]){
      const column=table==="group_workouts"?"host":"athlete";
      if(table==="group_workouts")await client.query("delete from group_rsvps where group_workout in(select id from group_workouts where host=$1)",[athlete]);
      await client.query(`delete from ${table} where ${column}=$1`,[athlete]);
    }
    await client.query("update athletes set email=concat('deleted-',id::text,'@invalid.example'),name='Deleted member',initials='',days='{}',units='imperial',timezone='UTC',sharing='private',onboarded=false where id=$1",[athlete]);
  });
}

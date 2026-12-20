import { expect,test,type Page } from "@playwright/test";
import { createHash,randomUUID } from "node:crypto";
import pg from "pg";
import type { Bootstrap } from "../lib/view";

const heading=(page:Page,name:string)=>page.getByRole("heading",{name,exact:true});
const button=(page:Page,name:string)=>page.getByRole("button",{name,exact:true});
const bootstrap=async(page:Page)=>(await (await page.request.get("/api/bootstrap")).json()) as Bootstrap;
const write=(page:Page,action:string,club:string,data:object={})=>page.request.post(`/api/${action}?club=${club}`,{data});
const visitClub=async(page:Page,width:number)=>{
  if(width===360)await button(page,"More").click();
  await page.getByRole("link",{name:"Clubhouse",exact:true}).click();
};

test("leaving the last active club clears the SMS link and pending code",async({page,baseURL})=>{
  const db=new pg.Client({connectionString:process.env.DATABASE_URL??"postgresql://iron:iron_local@127.0.0.1:54328/iron_society"});
  await db.connect();
  const athlete=randomUUID(),clubs=[randomUUID(),randomUUID()],session=randomUUID();
  try{
    await db.query("insert into athletes(id,email,name,onboarded) values($1,$2,'SMS member',true)",[athlete,`${athlete}@example.test`]);
    await db.query("insert into clubs(id,name) select unnest($1::uuid[]),'SMS membership test'",[clubs]);
    await db.query("insert into memberships(club,athlete) select unnest($1::uuid[]),$2",[clubs,athlete]);
    await db.query("insert into logins(digest,athlete,expires_at) values($1,$2,now()+interval '1 hour')",
      [createHash("sha256").update(session).digest("hex"),athlete]);
    await db.query("insert into sms_phones(athlete,phone) values($1,'+12025550191')",[athlete]);
    await db.query("insert into sms_challenges(athlete,id,phone,digest,expires_at) values($1,$2,'+12025550191','test',now()+interval '10 minutes')",[athlete,randomUUID()]);
    await page.context().addCookies([{name:"iron_login",value:session,url:baseURL!}]);
    const smsState=async()=>(await db.query(`select exists(select 1 from sms_phones where athlete=$1) as linked,
      exists(select 1 from sms_challenges where athlete=$1) as pending`,[athlete])).rows[0];
    expect((await write(page,"leave",clubs[0])).status()).toBe(200);
    expect(await smsState()).toEqual({linked:true,pending:true});
    expect((await write(page,"leave",clubs[1])).status()).toBe(200);
    expect(await smsState()).toEqual({linked:false,pending:false});
  }finally{
    await db.query("delete from clubs where id=any($1::uuid[])",[clubs]);
    await db.query("delete from athletes where id=$1",[athlete]);
    await db.end();
  }
});

for(const width of [360,1440]){
  test(`onboarding, invitations and membership at ${width}px`,async({browser,baseURL})=>{
    test.setTimeout(90000);
    const contexts=await Promise.all([1,2,3].map(()=>browser.newContext({baseURL,viewport:{width,height:900}})));
    try{
      const [owner,member,outsider]=await Promise.all(contexts.map(context=>context.newPage()));
      const email=`founder-${randomUUID()}@example.test`,code="613907";
      const db=new pg.Pool({connectionString:process.env.DATABASE_URL??"postgresql://iron:iron_local@127.0.0.1:54328/iron_society"});
      try{
        const hash=createHash("sha256").update(email+":"+code).digest("hex");
        const signInFounder=async()=>{
          await db.query("insert into email_codes(email,digest,expires_at) values($1,$2,$3)",[email,hash,new Date(Date.now()+60000)]);
          expect((await owner.request.post("/api/verify",{data:{email,code}})).ok()).toBe(true);
        };
        await signInFounder();
        await owner.goto("/home");
        await expect(heading(owner,"Make yourself at home.")).toBeVisible();
        await button(owner,"Sign out").click();
        await expect(button(owner,"Send sign-in code")).toBeVisible();
        await expect(owner).toHaveURL(/\/home$/);
        expect((await bootstrap(owner)).actor).toBeNull();
        await signInFounder();
        await owner.reload();
        await expect(heading(owner,"Make yourself at home.")).toBeVisible();
        await owner.getByLabel("Display name").fill("Granite Founder");
        await owner.getByLabel("Training units").selectOption("metric");
        await owner.getByLabel("Timezone").fill("Europe/London");
        await owner.getByLabel("Tue",{exact:true}).check();
        await owner.getByLabel(/Share future workouts/).uncheck();
        await button(owner,"Continue").click();
        await expect(heading(owner,"Start a club.")).toBeVisible();
        expect((await bootstrap(owner)).actor).toMatchObject({name:"Granite Founder",units:"metric",timezone:"Europe/London",days:[2],sharing:"private",onboarded:true});
        const clubName=`Granite Athletics ${randomUUID().slice(0,8)}`;
        await owner.getByLabel("Club name").fill(clubName);
        await button(owner,"Create my club").click();
        await expect(owner.getByRole("link",{name:"Create an invitation for a training partner"})).toBeVisible();
        const ownerBoot=await bootstrap(owner),club=ownerBoot.clubs[0].id;
        expect((await write(owner,"leave",club)).status()).toBe(409);
        await visitClub(owner,width);

        const createInvite=async(recipient="")=>{
          await owner.getByLabel("Limit to email (optional)").fill(recipient);
          const created=owner.waitForResponse(response=>new URL(response.url()).pathname==="/api/invite"&&response.request().method()==="POST");
          await button(owner,"Create invitation").click();
          const {id,path}=await (await created).json() as {id:string;path:string};
          await expect(owner.getByLabel("Invitation link",{exact:true})).toHaveValue(new RegExp(path+"$"));
          return {id,path};
        };
        const invitation=await createInvite("bea@iron.example");
        await outsider.goto(invitation.path);
        await expect(heading(outsider,clubName)).toBeVisible();
        await button(outsider,"Eli Cross").click();
        await expect(button(outsider,"Switch account")).toBeVisible();
        await expect(button(outsider,"Accept invitation")).toHaveCount(0);
        await button(outsider,"Switch account").click();
        await expect(button(outsider,"Send sign-in code")).toBeVisible();
        expect(new URL(outsider.url()).pathname).toBe(invitation.path);

        await member.goto(invitation.path);
        await button(member,"Bea Santos").click();
        await button(member,"Accept invitation").click();
        await member.waitForURL("**/home");
        await visitClub(member,width);
        await expect(heading(member,clubName)).toBeVisible();
        await member.reload();
        await expect(heading(member,clubName)).toBeVisible();
        const memberId=(await bootstrap(member)).actor!.id;
        expect((await write(member,"invite",club)).status()).toBe(403);
        expect((await write(member,"member",club,{athlete:ownerBoot.actor!.id,operation:"remove"})).status()).toBe(403);

        const card=owner.locator("article").filter({has:heading(owner,"Bea Santos")});
        await expect(card).toBeVisible({timeout:12000});
        const role=card.getByLabel("Manage role");
        const changeRole=async(operation:string,label:string)=>{
          await role.selectOption(operation);
          await card.getByRole("button",{name:"Apply",exact:true}).click();
          await expect(card.locator(".tag")).toHaveText(label);
        };
        await changeRole("commissioner","commissioner");
        await expect(button(member,"Create invitation")).toBeVisible({timeout:12000});
        await expect(member.getByLabel("Manage role")).toHaveCount(0);
        expect((await write(member,"invite",club)).ok()).toBe(true);
        expect((await write(member,"member",club,{athlete:ownerBoot.actor!.id,operation:"remove"})).status()).toBe(403);
        await changeRole("member","member");
        await expect(button(member,"Create invitation")).toHaveCount(0,{timeout:12000});
        expect((await write(member,"invite",club)).status()).toBe(403);

        const switcher=member.getByRole("combobox",{name:"Switch club",exact:true});
        if(width===360)await button(member,"More").click();
        await switcher.selectOption({label:"Foundry Athletics"});
        await member.goto(invitation.path);
        const clubLink=member.getByRole("link",{name:"Go to the club",exact:true});
        await expect(clubLink).toHaveAttribute("href",`/home/club/${club}`);
        await expect(button(member,"Accept invitation")).toHaveCount(0);
        await clubLink.click();
        await expect(member).toHaveURL(`/home/club/${club}`);
        await visitClub(member,width);
        await expect(member).toHaveURL("/club");
        await member.reload();
        await expect(heading(member,clubName)).toBeVisible();
        await outsider.goto(invitation.path);
        await expect(outsider.getByText(/unavailable or has already been used/)).toBeVisible();
        await expect(button(outsider,"Accept invitation")).toHaveCount(0);

        const expired=await createInvite();
        await db.query("update invites set expires_at=$2 where id=$1",[expired.id,new Date(0)]);
        await outsider.goto(expired.path);
        await expect(outsider.getByText(/unavailable or has already been used/)).toBeVisible();
        await expect(button(outsider,"Accept invitation")).toHaveCount(0);
        const revoked=await createInvite("eli@iron.example");
        await owner.locator(".list-row").filter({hasText:"eli@iron.example"}).getByRole("button",{name:"Revoke"}).click();
        await expect(owner.getByLabel("Invitation link",{exact:true})).toHaveCount(0);
        await outsider.goto(revoked.path);
        await expect(outsider.getByText(/unavailable or has already been used/)).toBeVisible();
        await outsider.goto("/invite/bad-link");
        await expect(outsider.getByText(/unavailable or has already been used/)).toBeVisible();

        await role.selectOption("transfer");
        owner.once("dialog",dialog=>dialog.dismiss());
        await card.getByRole("button",{name:"Apply",exact:true}).click();
        await expect(card.locator(".tag")).toHaveText("member");
        const workout=await write(member,"start",club,{operation:randomUUID(),title:"Private session",units:"imperial"});
        expect(workout.ok()).toBe(true);
        const {id:workoutId}=await workout.json();
        if(width===360)await button(member,"More").click();
        await switcher.selectOption({label:"Foundry Athletics"});
        await member.goto(`/train/session/${workoutId}`);
        await member.getByRole("link",{name:"Back to Train",exact:true}).click();
        await expect(member).toHaveURL(/\/train$/);
        if(width===360)await button(member,"More").click();
        await expect(switcher).toHaveValue(club);
        await member.reload();
        if(width===360)await button(member,"More").click();
        await expect(switcher).toHaveValue(club);
        await role.selectOption("remove");
        owner.once("dialog",dialog=>dialog.accept());
        await card.getByRole("button",{name:"Apply",exact:true}).click();
        await expect(card).toHaveCount(0);
        expect((await member.request.get(`/api/dashboard?club=${club}`)).status()).toBe(403);
        await member.goto(`/train/session/${workoutId}`);
        await expect(heading(member,"Workout unavailable")).toBeVisible();
        expect((await bootstrap(member)).actor!.id).toBe(memberId);

        const rejoin=await createInvite("bea@iron.example");
        await member.goto(rejoin.path);
        await button(member,"Accept invitation").click();
        await member.waitForURL("**/home");
        await expect(card).toBeVisible({timeout:12000});
        await role.selectOption("transfer");
        owner.once("dialog",dialog=>dialog.accept());
        await card.getByRole("button",{name:"Apply",exact:true}).click();
        await expect(card.locator(".tag")).toHaveText("owner");
        await expect(owner.getByLabel("Manage role")).toHaveCount(0);
        expect((await bootstrap(member)).clubs.find(item=>item.id===club)?.role).toBe("owner");
        await owner.getByRole("link",{name:"Settings for GF"}).click();
        owner.once("dialog",dialog=>dialog.accept());
        await button(owner,"Leave club").click();
        await expect(heading(owner,"Start a club.")).toBeVisible();
        expect((await write(member,"leave",club)).status()).toBe(409);
        expect((await owner.request.get(`/api/dashboard?club=${club}`)).status()).toBe(403);
      }finally{await db.end();}
    }finally{await Promise.all(contexts.map(context=>context.close()));}
  });
}

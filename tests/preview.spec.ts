import { expect,test } from "@playwright/test";
import { join } from "node:path";

for(const viewport of [{width:1440,height:1000,slug:"desktop",athlete:"Alex Morgan"},{width:360,height:800,slug:"phone",athlete:"Bea Santos"}]){
  test(`two-account walkthrough · ${viewport.slug}`,async({page})=>{
    await page.setViewportSize({width:viewport.width,height:viewport.height});
    const capture=async(name:string)=>{
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      const folder=process.env.IRON_SCREENSHOTS;
      if(folder)await page.screenshot({path:join(folder,`${name}-${viewport.slug}.png`),animations:"disabled",fullPage:name==="calendar"});
    };
    await page.goto("/home");
    if(viewport.slug==="phone"){
      const alex=page.getByRole("button",{name:"Alex Morgan"});
      const bea=page.getByRole("button",{name:"Bea Santos"});
      await expect(alex).toBeVisible();
      const first=await alex.boundingBox(),second=await bea.boundingBox();
      expect(first?.y).toBe(second?.y);
      expect(first?.width).toBe(second?.width);
    }
    await page.getByRole("button",{name:viewport.athlete}).click();
    await expect(page.getByRole("heading",{name:`Welcome back, ${viewport.athlete.split(" ")[0]}.`})).toBeVisible();
    await expect(page.getByText("DEMO MODE",{exact:true})).toBeVisible();
    const reaction=page.getByRole("button",{name:/^Applaud · \d+ reactions$/}).first();
    await expect(reaction.locator("svg")).toBeVisible();
    await expect(reaction).toHaveText(/^\d+$/);
    await capture("home");
    await page.getByRole("button",{name:"Start scheduled workout",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Upper Body Strength"})).toBeVisible();
    await expect(page.getByLabel("Load (lb)").first()).toHaveValue(viewport.slug==="desktop"?"205":"170");
    await page.getByRole("button",{name:"Start",exact:true}).click();
    await page.getByRole("button",{name:"Complete set 1",exact:true}).click();
    await expect(page.getByRole("button",{name:"Uncheck set 1",exact:true})).toBeVisible();
    await capture("active-workout");
    await page.getByRole("navigation",{name:viewport.slug==="desktop"?"Primary":"Mobile navigation",exact:true}).getByRole("link",{name:"Calendar",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Training calendar"})).toBeVisible();
    await expect(page.getByText("Workout in progress",{exact:true})).toBeVisible();
    await capture("calendar");
    await page.getByRole("link",{name:"Resume workout",exact:true}).last().click();
    await expect(page.getByRole("button",{name:"Uncheck set 1",exact:true})).toBeVisible();
    page.once("dialog",dialog=>void dialog.accept());
    await page.getByRole("button",{name:"Discard workout",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Train",exact:true})).toBeVisible();
    await capture("train");
    if(viewport.slug==="phone"){
      await page.addStyleTag({content:"html { font-size: 32px; }"});
      const tabs=await page.locator(".tabs button").evaluateAll(buttons=>buttons.map(button=>{
        const range=document.createRange();
        range.selectNodeContents(button);
        const {left,right,top}=button.getBoundingClientRect();
        return {left,right,top,contained:Array.from(range.getClientRects()).every(rect=>rect.left>=left&&rect.right<=right)};
      }));
      expect(tabs).toHaveLength(4);
      expect(new Set(tabs.map(tab=>tab.top)).size).toBeGreaterThan(1);
      expect(tabs.every(tab=>tab.contained&&tab.left>=0&&tab.right<=viewport.width)).toBe(true);
    }
  });
}

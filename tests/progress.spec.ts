import { expect,test,type Page } from "@playwright/test";
import { join } from "node:path";

async function capture(page:Page,name:string,width:number){
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  expect(await page.evaluate(()=>Array.from(document.querySelectorAll("a,button,summary,input:not([type=checkbox]),select,.checkline")).flatMap(target=>{
    const box=target.getBoundingClientRect();
    return box.width&&box.height&&(box.width<44||box.height<44)?[target.getAttribute("aria-label")??target.textContent??target.tagName]:[];
  }))).toEqual([]);
  const folder=process.env.IRON_SCREENSHOTS;
  if(folder)await page.screenshot({path:join(folder,`progress-${name}-${width}.png`),animations:"disabled",fullPage:name!=="goals"});
}

for(const width of [360,1440]){
  test.describe(`Progress at ${width}px`,()=>{
    test.use({viewport:{width,height:900},hasTouch:width===360});
    test("compare benchmarks, record a private test and revise a goal",async({page})=>{
      await page.goto("/home");
      await page.getByRole("button",{name:"Bea Santos"}).click();
      if(width===360)await page.getByRole("button",{name:"More",exact:true}).tap();
      const progressLink=page.getByRole("link",{name:"Progress",exact:true});
      if(width===360)await progressLink.tap();
      else await progressLink.click();
      await expect(page.getByRole("heading",{name:"Progress",exact:true})).toBeVisible();
      const history=page.locator(".progress-filters");
      await history.getByLabel("Compare with a friend").selectOption({label:"Alex Morgan"});
      const benchChart=page.getByRole("img",{name:/Bench press history/});
      await expect(benchChart).toBeVisible();
      await expect(benchChart.locator(".history-dates")).toHaveCSS("font-size","12px");
      await expect(benchChart.locator(".history-scale")).toHaveCSS("font-size","12px");
      await expect(benchChart.locator("polyline")).toHaveCount(2);
      await expect(page.locator("figcaption")).toContainText("Alex Morgan");
      await capture(page,"overlay",width);
      await page.getByText("Show results table").click();
      await expect(page.getByRole("table")).toContainText("Alex Morgan");
      await expect(page.getByRole("table")).toContainText("Bea Santos");
      await capture(page,"results",width);
      await page.getByText("Show results table").click();
      await history.getByLabel("Benchmark").selectOption("mile");
      const mileChart=page.getByRole("img",{name:/Mile history/});
      await expect(mileChart.locator(".history-dates span")).toHaveCount(1);
      await expect(mileChart.locator(".history-dates")).toHaveCSS("font-size","12px");
      await expect(mileChart.locator("polyline")).toHaveCount(0);
      await expect(mileChart.locator(".chart-point")).toHaveCount(2);
      await expect(page.locator("figcaption")).toContainText("Alex Morgan · 1 result");
      await history.getByLabel("Benchmark").selectOption("bench-press");
      await history.getByLabel("History range").selectOption({label:"Week"});

      await page.getByRole("button",{name:"Record a test"}).click();
      const entry=page.getByRole("region",{name:"Benchmark entry"});
      await expect(entry.getByRole("heading")).toBeFocused();
      const date=entry.getByLabel("Date",{exact:true});
      const yesterday=new Date(Date.parse(await date.inputValue())-86400000).toISOString().slice(0,10);
      await date.fill(yesterday);
      await entry.getByLabel("Visibility").selectOption({label:"Only me"});
      await entry.getByLabel("Result (lb)").fill("225");
      await entry.getByLabel("Protocol").selectOption("tested");
      await entry.getByRole("combobox",{name:"Benchmark",exact:true}).selectOption("mile");
      await expect(date).toHaveValue(yesterday);
      await expect(entry.getByLabel("Visibility")).toHaveValue("private");
      await expect(entry.getByLabel("Result (seconds)")).toHaveValue("");
      await expect(entry.getByLabel("Protocol")).toHaveValue("standard");
      await entry.getByLabel("Protocol").selectOption("indoor");
      await entry.getByLabel("Result (seconds)").fill("415");
      await capture(page,"benchmark-entry",width);
      await entry.getByRole("button",{name:"Record benchmark"}).click();
      await expect(page.getByRole("status")).toHaveText("Benchmark recorded.");
      await expect(history.getByLabel("Protocol")).toHaveValue("measured-indoor-v1");
      await expect(page.locator("figcaption")).toContainText("Alex Morgan · No results in this period");
      await page.getByText("Show results table").click();
      await expect(page.getByRole("table")).toContainText("6:55");
      await expect(page.getByRole("table")).toContainText("Private");
      await history.getByLabel("Protocol").selectOption("measured-outdoor-v1");
      await expect(page.getByRole("table")).not.toContainText("6:55");
      await page.getByText("Show results table").click();

      const seededGoal=page.getByRole("progressbar",{name:"Progress toward Run a 6:30 mile"});
      await expect(seededGoal.locator("..")).toContainText("53.3%");
      await page.getByRole("button",{name:"Set a goal",exact:true}).click();
      const goal=page.getByRole("region",{name:"Goal editor"});
      const title=`Run a faster mile ${width} ${Date.now()}`;
      await goal.getByLabel("Benchmark").selectOption("mile");
      await goal.getByLabel("Goal title").fill(title);
      await goal.getByLabel("Baseline (seconds)").fill("465");
      await goal.getByLabel("Target (seconds)").fill("465");
      await goal.getByRole("button",{name:"Save goal"}).click();
      await expect(goal.getByRole("alert")).toHaveText("Baseline and target must differ.");
      await capture(page,"goal-validation",width);
      await goal.getByLabel("Target (seconds)").fill("390");
      await goal.getByRole("button",{name:"Save goal"}).click();
      await expect(page.getByRole("status")).toHaveText("Goal saved.");
      const edit=page.getByRole("button",{name:`Edit ${title}`,exact:true});
      await expect(edit.locator("..")).toContainText("No result since baseline");
      await edit.click();
      await expect(goal.getByLabel("Target (seconds)")).toHaveValue("390");
      await goal.getByLabel("Archive goal").check();
      await goal.getByRole("button",{name:"Save goal"}).click();
      await expect(edit.locator("..")).toContainText("Archived");
      await edit.click();
      await goal.getByLabel("Archive goal").uncheck();
      await goal.getByRole("button",{name:"Save goal"}).click();
      await expect(edit.locator("..")).not.toContainText("Archived");
      await page.getByRole("heading",{name:"My goals"}).scrollIntoViewIfNeeded();
      await capture(page,"goals",width);
    });

    test("load, retry and keep the goal editor on a temporary refresh error",async({page})=>{
      let release!:()=>void;
      const gate=new Promise<void>(resolve=>{release=resolve;});
      let fail=true;
      await page.route("**/api/dashboard?*",async route=>{
        await gate;
        if(fail)await route.fulfill({status:503,json:{error:"Training data is temporarily unavailable."}});
        else await route.continue();
      });
      await page.goto("/progress");
      await page.getByRole("button",{name:"Frankie Jones"}).click();
      await expect(page.getByRole("heading",{name:"Loading Progress…"})).toBeVisible();
      await capture(page,"loading",width);
      release();
      await expect(page.getByRole("heading",{name:"Could not load Progress"})).toBeVisible();
      await capture(page,"error",width);
      fail=false;
      await page.getByRole("button",{name:"Try again"}).click();
      await page.getByRole("combobox",{name:"Benchmark",exact:true}).selectOption("broad-jump");
      await expect(page.getByText(/No comparable results/)).toBeVisible();
      await expect(page.getByText("Set your first goal to track your progress.")).toBeVisible();
      await capture(page,"empty",width);
      await page.getByRole("button",{name:"Set a goal",exact:true}).click();
      await page.getByLabel("Goal title").fill("Keep this draft");
      fail=true;
      await expect(page.getByRole("heading",{name:"Could not refresh Progress"})).toBeVisible({timeout:12000});
      await expect(page.getByLabel("Goal title")).toHaveValue("Keep this draft");
      await capture(page,"refresh-error",width);
      fail=false;
      await page.getByRole("button",{name:"Try again"}).click();
      await expect(page.getByRole("heading",{name:"Could not refresh Progress"})).toBeHidden();
      await expect(page.getByLabel("Goal title")).toHaveValue("Keep this draft");
      await page.getByRole("button",{name:"Close goal form"}).click();
      await expect(page.getByRole("button",{name:"Set a goal",exact:true})).toBeFocused();
    });
  });
}

import { expect,test } from "@playwright/test";

test("Privacy and SMS terms are public and linked from sign-in",async({page})=>{
  const privacy=await page.goto("/privacy");
  expect(privacy?.status()).toBe(200);
  await expect(page.getByRole("heading",{name:"Privacy Policy"})).toBeVisible();
  await expect(page.getByText(/do not share mobile numbers or SMS opt-in consent/)).toBeVisible();
  await expect(page.getByText(/Twilio processes message content.*OpenAI processes workout message content/)).toBeVisible();

  await page.getByRole("link",{name:"Terms of Service"}).click();
  await expect(page).toHaveURL(/\/terms$/);
  await expect(page.getByRole("heading",{name:"SMS program: Iron Society workout logging"})).toBeVisible();
  await expect(page.getByText(/Msg & data rates may apply/)).toBeVisible();
  await expect(page.getByText(/Reply HELP for help or STOP to cancel/)).toBeVisible();

  await page.getByRole("link",{name:"Back to Iron Society"}).click();
  await expect(page.getByRole("heading",{name:"Better together."})).toBeVisible();
  await expect(page.getByRole("link",{name:"Privacy Policy"})).toHaveAttribute("href","/privacy");
  await expect(page.getByRole("link",{name:"Terms of Service"})).toHaveAttribute("href","/terms");
});

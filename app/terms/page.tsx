import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage } from "@/components/legal";

export const metadata:Metadata={title:"Terms of Service · Iron Society"};

export default function Terms(){
  return <LegalPage title="Terms of Service">
    <p>Iron Society is a private, invite-only athletic club operated by Everett Randle in San Francisco, CA. Use your own account and only link a phone number you are authorized to use. Review workout results created from your texts and correct them if needed.</p>
    <h2>SMS program: Iron Society workout logging</h2>
    <p>When you opt in, we send verification codes and replies to workouts you log by text. Message frequency varies. Msg &amp; data rates may apply.</p>
    <p>Reply HELP for help or STOP to cancel. For support, email <a href="mailto:evrandle@gmail.com">evrandle@gmail.com</a>.</p>
    <p>SMS is optional. You can also log workouts directly in the app. See our <Link href="/privacy">Privacy Policy</Link> for how we use SMS information.</p>
  </LegalPage>;
}

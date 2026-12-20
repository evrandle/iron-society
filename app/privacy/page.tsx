import type { Metadata } from "next";
import { LegalPage } from "@/components/legal";

export const metadata:Metadata={title:"Privacy Policy · Iron Society"};

export default function Privacy(){
  return <LegalPage title="Privacy Policy">
    <p>Iron Society is a private athletic club operated by Everett Randle in San Francisco, CA. We use account information and training data to run the club and provide its features. Your sharing settings control which workouts and results other members can see.</p>
    <h2>Workout logging by text</h2>
    <p>If you opt in to SMS workout logging, we use your mobile number to verify your phone, associate incoming texts with your account, and reply to your workout logs. Twilio processes message content for SMS delivery. OpenAI processes workout message content to turn your text into structured workout results.</p>
    <p>We do not share mobile numbers or SMS opt-in consent with third parties or affiliates for marketing or promotional purposes.</p>
    <p>To stop receiving texts, reply STOP. You can also remove your linked number in Settings.</p>
    <h2>Contact</h2>
    <p>For privacy questions, email <a href="mailto:evrandle@gmail.com">evrandle@gmail.com</a>.</p>
  </LegalPage>;
}

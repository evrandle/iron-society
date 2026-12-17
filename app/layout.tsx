import type { Metadata, Viewport } from "next";
import "./style.css";

export const metadata: Metadata = {title:"Iron Society · Private Athletic Club",description:"A private athletic club for friends who train together.",manifest:"/manifest.webmanifest",icons:"/shield.svg",referrer:"same-origin"};
export const viewport:Viewport={width:"device-width",initialScale:1,themeColor:"#123b30"};
export default function RootLayout({children}:{children:React.ReactNode}) {
  return <html lang="en"><body>{children}</body></html>;
}

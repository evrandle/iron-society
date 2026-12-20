import { ImageResponse } from "next/og";
import { formatTime } from "@/lib/domain";
import type { workoutRecapCard } from "@/lib/server/workout-recap";

export function renderWorkoutCard({title,date,stats,units,recap}:Awaited<ReturnType<typeof workoutRecapCard>>){
  const metric=units==="metric",amount=(n:number)=>n.toLocaleString("en-US",{maximumFractionDigits:2});
  const badges=[
    {label:"SETS / SEGMENTS",value:String(stats.completed)},
    {label:"WORK VOLUME",value:`${amount(stats.volume)} ${metric?"kg":"lb"}`},
    ...(stats.movingSeconds?[{label:`MOVING TIME · ${amount(stats.distance)} ${metric?"km":"mi"}`,value:formatTime(stats.movingSeconds)}]:[])
  ];
  return new ImageResponse(
    <div style={{display:"flex",flexDirection:"column",width:"100%",height:"100%",padding:24,background:"#123b30",color:"#102b24"}}>
      <div style={{display:"flex",flexDirection:"column",flex:1,padding:"40px 52px",border:"2px solid #af8541",background:"#faf7ed"}}>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",borderBottom:"2px solid #af8541",paddingBottom:18}}>
          <div style={{display:"flex",fontSize:28,fontWeight:700,letterSpacing:5}}>IRON SOCIETY</div>
          <div style={{display:"flex",fontSize:19,letterSpacing:2}}>{date}</div>
        </div>
        <div style={{display:"flex",fontWeight:700,fontSize:20,letterSpacing:4,marginTop:26}}>THE TRAINING LEDGER</div>
        <div style={{display:"flex",fontWeight:700,fontSize:title.length>55?42:58,lineHeight:1.1,marginTop:10,overflowWrap:"break-word"}}>{title}</div>
        <div style={{display:"flex",marginTop:26,borderTop:"1px solid #af8541",borderBottom:"1px solid #af8541",padding:"18px 0"}}>
          {badges.map(({label,value})=><div key={label} style={{display:"flex",flexDirection:"column",flex:1,gap:3}}>
            <div style={{display:"flex",fontWeight:700,fontSize:38}}>{value}</div>
            <div style={{display:"flex",fontSize:16,letterSpacing:1}}>{label}</div>
          </div>)}
        </div>
        {recap&&<div style={{display:"flex",flexDirection:"column",marginTop:27,gap:11}}>
          <div style={{display:"flex",fontSize:26,lineHeight:1.28,overflowWrap:"break-word"}}>{recap.analysis}</div>
          {recap.quips.map((quip,index)=><div key={index} style={{display:"flex",fontSize:23,fontStyle:"italic",color:"#394c40",overflowWrap:"break-word"}}>{quip}</div>)}
        </div>}
        <div style={{display:"flex",marginTop:"auto",paddingTop:24,fontSize:17,fontWeight:700,letterSpacing:3,color:"#394c40"}}>IRON SOCIETY · WORKOUT RECAP</div>
      </div>
    </div>,
    {width:1000,height:recap?820:560,headers:{"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"}}
  );
}

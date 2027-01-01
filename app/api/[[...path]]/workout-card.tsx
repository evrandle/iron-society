import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import sharp from "sharp";
import { formatTime } from "@/lib/domain";
import { recapNumber as amount,type workoutRecapCard } from "@/lib/server/workout-recap";

export async function renderWorkoutCard({title,date,name,partners,records,exercises,stats,units,recap}:Awaited<ReturnType<typeof workoutRecapCard>>){
  const metric=units==="metric";
  const serif=await readFile(join(process.cwd(),"app/api/[[...path]]/DejaVuSerif.ttf"));
  const badges=[
    {label:"SETS / SEGMENTS",value:amount(stats.completed)},
    {label:"WORK VOLUME",value:`${amount(stats.volume)} ${metric?"kg":"lb"}`},
    ...(stats.movingSeconds?[{label:`MOVING TIME · ${amount(stats.distance)} ${metric?"km":"mi"}`,value:formatTime(stats.movingSeconds)}]:[])
  ];
  const layout=(
    <div style={{display:"flex",alignItems:"flex-start",width:"100%",height:"100%",color:"#102b24"}}>
      <div style={{display:"flex",flexDirection:"column",width:952,padding:"38px 50px",border:"2px solid #af8541",background:"#faf7ed"}}>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",borderBottom:"2px solid #af8541",paddingBottom:18}}>
          <div style={{display:"flex",fontSize:28,fontWeight:700,letterSpacing:5}}>IRON SOCIETY</div>
          <div style={{display:"flex",fontSize:19,letterSpacing:2}}>{date}</div>
        </div>
        <div style={{display:"flex",fontWeight:700,fontSize:17,letterSpacing:4,marginTop:24}}>THE TRAINING LEDGER</div>
        <div style={{display:"flex",fontFamily:"Ledger Serif",fontSize:title.length>55?42:54,lineHeight:1.13,marginTop:10,overflowWrap:"break-word",lineClamp:3}}>{title}</div>
        <div style={{display:"flex",fontSize:24,marginTop:8,color:"#394c40",overflowWrap:"break-word"}}>{name}</div>
        <div style={{display:"flex",marginTop:26,borderTop:"1px solid #af8541",borderBottom:"1px solid #af8541",padding:"18px 0"}}>
          {badges.map(({label,value})=><div key={label} style={{display:"flex",flexDirection:"column",flex:1,gap:3}}>
            <div style={{display:"flex",fontWeight:700,fontSize:38}}>{value}</div>
            <div style={{display:"flex",fontSize:16,letterSpacing:1}}>{label}</div>
          </div>)}
        </div>
        {exercises.length>0&&<div style={{display:"flex",flexDirection:"column",marginTop:24}}>
          <div style={{display:"flex",fontSize:17,fontWeight:700,letterSpacing:3,marginBottom:8}}>COMPLETED EXERCISES</div>
          {exercises.map(({name,details},index)=><div key={index} style={{display:"flex",gap:18,padding:"8px 0",borderBottom:"1px solid #e4ddce",fontSize:22}}>
            <div style={{display:"flex",width:245,flexShrink:0,fontWeight:700,overflowWrap:"break-word"}}>{name}</div>
            <div style={{display:"flex",minWidth:0,flex:1,flexWrap:"wrap",gap:"5px 9px",color:"#394c40"}}>
              {details.map((detail,i)=><div key={i} style={{display:"flex"}}>{detail+(i<details.length-1?",":"")}</div>)}
            </div>
          </div>)}
        </div>}
        {records.length>0&&<div style={{display:"flex",flexWrap:"wrap",gap:8,marginTop:19}}>
          {records.map(record=><div key={record} style={{display:"flex",background:"#e8d1a1",padding:"6px 12px",fontSize:18,fontWeight:700}}>{`PR · ${record}`}</div>)}
        </div>}
        {partners.length>0&&<div style={{display:"flex",marginTop:17,fontSize:21,color:"#394c40",overflowWrap:"break-word",lineClamp:3}}>
          {`Training partners · ${partners.join(" · ")}`}
        </div>}
        {recap&&<div style={{display:"flex",flexDirection:"column",marginTop:27,gap:11}}>
          <div style={{display:"flex",borderTop:"1px solid #af8541",paddingTop:16,fontSize:17,fontWeight:700,letterSpacing:3}}>THE RECAP</div>
          <div style={{display:"flex",fontSize:26,lineHeight:1.28,overflowWrap:"break-word"}}>{recap.analysis}</div>
          {recap.quips.map((quip,index)=><div key={index} style={{display:"flex",fontSize:23,fontStyle:"italic",color:"#394c40",overflowWrap:"break-word"}}>{quip}</div>)}
        </div>}
      </div>
    </div>
  );
  let height=1100+exercises.reduce((extra,{name,details})=>extra+54+32*Math.max(Math.floor((name.length-1)/18),Math.floor((details.length-1)/3)),0);
  for(;;height*=2){
    const image=new ImageResponse(layout,{width:952,height,fonts:[{name:"Ledger Serif",data:serif,weight:400,style:"normal"}]});
    const content=await sharp(Buffer.from(await image.arrayBuffer())).trim({background:"#00000000",threshold:0}).png().toBuffer({resolveWithObject:true});
    if(content.info.height===height)continue;
    const png=await sharp(content.data).extend({top:24,bottom:24,left:24,right:24,background:"#123b30"}).png().toBuffer();
    return new Response(new Uint8Array(png),{headers:{"Content-Type":"image/png","Cache-Control":"private, no-store",
      "Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"}});
  }
}

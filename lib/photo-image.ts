export const workoutPhotoLimit=6;

export function photoDimensions(width:number,height:number){
  const scale=Math.min(1,1600/Math.max(width,height));
  return {width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale))};
}

export function encodePhoto(file:Blob){
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error("Could not read this image."));
    reader.onload=()=>resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(file);
  });
}

export async function prepareWorkoutPhoto(file:File){
  const source=URL.createObjectURL(file);
  try{
    const image=new Image();
    image.src=source;
    await image.decode().catch(()=>{throw new Error("Could not open this image. Try a JPEG, PNG or WebP.");});
    const {width,height}=photoDimensions(image.naturalWidth,image.naturalHeight);
    const canvas=document.createElement("canvas");
    canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext("2d");
    if(!ctx)throw new Error("Could not prepare this image.");
    ctx.fillStyle="#fff";ctx.fillRect(0,0,width,height);ctx.drawImage(image,0,0,width,height);
    return await new Promise<string>((resolve,reject)=>{
      canvas.toBlob(blob=>{if(blob)encodePhoto(blob).then(resolve,reject);else reject(new Error("Could not prepare this image."));},"image/jpeg",0.85);
    });
  }finally{URL.revokeObjectURL(source);}
}

export function platesFor(target:number,bar:number,inventory:{weight:number;pairs:number}[]){
  const factor=4;
  if(!Number.isFinite(target)||!Number.isFinite(bar)||target<bar||bar<0||target>2000)return {plates:[],achieved:bar};
  const perSide=Math.floor((target-bar)*factor/2);
  const states=new Map<number,{weight:number;pairs:number}[]>([[0,[]]]);
  for(const {weight,pairs} of [...inventory].sort((a,b)=>b.weight-a.weight)){
    if(!Number.isFinite(weight)||weight<=0||pairs<1)continue;
    for(const [start,combo] of [...states])for(let i=1;i<=Math.min(20,pairs);i++){
      const sum=start+i*Math.round(weight*factor);
      if(sum>perSide)break;
      const existing=states.get(sum), count=combo.reduce((n,plate)=>n+plate.pairs,0)+i;
      if(!existing||existing.reduce((n,plate)=>n+plate.pairs,0)>count)states.set(sum,[...combo,{weight,pairs:i}]);
    }
  }
  const best=Math.max(...states.keys());
  return {plates:states.get(best)!,achieved:bar+2*best/factor};
}

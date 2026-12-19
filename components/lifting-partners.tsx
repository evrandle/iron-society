import type { Member } from "@/lib/view";

export function LiftingPartners({members,athlete,selected=[],onChange}:{members:Member[];athlete:string;selected?:string[];onChange:(ids:string[])=>void}){
  const peers=members.filter(member=>member.id!==athlete);
  if(!peers.length)return null;
  return <fieldset><legend>Lifting with</legend>
    <p className="meta">Selected members get their own calendar workout and can remove it. Each person chooses whether to share their results.</p>
    {peers.map(member=><label key={member.id} className="checkline"><input type="checkbox" name="partners" value={member.id}
      checked={selected.includes(member.id)}
      onChange={e=>onChange(e.target.checked?[...selected,member.id]:selected.filter(id=>id!==member.id))}/>{member.name}</label>)}
  </fieldset>;
}

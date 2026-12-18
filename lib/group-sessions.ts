import type { Feed,FeedItem } from "./view";

export type FeedRow=FeedItem&{post_id:string;post_at:string;group_title:string|null;group_due:string|null};
export function groupFeedRows(rows:FeedRow[]){
  const posts=new Map<string,{at:string;item:Feed["items"][number]}>();
  for(const {post_id,post_at,group_title,group_due,...result} of rows){
    if(group_title&&group_due){
      const existing=posts.get(post_id)?.item.group;
      if(existing)existing.results.push(result);
      else posts.set(post_id,{at:post_at,item:{id:post_id,title:group_title,performed_at:post_at,group:{due:group_due,results:[result]}}});
    }else posts.set(post_id,{at:post_at,item:result});
  }
  return [...posts.values()];
}

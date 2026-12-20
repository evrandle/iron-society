import type { Draft, Exercise, SetRow } from "./training";
export type Member={id:string;name:string;initials:string;role:"owner"|"commissioner"|"member"};
export type Profile=Omit<Member,"role">&{email:string;units:Draft["units"];timezone:string;days:number[];sharing:"club"|"private";onboarded:boolean};
export type Club={id:string;name:string;timezone:string;role:Member["role"]};
export type SmsSettings={to:string;phone:string|null;sandbox:boolean;available:boolean};
export type Bootstrap={demo:boolean;sandbox:boolean;emailLogin:boolean;workoutText:boolean;sms:SmsSettings|null;demoAthletes:{name:string;email:string;initials:string}[];actor:Profile|null;clubs:Club[]};
export type InvitationPreview={name:string;status:"available"|"wrong-account"|"accepted";expires_at:string;memberClub:string|null};
export type Occurrence={id:string;athlete:string;title:string;due:string;original_due:string;status:"scheduled"|"skipped";completed:string|null;started:string|null;flexible:boolean;version:number;mine:boolean;prescription:{exercises:Exercise[];units:Draft["units"]}|null;partners:{id:string;mine:boolean;host:string;members:string[]}|null};
export type Plan={id:string;plan:string;title:string;author:string;version:number;starts_on:string;weeks:number;weekdays:number[];lighter_weeks:number[];exercises:Exercise[];joined:boolean;load_overrides_g:Record<string,number>;input_units:Draft["units"];votes_for:number;votes_against:number;my_vote:boolean|null};
export type Template={id:string;athlete:string|null;library_key:string|null;name:string;visibility:Profile["sharing"];version:number;favorite:boolean;exercises:Exercise[];input_units:Draft["units"]};
export type Meetup={id:string;title:string;due:string;host:string;attending:number;my_rsvp:boolean|null;mine:boolean;
  workout:{kind:"template"|"plan";id:string|null;name:string}|null;
  attendees:{id:string;name:string;attending:boolean;result:Pick<Workout,"id"|"volume_g"|"distance_mm"|"visibility">&(
    {units:Draft["units"];rows:Pick<SetRow,"id"|"exercise"|"kind"|"load"|"reps"|"distance"|"seconds">[]}
    | {units?:never;rows?:never})|null}[]};
export type Workout={id:string;title:string;local_date:string;visibility:Profile["sharing"];volume_g:string;distance_mm:string};
export type WorkoutHistory={items:Workout[];next:string|null};
export type FullWorkout=Workout&{club:string;athlete:string;version:number;status:"active"|"completed";draft:Draft;started_at:string|null;finished_at:string|null;occurrence:string|null;milestones?:string[];group?:{title:string;results:{name:string;volume:string;distance:string}[]}|null;private_provider?:"strava"|"apple-health"|null};
export type Observation={id:string;athlete:string;name:string;metric:string;protocol:string;value:string;visibility:Profile["sharing"];performed_at:string;workout:string|null};
export type Goal={id:string;athlete:string;title:string;metric:string;progress:number;protocol:string;baseline:string;target:string;current:string|null;baseline_on:string;deadline:string|null;horizon:string;visibility:Profile["sharing"];archived:boolean;version:number};
export type WorkoutPhoto={id:string;athlete:string;name:string;caption:string;taken_on:string;visibility:Profile["sharing"];workout:string|null;url:string};
export type PhotoWorkout=Pick<Workout,"id"|"title"|"local_date"|"volume_g"|"distance_mm">&{athlete:string;name:string;photos:WorkoutPhoto[]};
export type FeedItem=Workout&{name:string;initials:string;athlete:string;performed_at:string;reactions:number;reacted:boolean;prs:string[];comments:{id:string;name:string;body:string;athlete:string}[];photos?:WorkoutPhoto[];group?:never};
export type GroupFeedItem={id:string;title:string;performed_at:string;group:{due:string;results:FeedItem[]};prs?:never;reactions?:never};
export type Feed={items:(FeedItem|GroupFeedItem)[];next:string|null};
export type WeeklyTotals={workouts:number;volume:number;distance:number;linked:number;planned:number;prs:number};
type UnfinishedWorkout={id:string;title:string;local_date:string;started:boolean};
export type Dashboard={today:string;members:Member[];running:UnfinishedWorkout|null;unfinished:UnfinishedWorkout[];occurrences:Occurrence[];meetups:Meetup[];plans:Plan[];templates:Template[];history:Workout[];historyNext:string|null;observations:Observation[];records:Observation[];goals:Goal[];totals:WeeklyTotals;weekly:(Omit<WeeklyTotals,"volume"|"distance">&{name:string;volume:string;distance:string})[];activity:Feed;invites:{id:string;recipient:string|null;expires_at:string;expired:boolean;revoked_at:string|null;accepted_by:string|null}[];latest:Record<string,{load:number;reps:number;units:string}>};
export type Action=<T=unknown>(name:string,body:object)=>Promise<T>;

export type MilaAmbientMessage={author:string;key:string;at:number;text:string};

const MAX_AGE_MS=90_000;
const MIN_GAP_MS=40_000;
const SAME_VIEWER_GAP_MS=120_000;
const BURST_MIN_AGE_MS=12_000;
const SPARSE_WAIT_MS=45_000;
const BURST_COUNT=4;
const MAX_PENDING=32;
const MAX_SEEN=256;
const authorKey=(author:string)=>author.normalize("NFKC").trim().toLocaleLowerCase("ru");

export class MilaAmbientChat {
 private pending:MilaAmbientMessage[]=[];
 private seen=new Set<string>();
 private lastAuthor="";
 private lastAt=-Infinity;
 constructor(private readonly rng=()=>Math.random()){}

 offer(entry:MilaAmbientMessage):void{
  if(!authorKey(entry.author)||!entry.key||this.seen.has(entry.key))return;
  this.seen.add(entry.key);
  if(this.seen.size>MAX_SEEN)this.seen.delete(this.seen.values().next().value!);
  this.pending=[...this.pending,entry].slice(-MAX_PENDING);
 }

 take(now:number,modeInterval:number):MilaAmbientMessage|undefined{
  this.pending=this.pending.filter(entry=>now-entry.at<MAX_AGE_MS);
  if(!this.pending.length||now-this.lastAt<Math.max(MIN_GAP_MS,modeInterval))return;
  const age=now-this.pending[0].at;
  if(age<SPARSE_WAIT_MS&&(this.pending.length<BURST_COUNT||age<BURST_MIN_AGE_MS))return;
  const byAuthor=new Map<string,MilaAmbientMessage>();
  for(const entry of this.pending)byAuthor.set(authorKey(entry.author),entry);
  const other=[...byAuthor].filter(([author])=>author!==this.lastAuthor);
  const eligible=other.length?other:now-this.lastAt>=SAME_VIEWER_GAP_MS?[...byAuthor]:[];
  if(!eligible.length)return;
  const i=Math.min(eligible.length-1,Math.floor(this.rng()*eligible.length));
  const [pickedAuthor,entry]=eligible[i];
  this.lastAuthor=pickedAuthor;
  this.lastAt=now;
  this.pending=[];
  return entry;
 }

 clear():void{
  this.pending=[];
  this.seen.clear();
  this.lastAuthor="";
  this.lastAt=-Infinity;
 }
}

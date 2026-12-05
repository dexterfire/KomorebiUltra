export type StreamEvent = {
  id:string; kind:string; platform:string; author:string;
  title:string; amount?:number; currency?:string; count?:number; variant?:"renewal"|"upgrade"; receivedAt:number;
};
const lines = (event:StreamEvent):readonly string[] => {
  const who = event.author;
  const title = event.title.toLocaleLowerCase("ru");
  if (event.kind==="Reward" && title==="проветрить душный чат") return [
    who+", окно открыто! Чат, глубокий вдох. Теперь можно душнить дальше.",
    who+" вызвал проветривание. Чат, вдыхаем свежий воздух и выдыхаем аргументы.",
  ];
  if (event.kind==="Reward" && title==="шпоньку") return [
    who+" заказал «Шпоньку». Чат, ловите: шпоньк!",
    "Шпоньк! "+who+", награду заметила. Вот что я называю пунктуацией.",
  ];
  if (event.kind==="Donation") {
    const labels:Record<string,string>={"₽":"руб.","руб":"руб.",RUB:"руб.",USD:"долл.",$:"долл.",EUR:"евро","€":"евро"};
    const currency=event.currency&&labels[event.currency];
    const sum=event.amount&&currency?" ("+event.amount.toLocaleString("ru-RU")+" "+currency+")":"";
    return [who+", спасибо за донат"+sum+"!",who+", вижу донат"+sum+". Спасибо, что поддерживаешь стрим!"];
  }
  if (event.kind==="Raid") {
    const n=event.count;
    const people=n?" В рейде "+n.toLocaleString("ru-RU")+".":"";
    return [who+", спасибо за рейд!"+people+" Ребята, заходите, располагайтесь."];
  }
  if (event.kind==="Follow") return [who+", добро пожаловать! Спасибо, что подписался на канал."];
  if (event.kind==="UnFollow") return ["В чате стало на одного подписчика меньше. Бывает, идём дальше."];
  if (event.kind==="Subscription") return [who+(event.variant==="renewal"?", спасибо, что продлеваешь подписку!":event.variant==="upgrade"?", спасибо за повышение уровня подписки!":", спасибо за платную подписку!")];
  if (event.kind==="GiftSubscription"||event.kind==="Gift") return [who+", спасибо за подарок"+(event.count&&event.count>1?" сразу для нескольких зрителей":"")+"!"];
  if (event.kind==="WatchStreak") return [who+", спасибо, что так часто заглядываешь на эфиры!"];
  if (event.kind==="Cheer"||event.kind==="Bits"||event.kind==="Currency"||event.kind==="Support") return [who+", спасибо за поддержку!",who+", поддержку заметила. Спасибо!"];
  if (event.kind==="Host") return [who+", спасибо, что показал наш эфир у себя. Гости, добро пожаловать!"];
  if (event.kind==="Reward") return [who+" активировал награду «"+event.title+"».", "В чате сыграла награда «"+event.title+"». Это "+who+"."];
  if (event.kind==="Custom"&&event.title) return ["Новое событие: «"+event.title+"». Спасибо, "+who+"!"];
  return ["В чате новое событие. Спасибо, "+who+", что участвуешь!"];
};
export function eventSpeech(event:StreamEvent):string {
  const choices=lines(event);
  return choices[event.id.charCodeAt(0)%choices.length]||choices[0];
}
/** Donor messages never enter this queue: only normalized event metadata. */
export class MilaEventQueue {
  private pending:StreamEvent[]=[];
  private seen=new Map<string,number>();
  private last=-Infinity;
  add(events:readonly StreamEvent[],now:number) {
    for(const [id,at] of this.seen) if(now-at>120_000)this.seen.delete(id);
    for(const e of events){
      if(this.seen.has(e.id)||now-e.receivedAt>50_000)continue;
      this.seen.set(e.id,now);
      this.pending.push(e);
    }
    while(this.seen.size>512)this.seen.delete(this.seen.keys().next().value!);
    this.pending=this.pending.slice(-20);
  }
  take(now:number,quiet:boolean):StreamEvent|undefined {
    this.pending=this.pending.filter(e=>now-e.receivedAt<50_000);
    if(now-this.last<(quiet?25_000:12_000))return;
    const rank=(kind:StreamEvent["kind"])=>kind==="Donation"?5:kind==="Raid"?4:kind==="Reward"?3:["Subscription","GiftSubscription"].includes(kind)?2:0;
    this.pending.sort((a,b)=>rank(b.kind)-rank(a.kind)||a.receivedAt-b.receivedAt);
    const chosen=this.pending.shift();
    if(chosen){
      this.last=now;
      if(rank(chosen.kind)===0)this.pending=this.pending.filter(e=>e.kind!==chosen.kind);
    }
    return chosen;
  }
  clear(){this.pending=[];this.seen.clear();this.last=-Infinity;}
}

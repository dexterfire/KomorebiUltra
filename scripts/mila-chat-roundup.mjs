
const norm=s=>String(s??"").toLocaleLowerCase("ru").replace(/ё/g,"е");
export function wantsChatRoundup(input){
 const word=norm(input);
 return /чат|сообщени|реплик/u.test(word)&&/прочита|прочитай|прочти|зачита|читай|почитай|перечитай|ответь.{0,30}(?:последн|неотвеч)|кто что написа|что (?:там )?(?:сейчас )?в чате/u.test(word);
}
export function isSpokenChatRoundup(input,alias,allowSplit=false){
 const tokens=norm(input).match(/[\p{L}\p{N}-]+/gu)||[];
 const names=norm(alias||"Мила").match(/[\p{L}\p{N}-]+/gu)||[];
 const matches=(word,i)=>word===names[i]||(names.length===1&&names[0]==="мила"&&word==="мило");
 const addressed=names.length>0&&names.every((_,i)=>matches(tokens[i],i));
 if(!addressed&&!allowSplit)return false;
 const tail=tokens.slice(addressed?names.length:0).join(" ");
 if(/(?:^| )(?:вк|vk)(?:[- ]?(?:live|лайв))?(?: |$)/u.test(tail))return false;
 if(/^(?:(?:пожалуйста|давай) )?(?:(?:прочитай|прочти|зачитай|почитай|читай)(?: мне)? (?:чат|чад|чет)(?: пожалуйста)?|(?:прочитай|зачитай|прочти) (?:последние )?(?:пять |5 )?сообщений(?: из чата)?|что (?:там )?(?:сейчас )?в чате)$/u.test(tail))return true;
 return addressed&&/^(?:пожалуйста |давай )?(?:прочитай|прочти|зачитай|почитай|читай|ответь|что|кто)(?: |$)/u.test(tail)&&wantsChatRoundup(tail);
}
export function parseSpokenMilaChatAction(input,alias,allowSplit=false){
 const tokens=norm(input).match(/[\p{L}\p{N}-]+/gu)||[];
 const names=norm(alias||"Мила").match(/[\p{L}\p{N}-]+/gu)||[];
 const addressed=names.length>0&&names.every((n,i)=>n===tokens[i]||(names.length===1&&n==="мила"&&tokens[i]==="мило"));
 if(!addressed&&!allowSplit)return null;
 const tail=tokens.slice(addressed?names.length:0).join(" ");
 if(/^(?:(?:пожалуйста|давай) )?(?:(?:поздоровайся с чатом|поприветствуй чат)|(?:скажи|передай) (?:(?:всем|чату) привет|привет (?:всем|чату)))(?: пожалуйста)?$/u.test(tail))return "chat-greet";
 return isSpokenChatRoundup(input,alias,allowSplit)?"chat-roundup":null;
}
export function naturalMilaHostReply(text){
 const plain=text.replace(/^\s*михаил\s*[,!:—–-]\s*/iu,"").trimStart();
 return plain&&plain!==text?plain[0].toLocaleUpperCase("ru")+plain.slice(1):text;
}
export function normalizeChatEntry(m,{allowGesture=false}={}){
 const id=String(m?.id??"").replace(/[\x00-\x20]/g,"").slice(0,200);
 const platform=String(m?.platform??"").slice(0,24);
 const author=String(m?.author??"").replace(/[^\p{L}\p{N}_. -]/gu,"").trim().slice(0,30);
 const text=String(m?.text??"").replace(/https?:\/\/\S+|www\.\S+|[\w.+-]+@[\w.-]+\.\w{2,}/giu," ").replace(/[\p{C}<>«»]/gu," ").replace(/\s+/g," ").trim().slice(0,100);
 if(!id||!author||!text||/^\//u.test(text)||(!allowGesture&&text.startsWith('!')))return null;
 return {key:platform+":"+id,platform,author,text};
}
export class MilaChatHistory{
 constructor(){this.entries=new Map();this.answered=new Set();}
 observe(messages){
  for(const raw of messages){
   const m=normalizeChatEntry(raw);
   if(!m||this.entries.has(m.key))continue;
   this.entries.set(m.key,m);
  }
  while(this.entries.size>45){
   const first=this.entries.keys().next().value;
   this.entries.delete(first);this.answered.delete(first);
  }
 }
 backfill(messages){
  const oldest=new Map();
  for(const raw of messages){const m=normalizeChatEntry(raw);if(m&&!this.entries.has(m.key))oldest.set(m.key,m);}
  this.entries=new Map([...oldest,...this.entries]);
  this.observe([]);
 }
 pending(limit=5){
  const n=Math.max(0,Math.min(5,Number(limit)||0));
  return n?[...this.entries.values()].filter(m=>!this.answered.has(m.key)).slice(-n):[];
 }
 mark(keys){for(const k of keys)if(this.entries.has(k))this.answered.add(k);}
 hasAnswered(key){return this.answered.has(key);}
 clear(){this.entries.clear();this.answered.clear();}
}
export function recapReading(messages){
 const lines=messages.map(({author,text})=>author+": «"+text+"».");
 const chunks=[];
 let part="В чате:";
 for(const l of lines){
  if(part.length+l.length+1>280){chunks.push(part);part="";}
  part+=(part?" ":"")+l;
 }
 if(part&&lines.length)chunks.push(part);
 return chunks;
}

export type ChatEntry={key:string;platform:string;author:string;text:string};
export function isSpokenChatRoundup(input:string,alias:string,allowSplit?:boolean):boolean;
export function parseSpokenMilaChatAction(input:string,alias:string,allowSplit?:boolean):"chat-greet"|"chat-roundup"|null;
export function naturalMilaHostReply(text:string):string;
export function wantsChatRoundup(input:string):boolean;
export function normalizeChatEntry(input:unknown,options?:{allowGesture?:boolean}):ChatEntry|null;
export class MilaChatHistory {
 observe(messages:readonly unknown[]):void;
 backfill(messages:readonly unknown[]):void;
 pending(limit?:number):ChatEntry[];
 mark(keys:readonly string[]):void;
 hasAnswered(key:string):boolean;
 clear():void;
}
export function recapReading(messages:readonly ChatEntry[]):string[];

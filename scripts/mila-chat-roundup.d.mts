export type ChatEntry={key:string;platform:string;author:string;text:string};
export function isSpokenChatRoundup(input:string,alias:string,allowSplit?:boolean):boolean;
export function wantsChatRoundup(input:string):boolean;
export function normalizeChatEntry(input:unknown):ChatEntry|null;
export class MilaChatHistory {
 observe(messages:readonly unknown[]):void;
 backfill(messages:readonly unknown[]):void;
 pending(limit?:number):ChatEntry[];
 mark(keys:readonly string[]):void;
 hasAnswered(key:string):boolean;
 clear():void;
}
export function recapReading(messages:readonly ChatEntry[]):string[];

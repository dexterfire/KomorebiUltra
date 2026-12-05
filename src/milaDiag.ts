import { invoke } from "@tauri-apps/api/core";
export function milaDiag(event:string,detail:string):void { void invoke("mila_diag",{event,detail}).catch(()=>{}); }

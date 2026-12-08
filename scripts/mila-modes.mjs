export const milaModes=["quiet","active","chat-game","host-game"];
export const isMilaMode=value=>milaModes.includes(value);
export const modeAllowsMic=mode=>mode!=="chat-game";
export const modeAllowsChat=mode=>isMilaMode(mode)&&mode!=="host-game";
export const modeAllowsVision=mode=>isMilaMode(mode);
export const modeAllowsAmbient=mode=>modeAllowsChat(mode);
export const milaScreenRange={min:30,max:300,step:5,initial:30};
export function clampMilaScreenSeconds(input){
 const n=typeof input==="string"&&input.trim()!==""?Number(input):input;
 if(typeof n!=="number"||!Number.isFinite(n))return milaScreenRange.initial;
 return Math.min(milaScreenRange.max,Math.max(milaScreenRange.min,Math.round(n/milaScreenRange.step)*milaScreenRange.step));
}
export function milaInitiativeMs(mode,kind,screenSeconds){
 if(kind==="chat")return mode==="quiet"?60_000:20_000;
 const seconds=clampMilaScreenSeconds(screenSeconds);
 return 1000*(mode==="quiet"?Math.min(milaScreenRange.max,seconds*2):seconds);
}
export function milaScreenDue(mode,seconds,now,lastAttempt,lastSpoken){
 return now-Math.max(lastAttempt,lastSpoken)>=milaInitiativeMs(mode,"game",seconds);
}

const normalized=input=>(String(input??"").toLocaleLowerCase("ru").replace(/ё/g,"е").match(/[\p{L}\p{N}-]+/gu)||[]);
const cleanup=words=>words.join(" ").replace(/^(?:(?:пожалуйста|давай|ну|можешь|можно|блять|блядь|короче|теперь|тогда) )+/u,"").replace(/ (?:(?:пожалуйста|блять|блядь|короче)(?= |$))+/gu,"").trim()
 .replace(/(^| )потиши(?= |$)/u,"$1потише")
 .replace(/(^| )стремер(?= |$)/u,"$1стример")
 .replace(/(?:^|(?<= ))чет и игр(?=[ауые]?(?: |$))/u,"чат и игр")
 .replace(/^(комментируй|прокомментируй|опиши) и гру(?= |$)/u,"$1 игру");
const screen=/игр|на экране|за экраном|геймпле/u;
function addressed(input,alias){
 const words=normalized(input), name=normalized(alias||"Мила");
 const matches=(word,i)=>word===name[i]||(name.length===1&&name[0]==="мила"&&word==="мило");
 if(!name.length||name.some((_,i)=>!matches(words[i],i)))return "";
 let tail=words.slice(name.length);
 if(name.every((_,i)=>matches(tail[i],i)))tail=tail.slice(name.length);
 return cleanup(tail);
}
function command(text){
 if(!text||/^(?:почему|зачем|когда|если|как|ты|он|она|скажи|расскажи|прочитай|зачитай)(?: |$)/u.test(text))return null;
 const bare=text
  .replace(/^(?:включи|выбери|запусти|поставь|давай|верни|переключи(?:сь)?|переключайся|перейди|смени|поменяй) +(?:мне +)?/u,"")
  .replace(/^(?:(?:на|в) +)?(?:режим +)?(?:(?:на|в) +)?(?:режим +)*/u,"")
  .replace(/(?: +режим| +плиз)$/u,"");
 if(/^(?:(?:только )?(?:стример(?:у|ом)?|ведущ(?:ий|ему|им)|я|мы) и игр[ауые]?|(?:только )?игр[ауые]? и (?:стример(?:у|ом)?|ведущ(?:ий|ему|им)|я)|игр[ауые]? и микрофон)$/u.test(bare))return "host-game";
 if(/^(?:отвечай|разговаривай|говори|общайся) (?:только )?(?:мне|со мной|ведущему|со стримером)(?: и)? (?:смотри|комментируй|обсуждай) (?:игру|экран)(?:.*)?$/u.test(bare))return "host-game";
 if(screen.test(bare)&&/(?:без чата|не (?:отвечай чату|читай чат|реагируй на чат))/u.test(bare)&&/^(?:мне |только |отвечай |говори |комментируй |игр[ау] |без чата|не )/u.test(bare))return "host-game";
 if(/^(?:чат[ау]?(?: и)? игр[ауые]?|только чат(?: и)? игр[ауые]?)$/u.test(bare))return "chat-game";
 if(/^(?:только чат|чат)$/u.test(bare)&&text!=="включи чат")return "chat-game";
 if(/^(?:будь (?:по ?)?нейтральн|нейтральн|спокойнее (?:тон|говори)|(?:говори|отвечай|разговаривай|комментируй) (?:(?:чуть|более|немного) )*(?:по ?)?нейтральн|(?:смен[иь]|сделай|поменяй) .{0,25}нейтральн|без (?:подколов|сарказма|шуток)|давай без (?:подколов|сарказма|шуток))/u.test(bare))return "neutral";
 if(/^(?:снова шути|верни (?:свой )?обычный тон|говори как раньше|живее|не будь такой нейтральной|с шутками)(?: |$)/u.test(bare))return "lively";
 if(/^(?:будь (?:немного |чуть )?потише|потише|помолчи|тихий режим|тихий|меньше (?:говори|комментируй|болтай)|не (?:встревай|перебивай)|(?:отвечай|говори|реагируй) только (?:если я|когда я|по имени|на мое обращение|когда позову))(?= |$)/u.test(bare))return "quiet";
 if(/^(?:не (?:слушай|читай|комментируй|отвечай) (?:больше )?(?:чат|чату|на чат)|(?:чат|чату) не (?:читай|слушай|отвечай|комментируй)|(?:отключи|выключи|игнорируй|без) (?:чат|сообщения (?:из )?чата))(?= |$)/u.test(bare))return /(?:отвечай мне|говори со мной|слушай меня)/u.test(bare)?"host-only":"chat-off";
 if(/^(?:включи чат|верни чат|снова (?:читай чат|отвечай чату)|(?:читай|отвечай) чат(?:у)? тоже)(?= |$)/u.test(text))return "chat-on";
 if(/^(?:активнее|проактивн\p{L}*|(?:комментируй|говори|реагируй) (?:поактивнее|активнее|побольше|чаще|все)|(?:обычн|стандартн)\p{L}*(?: режим)?|активн\p{L}*(?: режим)?|вернись к разговору|слушай меня снова|(?:снова )?отвечай (?:и )?мне(?: тоже)?|отвечай всем|разговаривай со мной)(?= |$)/u.test(bare))return "active";
 const imperative=/^(?:только|без микрофона|не (?:отвечай|реагируй|слушай|слышишь)|отвечай|комментируй|читай|говори|реагируй|общайся|разговаривай|смотри)/u.test(bare);
 if(!imperative)return null;
 const chat=/чат/u.test(bare), game=screen.test(bare);
 const ignoreHost=/только|без микрофона|(?:мне|меня) не (?:отвечай|слушай|реагируй)|не (?:отвечай|слушай|реагируй)(?: на)? (?:мне|меня)|игнорируй (?:меня|мой голос)/u.test(bare);
 if(chat&&game&&(ignoreHost||/ и /u.test(bare)))return "chat-game";
 if(chat&&ignoreHost)return "chat-game";
 return null;
}
export function parseMilaMode(input){
 return command(addressed(input,"Мила")||cleanup(normalized(input)));
}
export function parseAddressedMode(input,alias){
 return command(addressed(input,alias));
}
export function parseSplitMilaMode(input){
 const text=cleanup(normalized(input));
 if(!/^(?:(?:включи|переключи(?:сь)?|перейди|поставь) +(?:(?:на|в) +)?(?:режим +)?|режим +)?(?:стандартный(?: режим)?|обычный(?: режим)?|чат и игра|только чат и игра|стример и игра|только стример и игра|будь потише|потише|тихий режим)$/u.test(text))return null;
 const mode=command(text);
 return isMilaMode(mode)?mode:null;
}
export function wantsGameComment(input,alias,allowNoAlias=false){
 const text=addressed(input,alias)||(allowNoAlias?cleanup(normalized(input)):"");
 return !!text&&!command(text)&&(
  /^(?:комментируй|прокомментируй|оцени|опиши|смотри|глянь|взгляни|посмотри)(?: |$)/u.test(text)&&screen.test(text)
  ||/^(?:расскажи|скажи) (?:мне )?что (?:ты )?(?:видишь|происходит|творится)(?: |$)/u.test(text)&&screen.test(text)
  ||/^(?:игру|геймплей) (?:комментируй|прокомментируй|опиши)(?: |$)/u.test(text)
  ||/^(?:что|чего) (?:ты )?(?:видишь|происходит|творится|делается)(?: |$)/u.test(text)&&screen.test(text)
 );
}
export const isMilaVoiceAction=value=>isMilaMode(value)||["neutral","lively","chat-off","chat-on","game-comment","host-only","chat-roundup","chat-greet"].includes(value);

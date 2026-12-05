
const words=s=>String(s??"").toLocaleLowerCase("ru").replace(/ё/g,"е").match(/[\p{L}\p{N}]+/gu)||[];
export function chatAnswerWithoutEcho(input,reply,alias="Мила"){
 const original=String(input??"").trim(), answer=String(reply??"").trim();
 const token=words(original), name=words(alias), normalized=token.join(" ");
 const variants=[normalized];
 if(name.length&&(name.every((w,i)=>w===token[i])||name.join(" ")==="мила"&&token[0]==="мило"))variants.push(token.slice(name.length).join(" "));
 const comparable=variants.filter(x=>x.split(" ").length>=3);
 if(!answer||!comparable.length)return answer;
 if(comparable.includes(words(answer).join(" ")))return "";
 // Remove an echoed quote, but keep the reply after it.
 let stripped=answer.replace(/[«"“]([^»"”]{5,240})[»"”]/gu,(all,q)=>comparable.includes(words(q).join(" "))?"":all).trim();
 if(stripped!==answer)stripped=stripped.replace(/^(?:(?:ты спрашиваешь|ты написал[а]?|цитата|вопрос|сообщение))(?:\s*[:,?.!—-])+\s*/iu,"").replace(/^[\s:,.?!—-]+/u,"").trim();
 const parts=stripped.split(/(?<=[?.!])\s+|\s+[—–]\s+/u);
 if(parts.length&&comparable.includes(words(parts[0]).join(" ")))parts.shift();
 const result=parts.join(" ").trim();
 return comparable.includes(words(result).join(" "))?"":result;
}

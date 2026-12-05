import { readRecentVkLive } from './mila-vklive.mjs';

export function wantsVkRead(input){
 const text=String(input??'').toLocaleLowerCase('ru').replace(/ё/g,'е');
 const chat=/чат|вк[ -]?(?:лайв|live)|vk[ -]?live/u.test(text);
 const read=/прочит|читай|почитай|зачитай|что (?:там )?(?:в чате |сейчас )?пиш|что там в чате|что (?:сейчас )?в чате|кто (?:там )?пиш|что (?:там )?напис/u.test(text);
 return chat&&read&&!/ютуб|youtube|твич|twitch|рутуб|rutube/u.test(text);
}

export async function vkReadLine(read=readRecentVkLive){
 try{
  const messages=await read();
  if(!messages.length)return 'В чате ВК Live не вижу текстовых сообщений за последние десять минут.';
  let line=messages.map(({author,text})=>`${author.slice(0,38)} пишет: «${text.slice(0,100)}»`).join('. ');
  return `В ВК Live: ${line}`.slice(0,300);
 }catch{return 'Сейчас не удалось прочитать чат ВК Live.';}
}

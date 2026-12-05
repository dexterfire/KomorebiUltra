
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {expect,it} from "vitest";
import MilaPanel from "./MilaPanel";

it("renders an accessible range with endpoint values and unaffected direct access",()=>{
 const mila={screenSeconds:75,active:true,vision:true,alias:"Мила",game:null,chatSource:"vk",chat:false};
 const liveVoice={enabled:false};
 const render=(mode:"quiet"|"active")=>renderToStaticMarkup(createElement(MilaPanel,{
  mode,controlledOpen:true,mila,liveVoice,mic:true,onMic:()=>{},onToggleLive:()=>{},onToggleSession:()=>{},
 } as unknown as React.ComponentProps<typeof MilaPanel>));
 const active=render("active");
 expect(active).toContain('type="range" min="30" max="300" step="5" aria-valuetext="1 мин 15 сек"');
 expect(active).toContain('value="75"');
 expect(active).toContain("Прямая просьба не ждёт интервала");
 expect(render("quiet")).toContain("2 мин 30 сек");
});

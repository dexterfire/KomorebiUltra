import "./MilaReaction.css";

export default function MilaReaction({listening,thinking,speaking,text}:{
  listening:boolean;thinking:boolean;speaking:boolean;text:string|null;
}) {
  const phase=speaking?"speaking":thinking?"thinking":listening?"listening":text?"answer":null;
  if(!phase)return null;
  const hasText=(phase==="speaking"||phase==="answer")&&!!text;
  return <aside className={"mila-reaction mila-reaction--"+phase} aria-live="polite">
    <span className="mila-reaction__icon" aria-hidden="true">{phase==="listening"?"👂":hasText?"💬":phase==="thinking"?"💭":"🔊"}</span>
    <div className="mila-reaction__body">{hasText?text:phase==="listening"?"Слушаю":phase==="thinking"?<>Думаю<span className="mila-reaction__dots" aria-hidden="true">•••</span></>:"Отвечаю"}</div>
  </aside>;
}

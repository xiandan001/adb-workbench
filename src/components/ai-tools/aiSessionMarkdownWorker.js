import { Lexer } from 'marked';

// Bounded, local syntax tokens for code fences. URLs/HTML always remain inert text.
const syntax = /(\/\/[^\n]*|#[^!\n][^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\b(?:import|export|from|package|public|private|static|extends|class|const|let|var|def|function|fun|if|else|for|in|while|try|catch|async|await|return|new|true|false|null|None|void)\b|\b\d+(?:\.\d+)?\b)/g;
function highlight(text) {
  if(text.length>8192)return;
  const parts=text.split(syntax);
  if(parts.length>480)return;
  return parts.map((part,i)=>[i%2===0?'':/^(?:\/\/|#)/.test(part)?'comment':/^["']/.test(part)?'string':/^\d/.test(part)?'number':'keyword',part]);
}

self.onmessage = ({data})=>{
  let budget=9000;
  self.postMessage(data.map(text=>{
    if(!text||budget<=0)return null;
    try {
      const tokens=Lexer.lex(text,{gfm:true, breaks:true});
      const size=JSON.stringify(tokens).length;
      if(size>128000||tokens.length>500)return null;
      for (const token of tokens) {
        if (token.type==='code') token.parts=highlight(token.text);
      }
      budget-=Math.ceil(size/48);
      return budget>=0?tokens:null;
    } catch { return null; }
  }));
};

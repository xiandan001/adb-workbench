import { Lexer } from 'marked';

// This worker only tokenizes untrusted text; it never opens a URL or file.
self.onmessage = ({ data }) => {
  try {
    const tokens = Lexer.lex(data, { gfm: true });
    self.postMessage({ tokens });
  } catch {
    self.postMessage({ failed: true });
  }
};

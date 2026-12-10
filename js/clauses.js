/**
 * clauses.js — split a document into clause-sized units with character offsets,
 * and map a quoted passage back to the clause that contains it.
 */
import { findQuoteSpan, normText } from './parser.js';

/** @returns {{i:number,text:string,start:number,end:number}[]} */
export function splitClauses(text) {
  const out = [];
  const para = /[^\n]+/g;
  let m;
  while ((m = para.exec(text))) {
    const p = m[0];
    const base = m.index;
    const boundary = /(?<=[.!?])\s+(?=[A-Z0-9"“(\[])/g;
    let last = 0;
    let s;
    const push = (a, b) => {
      const raw = p.slice(a, b);
      const t = raw.trim();
      if (t.length >= 12) {
        const lead = raw.length - raw.trimStart().length;
        out.push({ i: out.length, text: t, start: base + a + lead, end: base + a + lead + t.length });
      }
    };
    while ((s = boundary.exec(p))) {
      push(last, s.index);
      last = s.index + s[0].length;
    }
    push(last, p.length);
  }
  return out;
}

/** Index of the clause that contains `quote`, or -1. */
export function clauseIndexForQuote(clauses, doc, quote) {
  const span = findQuoteSpan(doc, quote);
  if (span) {
    const c = clauses.find((c) => span.start >= c.start && span.start < c.end);
    if (c) return c.i;
    const near = clauses.find((c) => span.start < c.end);
    if (near) return near.i;
  }
  const nq = normText(quote);
  if (nq.length >= 8) {
    for (const c of clauses) {
      const nc = normText(c.text);
      if (nc.includes(nq) || nq.includes(nc)) return c.i;
    }
  }
  return -1;
}

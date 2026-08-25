/**
 * Browser-injected JS for the agent-friendly ref system.
 *
 * Plain string functions evaluated via Runtime.evaluate. Each keeps a
 * ref -> element map on `window.__cabRefs` so refs stay stable within a page
 * (and are re-annotated after navigation).
 */

const ANNOTATE_BODY = `
  window.__cabRefs = window.__cabRefs || {};
  if (typeof window.__cabSeq !== 'number') window.__cabSeq = 0;
  const sel = 'a,button,input,select,textarea,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=textbox],[role=combobox],[onclick],[contenteditable="true"],summary';
  const visible = Array.from(document.querySelectorAll(sel)).filter(el => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && s.pointerEvents !== 'none';
  });
  const lines = [];
  for (const el of visible) {
    let ref = el.getAttribute('data-cab-ref');
    if (!ref || !window.__cabRefs[ref] || window.__cabRefs[ref].el !== el) {
      window.__cabSeq += 1;
      ref = 'ref_' + window.__cabSeq;
      el.setAttribute('data-cab-ref', ref);
      window.__cabRefs[ref] = { el };
    }
    const r = el.getBoundingClientRect();
    const text = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().replace(/\\s+/g, ' ').slice(0, 60);
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role') || '';
    lines.push(ref + ': ' + (role ? role + ' ' : '') + tag + (text ? ' "' + text + '"' : '') + ' [' + Math.round(r.x) + ',' + Math.round(r.y) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) + ']');
  }
  return lines.join('\\n') || '(no interactive elements found)';
`;

export const ANNOTATE_FN = `(function(){${ANNOTATE_BODY}})()`;

/** Natural-language element search: matches text, aria-label, placeholder, title, name. */
export function findFn(query: string): string {
  const q = JSON.stringify(query.toLowerCase());
  return `(function(){
    ${ANNOTATE_BODY}
    const needle = ${q};
    const hits = [];
    for (const [ref, rec] of Object.entries(window.__cabRefs)) {
      const el = rec.el;
      if (!document.contains(el)) continue;
      const hay = [el.innerText, el.value, el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.getAttribute('title'), el.getAttribute('name'), el.id]
        .filter(Boolean).join(' ').toLowerCase();
      if (hay.includes(needle)) {
        const text = (el.innerText || el.value || '').trim().replace(/\\s+/g, ' ').slice(0, 60);
        hits.push(ref + ': ' + el.tagName.toLowerCase() + ' "' + text + '"');
      }
    }
    return hits.length ? hits.join('\\n') : 'NO MATCH for "' + needle.replace(/"/g, '') + '" - run tree to see all elements';
  })()`;
}

export const READ_TEXT_FN = `(function(){
  const t = (document.body && document.body.innerText) || '';
  return t.slice(0, 12000);
})()`;

export const ELEMENT_BOX_FN = `(function(ref){
  const rec = (window.__cabRefs || {})[ref];
  if (!rec || !document.contains(rec.el)) return JSON.stringify({ error: 'stale or unknown ' + ref + ' - re-run tree/find' });
  const r = rec.el.getBoundingClientRect();
  return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) });
})`;

/* Label & Ingredients Maker — core logic shared by the page and the tests.
   - parseDocx(): reads a .docx (as a JSZip object) into named sections that keep
     their run formatting (font, size, bold, italic, underline, colour, alignment).
   - buildDocxParts(): writes the print document as WordprocessingML parts. */
(function (root) {
  'use strict';
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';

  /* ---------- small XML helpers ---------- */
  function isW(n, name) { return n && n.nodeType === 1 && n.namespaceURI === W && (!name || n.localName === name); }
  function kid(el, name) { if (!el) return null; for (let c = el.firstChild; c; c = c.nextSibling) if (isW(c, name)) return c; return null; }
  function kids(el, name) { const o = []; if (!el) return o; for (let c = el.firstChild; c; c = c.nextSibling) if (isW(c, name)) o.push(c); return o; }
  function wattr(el, name) {
    if (!el) return null;
    const v = el.getAttributeNS(W, name);
    if (v !== null && v !== '') return v;
    const v2 = el.getAttribute('w:' + name);
    return v2 === '' ? null : v2;
  }
  function onOff(el) {
    if (!el) return undefined;
    const v = wattr(el, 'val');
    return !(v === '0' || v === 'false' || v === 'off' || v === 'none');
  }

  /* ---------- styles & theme ---------- */
  function readTheme(themeDoc) {
    const t = { minor: 'Calibri', major: 'Calibri Light' };
    if (!themeDoc) return t;
    const get = (tag) => {
      const els = themeDoc.getElementsByTagNameNS(A, tag);
      if (!els.length) return null;
      const latin = els[0].getElementsByTagNameNS(A, 'latin')[0];
      return latin ? latin.getAttribute('typeface') : null;
    };
    t.minor = get('minorFont') || t.minor;
    t.major = get('majorFont') || t.major;
    return t;
  }

  function cleanFont(f) {
    if (!f) return f;
    return f.replace(/[-,]?Bold(Italic)?MT$/i, '').replace(/[-,]?ItalicMT$/i, '').replace(/\s*MT$/i, '').trim() || f;
  }

  function readRPr(rPr, theme) {
    const o = {};
    if (!rPr) return o;
    const fonts = kid(rPr, 'rFonts');
    if (fonts) {
      let f = wattr(fonts, 'ascii') || wattr(fonts, 'hAnsi');
      if (!f) {
        const th = wattr(fonts, 'asciiTheme') || wattr(fonts, 'hAnsiTheme');
        if (th) f = /major/i.test(th) ? theme.major : theme.minor;
      }
      if (f) o.f = cleanFont(f);
    }
    const b = onOff(kid(rPr, 'b')); if (b !== undefined) o.b = b;
    const i = onOff(kid(rPr, 'i')); if (i !== undefined) o.i = i;
    const u = kid(rPr, 'u'); if (u) o.u = onOff(u);
    const sz = kid(rPr, 'sz'); if (sz && wattr(sz, 'val')) o.s = parseInt(wattr(sz, 'val'), 10) || undefined;
    const col = kid(rPr, 'color');
    if (col) { const v = wattr(col, 'val'); if (v && /^[0-9a-f]{6}$/i.test(v)) o.c = v.toUpperCase(); }
    const caps = onOff(kid(rPr, 'caps')); if (caps !== undefined) o.caps = caps;
    const vanish = onOff(kid(rPr, 'vanish')); if (vanish !== undefined) o.hidden = vanish;
    return o;
  }

  function readStyles(stylesDoc, theme) {
    const S = { defaults: { f: theme.minor, s: 22 }, para: {}, char: {}, defaultPara: null };
    if (!stylesDoc) return S;
    const root = stylesDoc.documentElement;
    const dd = kid(root, 'docDefaults');
    if (dd) {
      const rpd = kid(kid(dd, 'rPrDefault'), 'rPr');
      Object.assign(S.defaults, readRPr(rpd, theme));
    }
    const raw = {};
    kids(root, 'style').forEach((st) => {
      const id = wattr(st, 'styleId');
      const type = wattr(st, 'type');
      const based = kid(st, 'basedOn');
      const pPr = kid(st, 'pPr');
      const jc = pPr ? kid(pPr, 'jc') : null;
      raw[id] = { type, basedOn: based ? wattr(based, 'val') : null, rPr: readRPr(kid(st, 'rPr'), theme), jc: jc ? wattr(jc, 'val') : null };
      if (type === 'paragraph' && wattr(st, 'default') === '1') S.defaultPara = id;
    });
    const resolve = (id, seen) => {
      const s = raw[id];
      if (!s || seen.has(id)) return { rPr: {}, jc: null };
      seen.add(id);
      const base = s.basedOn ? resolve(s.basedOn, seen) : { rPr: {}, jc: null };
      return { rPr: Object.assign({}, base.rPr, s.rPr), jc: s.jc || base.jc };
    };
    Object.keys(raw).forEach((id) => {
      const r = resolve(id, new Set());
      if (raw[id].type === 'character') S.char[id] = r; else S.para[id] = r;
    });
    return S;
  }

  function alignOf(jc) {
    if (!jc) return 'left';
    if (jc === 'center') return 'center';
    if (jc === 'right' || jc === 'end') return 'right';
    if (jc === 'both' || jc === 'distribute') return 'justify';
    return 'left';
  }

  /* ---------- run / paragraph model ----------
     run  = { t, b?, i?, u?, s? (half-points), f?, c? }
     para = { a: 'left'|'center'|'right'|'justify', r: [run] } */
  const FMT_KEYS = ['b', 'i', 'u', 's', 'f', 'c'];
  function sameFmt(x, y) { return FMT_KEYS.every((k) => (x[k] || undefined) === (y[k] || undefined)); }
  function fmtOf(run) { const o = {}; FMT_KEYS.forEach((k) => { if (run[k]) o[k] = run[k]; }); return o; }

  function mergeRuns(runs) {
    const out = [];
    runs.forEach((r) => {
      if (!r.t) return;
      const last = out[out.length - 1];
      if (last && sameFmt(last, r)) last.t += r.t; else out.push(Object.assign(fmtOf(r), { t: r.t }));
    });
    return out;
  }

  function paraText(p) { return p.r.map((r) => r.t).join(''); }

  /* Character-level rewrite that keeps each character's formatting.
     fn receives an array of {ch, k} (k = index into fmts) and returns a new array. */
  function rewriteChars(runs, fn) {
    const fmts = runs.map(fmtOf);
    let chars = [];
    runs.forEach((r, k) => { for (const ch of r.t) chars.push({ ch, k }); });
    chars = fn(chars);
    const out = [];
    chars.forEach((c) => {
      const last = out[out.length - 1];
      if (last && last.k === c.k) last.t += c.ch; else out.push({ k: c.k, t: c.ch });
    });
    return mergeRuns(out.map((o) => Object.assign({}, fmts[o.k], { t: o.t })));
  }

  // collapse whitespace (keeping line breaks), trim ends
  function normSpace(runs) {
    return rewriteChars(runs, (cs) => {
      const o = [];
      cs.forEach((c) => {
        let ch = c.ch === '\u00a0' || c.ch === '\t' ? ' ' : c.ch;
        if (ch === ' ') {
          const prev = o[o.length - 1];
          if (!prev || prev.ch === ' ' || prev.ch === '\n') return;
        }
        if (ch === '\n') { while (o.length && o[o.length - 1].ch === ' ') o.pop(); }
        o.push({ ch, k: c.k });
      });
      while (o.length && (o[o.length - 1].ch === ' ' || o[o.length - 1].ch === '\n')) o.pop();
      while (o.length && o[0].ch === '\n') o.shift();
      return o;
    });
  }

  // tidy spacing around punctuation: "Peanut , Almond" -> "Peanut, Almond"; "Pistachio,Water" -> "Pistachio, Water"
  function tidyPunct(runs) {
    runs = normSpace(runs);
    return rewriteChars(runs, (cs) => {
      const o = [];
      for (let i = 0; i < cs.length; i++) {
        const c = cs[i];
        if (c.ch === ' ') {
          const next = cs[i + 1];
          const prev = o[o.length - 1];
          if (next && /[,.;:)]/.test(next.ch)) continue;
          if (prev && prev.ch === '(') continue;
        }
        o.push(c);
        if (/[,;:]/.test(c.ch)) {
          const next = cs[i + 1];
          if (next && /[A-Za-z(]/.test(next.ch)) o.push({ ch: ' ', k: c.k });
        }
      }
      // spaces can pile up after removing; collapse again
      const o2 = [];
      o.forEach((c) => { if (c.ch === ' ' && o2.length && o2[o2.length - 1].ch === ' ') return; o2.push(c); });
      while (o2.length && o2[0].ch === ' ') o2.shift();
      return o2;
    });
  }

  function joinParas(paras) {
    // join several paragraphs' runs into one run list, separated by spaces
    const runs = [];
    paras.forEach((p, i) => {
      if (i > 0 && p.r.length) {
        const prev = runs[runs.length - 1];
        runs.push(Object.assign(prev ? fmtOf(prev) : fmtOf(p.r[0]), { t: ' ' }));
      }
      p.r.forEach((r) => runs.push(Object.assign({}, r)));
    });
    return normSpace(mergeRuns(runs));
  }

  function splitRunsAt(runs, offset) {
    const a = [], b = [];
    let pos = 0;
    runs.forEach((r) => {
      const end = pos + r.t.length;
      if (end <= offset) a.push(Object.assign({}, r));
      else if (pos >= offset) b.push(Object.assign({}, r));
      else {
        a.push(Object.assign({}, r, { t: r.t.slice(0, offset - pos) }));
        b.push(Object.assign({}, r, { t: r.t.slice(offset - pos) }));
      }
      pos = end;
    });
    return [a, b];
  }

  /* ---------- reading document.xml ---------- */
  function readParagraph(pEl, S, theme, opts) {
    const pPr = kid(pEl, 'pPr');
    const pStyleEl = pPr ? kid(pPr, 'pStyle') : null;
    const pStyleId = pStyleEl ? wattr(pStyleEl, 'val') : S.defaultPara;
    const ps = (pStyleId && S.para[pStyleId]) || { rPr: {}, jc: null };
    const cellRPr = opts.tableRPr || {};
    const jcEl = pPr ? kid(pPr, 'jc') : null;
    const align = alignOf(jcEl ? wattr(jcEl, 'val') : ps.jc);
    const runs = [];
    let pageBreak = false;
    if (pPr && kid(pPr, 'sectPr')) pageBreak = true;
    if (pPr && onOff(kid(pPr, 'pageBreakBefore'))) pageBreak = true;

    const visit = (node) => {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType !== 1) continue;
        if (c.namespaceURI === MC && c.localName === 'Fallback') continue;
        if (isW(c, 'pPr') || isW(c, 'rPr') || isW(c, 'del') || isW(c, 'txbxContent') || isW(c, 'instrText')) continue;
        if (isW(c, 'r')) { readRun(c); continue; }
        visit(c);
      }
    };
    const readRun = (rEl) => {
      const rPr = kid(rEl, 'rPr');
      const rStyleEl = rPr ? kid(rPr, 'rStyle') : null;
      const cs = rStyleEl && S.char[wattr(rStyleEl, 'val')] ? S.char[wattr(rStyleEl, 'val')].rPr : {};
      const eff = Object.assign({}, S.defaults, cellRPr, ps.rPr, cs, readRPr(rPr, theme));
      if (eff.hidden) return;
      let text = '';
      const take = (n) => {
        for (let c = n.firstChild; c; c = c.nextSibling) {
          if (c.nodeType !== 1) continue;
          if (c.namespaceURI === MC && c.localName === 'Fallback') continue;
          if (isW(c, 't')) text += c.textContent;
          else if (isW(c, 'tab') || isW(c, 'ptab')) text += ' ';
          else if (isW(c, 'br')) { if (wattr(c, 'type') === 'page') pageBreak = true; else text += '\n'; }
          else if (isW(c, 'cr')) text += '\n';
          else if (isW(c, 'noBreakHyphen') || isW(c, 'softHyphen')) text += isW(c, 'noBreakHyphen') ? '-' : '';
          else if (isW(c, 'sym')) { const ch = wattr(c, 'char'); if (ch) { const code = parseInt(ch, 16); if (code >= 0xF000) { /* symbol font glyph: skip */ } else text += String.fromCharCode(code); } }
          else if (c.namespaceURI === MC && c.localName === 'AlternateContent') take(c);
          else if (c.namespaceURI === MC && c.localName === 'Choice') take(c);
        }
      };
      take(rEl);
      if (!text) return;
      if (eff.caps) text = text.toUpperCase();
      const run = { t: text };
      if (eff.b) run.b = 1;
      if (eff.i) run.i = 1;
      if (eff.u) run.u = 1;
      if (eff.s) run.s = eff.s;
      if (eff.f) run.f = eff.f;
      if (eff.c && eff.c !== '000000') run.c = eff.c;
      runs.push(run);
    };
    visit(pEl);
    return { a: align, r: normSpace(mergeRuns(runs)), brk: pageBreak };
  }

  // Walk the body and collect: flow paragraphs, table cells and text boxes.
  function collect(docEl, S, theme) {
    const out = { flow: [], cells: [], boxes: [] };
    const body = docEl.getElementsByTagNameNS(W, 'body')[0];
    if (!body) return out;

    const boxesIn = (pEl) => {
      const res = [];
      const all = pEl.getElementsByTagNameNS(W, 'txbxContent');
      for (let i = 0; i < all.length; i++) {
        const tb = all[i];
        // skip duplicates that sit inside mc:Fallback
        let n = tb.parentNode, fallback = false, nested = false;
        while (n && n !== pEl) {
          if (n.namespaceURI === MC && n.localName === 'Fallback') fallback = true;
          if (isW(n, 'txbxContent')) nested = true;
          n = n.parentNode;
        }
        if (!fallback && !nested) res.push(tb);
      }
      return res;
    };

    const readContainer = (el, target, ctx) => {
      for (let c = el.firstChild; c; c = c.nextSibling) {
        if (isW(c, 'p')) {
          boxesIn(c).forEach((tb) => {
            const paras = [];
            readContainer(tb, paras, ctx);
            out.boxes.push(paras);
          });
          target.push(readParagraph(c, S, theme, ctx));
        } else if (isW(c, 'tbl')) {
          readTable(c, ctx);
          target.push({ a: 'left', r: [], brk: false, tableEnd: true });
        } else if (isW(c, 'sdt')) {
          const content = kid(c, 'sdtContent');
          if (content) readContainer(content, target, ctx);
        } else if (isW(c, 'customXml') || isW(c, 'smartTag')) {
          readContainer(c, target, ctx);
        }
      }
    };
    const readTable = (tbl, ctx) => {
      kids(tbl, 'tr').forEach((tr) => {
        kids(tr, 'tc').forEach((tc) => {
          const paras = [];
          readContainer(tc, paras, ctx);
          out.cells.push(paras);
        });
      });
    };
    readContainer(body, out.flow, {});
    return out;
  }

  /* ---------- splitting into sections ---------- */
  const PRICE_RE = /^[\s.]*\$\s*\d[\d.,]*\s*(?:[½¼¾]|\d+\/\d+)?\s*(?:lb|lbs|oz|kg|g|each|ea|pc|pcs|pack|box|bag|jar|unit)?\b/i;
  function isPricePara(p) {
    const t = paraText(p).trim();
    return t.length > 0 && t.length <= 40 && PRICE_RE.test(t);
  }
  const ING_WORD = /\bingredients?\b/i;
  const ING_HINT = /\bingredients?\b|allerg|may contain|packed on|contains?\b/i;

  function isEmpty(p) { return !paraText(p).trim(); }

  function segment(paras) {
    // 1) split at blank paragraphs / breaks, 2) split after price lines,
    // 3) glue stray fragments back (a lone price line, or a lone title above "Ingredients")
    const groups = [];
    let cur = [];
    paras.forEach((p) => {
      if (p.tableEnd || isEmpty(p)) { if (cur.length) groups.push(cur); cur = []; if (p.brk && !isEmpty(p)) {} return; }
      cur.push(p);
      if (p.brk) { groups.push(cur); cur = []; }
    });
    if (cur.length) groups.push(cur);

    let blocks = [];
    groups.forEach((g) => {
      let b = [];
      g.forEach((p) => {
        b.push(p);
        if (isPricePara(p)) { blocks.push(b); b = []; }
      });
      if (b.length) blocks.push(b);
    });

    const merged = [];
    blocks.forEach((b) => {
      const prev = merged[merged.length - 1];
      const onlyPrice = b.length === 1 && isPricePara(b[0]);
      if (onlyPrice && prev && !prev.some(isPricePara)) { prev.push(b[0]); return; }
      merged.push(b);
    });
    blocks = [];
    for (let i = 0; i < merged.length; i++) {
      const b = merged[i];
      const text = b.map(paraText).join(' ').trim();
      const next = merged[i + 1];
      const looksTitleOnly = b.length <= 2 && text.length <= 70 && !ING_HINT.test(text) && !b.some(isPricePara);
      if (looksTitleOnly && next && ING_WORD.test(paraText(next[0]).slice(0, 20))) {
        merged[i + 1] = b.concat(next);
        continue;
      }
      blocks.push(b);
    }
    return blocks;
  }

  function classify(block) {
    const text = block.map(paraText).join(' ').trim();
    if (ING_HINT.test(text)) return 'ing';
    const words = block.filter((p) => !isPricePara(p)).map(paraText).join(' ').trim();
    if (words.length <= 80 && block.length <= 5) return 'label';
    return 'ing';
  }

  function cleanPriceRuns(runs) {
    return rewriteChars(runs, (cs) => {
      while (cs.length && /[\s.]/.test(cs[0].ch)) cs.shift();
      // trailing " ." left over from the original layout
      while (cs.length >= 2 && cs[cs.length - 1].ch === '.' && cs[cs.length - 2].ch === ' ') { cs.pop(); cs.pop(); }
      return cs;
    });
  }

  function makeIng(block, opts) {
    opts = opts || {};
    const tidy = opts.tidy !== false;
    const paras = block.filter((p) => !isEmpty(p));
    const priceIdx = [];
    paras.forEach((p, i) => { if (isPricePara(p)) priceIdx.push(i); });
    const firstPrice = priceIdx.length ? priceIdx[0] : paras.length;
    const textParas = paras.slice(0, firstPrice);
    const priceParas = paras.slice(firstPrice).filter(isPricePara);
    const afterPrice = paras.slice(firstPrice).filter((p) => !isPricePara(p));

    let titleRuns = [], bodyRuns = [];
    const all = joinParas(textParas);
    const full = all.map((r) => r.t).join('');
    const m = full.match(ING_WORD);
    const titleAlign = textParas[0] ? textParas[0].a : 'left';
    if (m && m.index > 0 && m.index <= 90) {
      [titleRuns, bodyRuns] = splitRunsAt(all, m.index);
    } else {
      // bold prefix as title
      let k = 0;
      for (; k < all.length; k++) if (!all[k].b && all[k].t.trim()) break;
      const boldLen = all.slice(0, k).reduce((n, r) => n + r.t.length, 0);
      if (k > 0 && boldLen > 0 && boldLen < full.length && boldLen <= 90) [titleRuns, bodyRuns] = splitRunsAt(all, boldLen);
      else if (textParas.length > 1) { titleRuns = textParas[0].r; bodyRuns = joinParas(textParas.slice(1)); }
      else { titleRuns = all; bodyRuns = []; }
    }
    titleRuns = normSpace(rewriteChars(titleRuns, (cs) => cs.map((c) => (c.ch === '\n' ? { ch: ' ', k: c.k } : c))));
    titleRuns = rewriteChars(titleRuns, (cs) => { while (cs.length && /[\s:\-–]/.test(cs[cs.length - 1].ch)) cs.pop(); return cs; });
    bodyRuns = tidy ? tidyPunct(bodyRuns) : normSpace(bodyRuns);
    const out = [];
    if (titleRuns.length) out.push({ a: titleAlign, r: titleRuns });
    if (bodyRuns.length) out.push({ a: textParas.length > 1 ? textParas[1].a : titleAlign, r: bodyRuns });
    afterPrice.forEach((p) => out.push({ a: p.a, r: tidy ? tidyPunct(p.r) : p.r }));
    priceParas.forEach((p) => out.push({ a: p.a, r: cleanPriceRuns(p.r) }));
    const name = titleRuns.map((r) => r.t).join('').trim() || full.slice(0, 60).trim();
    return { name, paras: out.filter((p) => p.r.length) };
  }

  function makeLabel(block) {
    const paras = block.filter((p) => !isEmpty(p)).map((p) => ({ a: p.a, r: p.r }));
    const named = paras.filter((p) => !isPricePara(p));
    const name = (named.length ? named : paras).map((p) => paraText(p).replace(/\n/g, ' ')).join(' ').replace(/\s+/g, ' ').trim();
    return { name, paras };
  }

  /* Parse a .docx. zip = loaded JSZip instance; DOMParserCtor = DOMParser.
     Returns { sections: [{kind, name, paras, from}], stats } */
  async function parseDocx(zip, DOMParserCtor, opts) {
    opts = opts || {};
    const read = async (p) => { const f = zip.file(p); return f ? f.async('string') : null; };
    const docXml = await read('word/document.xml');
    if (!docXml) throw new Error('This file has no Word document inside. Please choose a .docx file.');
    const parser = new DOMParserCtor();
    const parse = (s) => (s ? parser.parseFromString(s, 'application/xml') : null);
    const theme = readTheme(parse(await read('word/theme/theme1.xml')));
    const S = readStyles(parse(await read('word/styles.xml')), theme);
    const doc = parse(docXml);
    const got = collect(doc.documentElement, S, theme);

    const blocks = [];
    // table cells & text boxes: one section per container (split further if it holds several prices)
    got.cells.concat(got.boxes).forEach((paras) => {
      const ne = paras.filter((p) => !isEmpty(p));
      if (!ne.length) return;
      if (ne.filter(isPricePara).length > 1) segment(paras).forEach((b) => blocks.push({ b, from: 'table' }));
      else blocks.push({ b: ne, from: 'table' });
    });
    segment(got.flow).forEach((b) => blocks.push({ b, from: 'text' }));

    const force = opts.as; // 'label' | 'ing' | undefined
    const sections = blocks.map(({ b, from }) => {
      const kind = force || classify(b);
      const made = kind === 'label' ? makeLabel(b) : makeIng(b, opts);
      return { kind, name: made.name, paras: made.paras, from };
    }).filter((s) => s.paras.length && s.name);
    return { sections, stats: { tableCells: got.cells.length, textBoxes: got.boxes.length, flowParas: got.flow.length } };
  }

  /* ---------- names & matching ---------- */
  function normKey(name) {
    return String(name || '').toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(' ')
      .map((w) => (w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w))
      .join(' ');
  }
  function parasEqual(a, b) { return JSON.stringify(a || null) === JSON.stringify(b || null); }
  function parasToText(paras) { return (paras || []).map((p) => paraText(p)).join('\n'); }

  /* ---------- planning an import against the library ----------
     items: [{id, name, key, label, ing, src}]  ->  plan of new items and changes */
  function planImport(sections, items, fileName, opts) {
    opts = opts || {};
    const byKey = new Map();
    items.forEach((it) => { if (!byKey.has(it.key)) byKey.set(it.key, it); });
    const fresh = new Map(); // key -> new item created in this import
    const touched = new Map(); // id -> {item, changes}
    const seenInFile = new Map(); // field|key -> paras
    const plan = { adds: [], changes: [], same: 0, dupInFile: 0, differs: 0, rows: [] };
    let seq = items.reduce((n, it) => Math.max(n, it.seq || 0), 0);
    sections.forEach((sec) => {
      const field = sec.kind === 'label' ? 'label' : 'ing';
      let name = sec.name, key = normKey(name);
      const fk = field + '|' + key;
      if (seenInFile.has(fk)) {
        if (parasEqual(seenInFile.get(fk), sec.paras)) { plan.dupInFile++; plan.rows.push({ name, field, status: 'dup' }); return; }
        if (parasToText(seenInFile.get(fk)) === parasToText(sec.paras)) { plan.dupInFile++; plan.rows.push({ name, field, status: 'dup' }); return; }
        let n = 2;
        while (seenInFile.has(field + '|' + normKey(`${sec.name} (${n})`))) n++;
        name = `${sec.name} (${n})`; key = normKey(name);
      }
      seenInFile.set(field + '|' + key, sec.paras);
      const ex = byKey.get(key);
      const nw = fresh.get(key);
      if (nw) {
        if (!nw[field]) { nw[field] = sec.paras; nw.src[field] = fileName; plan.rows.push({ name, field, status: 'new' }); }
        return;
      }
      if (ex) {
        const cur = touched.has(ex.id) ? touched.get(ex.id).set[field] : undefined;
        const before = cur !== undefined ? cur : ex[field];
        if (!before) {
          const t = touched.get(ex.id) || { id: ex.id, name: ex.name, set: {} };
          t.set[field] = sec.paras; t.set.src = Object.assign({}, ex.src, t.set.src, { [field]: fileName });
          touched.set(ex.id, t); plan.rows.push({ name: ex.name, field, status: 'add-part' });
        } else if (parasEqual(before, sec.paras)) { plan.same++; plan.rows.push({ name: ex.name, field, status: 'same' }); }
        else if (opts.replace !== false) {
          const t = touched.get(ex.id) || { id: ex.id, name: ex.name, set: {} };
          t.set[field] = sec.paras; t.set.src = Object.assign({}, ex.src, t.set.src, { [field]: fileName });
          touched.set(ex.id, t); plan.differs++; plan.rows.push({ name: ex.name, field, status: 'update' });
        } else { plan.differs++; plan.rows.push({ name: ex.name, field, status: 'kept' }); }
        return;
      }
      const it = { name: name.trim(), key, label: null, ing: null, src: {}, seq: ++seq };
      it[field] = sec.paras; it.src[field] = fileName;
      fresh.set(key, it); plan.adds.push(it); plan.rows.push({ name, field, status: 'new' });
    });
    plan.changes = Array.from(touched.values());
    return plan;
  }

  /* ---------- auto label ---------- */
  // measure(text, sizePt, bold, font) -> width in points
  function fitLabelSize(text, widthPt, measure, maxPt, minPt, maxLines) {
    maxPt = maxPt || 24; minPt = minPt || 12; maxLines = maxLines || 3;
    const words = String(text).split(/\s+/).filter(Boolean);
    for (let s = maxPt; s >= minPt; s -= 1) {
      let lines = 1, line = 0, ok = true;
      const space = measure(' ', s);
      for (const w of words) {
        const ww = measure(w, s);
        if (ww > widthPt) { ok = false; break; }
        if (line === 0) line = ww;
        else if (line + space + ww <= widthPt) line += space + ww;
        else { lines++; line = ww; }
      }
      if (ok && lines <= maxLines) return s;
    }
    return minPt;
  }
  function autoLabel(name, sizePt) {
    return [{ a: 'left', r: [{ t: String(name).trim(), b: 1, s: Math.round((sizePt || 24) * 2), f: 'Arial' }] }];
  }

  /* ---------- writing the print document ---------- */
  const PAPER = { letter: [12240, 15840], a4: [11906, 16838] };
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

  function runXml(r) {
    let pr = '';
    if (r.f) pr += `<w:rFonts w:ascii="${esc(r.f)}" w:hAnsi="${esc(r.f)}" w:cs="${esc(r.f)}"/>`;
    if (r.b) pr += '<w:b/><w:bCs/>';
    if (r.i) pr += '<w:i/><w:iCs/>';
    if (r.c) pr += `<w:color w:val="${esc(r.c)}"/>`;
    if (r.s) pr += `<w:sz w:val="${r.s}"/><w:szCs w:val="${r.s}"/>`;
    if (r.u) pr += '<w:u w:val="single"/>';
    const parts = String(r.t).split('\n');
    const inner = parts.map((t, i) => (i ? '<w:br/>' : '') + (t ? `<w:t xml:space="preserve">${esc(t)}</w:t>` : '')).join('');
    return `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}${inner}</w:r>`;
  }
  const JC = { left: 'left', center: 'center', right: 'right', justify: 'both' };

  function cardParasXml(paras, kind) {
    return paras.map((p, i) => {
      const price = kind === 'ing' && isPricePara(p);
      const before = price && i > 0 ? 40 : 0;
      const after = kind === 'ing' && !price && i < paras.length - 1 ? 30 : 0;
      return `<w:p><w:pPr><w:spacing w:before="${before}" w:after="${after}" w:line="240" w:lineRule="auto"/><w:jc w:val="${JC[p.a] || 'left'}"/></w:pPr>${p.r.map(runXml).join('')}</w:p>`;
    }).join('') || '<w:p/>';
  }

  function borderXml(cut) {
    if (cut === 'none') return '<w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders>';
    const v = cut === 'solid' ? 'single' : 'dashed';
    const b = `w:val="${v}" w:sz="4" w:space="0" w:color="8C8C8C"`;
    return `<w:tblBorders><w:top ${b}/><w:left ${b}/><w:bottom ${b}/><w:right ${b}/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders>`;
  }

  function layoutNumbers(set) {
    const [pw, ph] = PAPER[set.paper] || PAPER.letter;
    const m = Math.round((set.margin || 0.4) * 1440);
    const gap = Math.max(0, Math.round((set.gap == null ? 0.15 : set.gap) * 1440));
    const usable = pw - 2 * m;
    const colW = (n) => Math.floor((usable - (n - 1) * gap) / n);
    return { pw, ph, m, gap, usable, colW, usableH: ph - 2 * m };
  }

  function sectPrXml(L, cols, continuous) {
    return `<w:sectPr>${continuous ? '<w:type w:val="continuous"/>' : ''}<w:pgSz w:w="${L.pw}" w:h="${L.ph}"/><w:pgMar w:top="${L.m}" w:right="${L.m}" w:bottom="${L.m}" w:left="${L.m}" w:header="0" w:footer="0" w:gutter="0"/><w:cols w:num="${cols}" w:space="${L.gap}"/><w:docGrid w:linePitch="360"/></w:sectPr>`;
  }

  /* sections: [{kind:'label'|'ing', cols, cards:[paras]}] in print order.
     Returns { 'word/document.xml': string, ... } */
  function buildDocxParts(sections, set) {
    const L = layoutNumbers(set);
    const spacerLine = Math.max(20, L.gap);
    const spacer = (sect) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${spacerLine}" w:lineRule="exact"/>${sect || ''}<w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:pPr></w:p>`;
    const minH = Math.round((set.labelHeight || 0) * 1440);
    let body = '';
    const live = sections.filter((s) => s.cards.length);
    live.forEach((sec, si) => {
      const w = L.colW(sec.cols);
      const isLabel = sec.kind === 'label';
      const mar = isLabel ? '<w:tblCellMar><w:top w:w="72" w:type="dxa"/><w:left w:w="130" w:type="dxa"/><w:bottom w:w="72" w:type="dxa"/><w:right w:w="130" w:type="dxa"/></w:tblCellMar>'
        : '<w:tblCellMar><w:top w:w="72" w:type="dxa"/><w:left w:w="115" w:type="dxa"/><w:bottom w:w="72" w:type="dxa"/><w:right w:w="115" w:type="dxa"/></w:tblCellMar>';
      sec.cards.forEach((paras, ci) => {
        const trH = isLabel && minH ? `<w:trHeight w:val="${minH}" w:hRule="atLeast"/>` : '';
        body += `<w:tbl><w:tblPr><w:tblW w:w="${w}" w:type="dxa"/><w:tblInd w:w="0" w:type="dxa"/>${borderXml(set.cut)}<w:tblLayout w:type="fixed"/>${mar}<w:tblLook w:val="0000" w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"/></w:tblPr><w:tblGrid><w:gridCol w:w="${w}"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/>${trH}</w:trPr><w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${isLabel ? '<w:vAlign w:val="center"/>' : ''}</w:tcPr>${cardParasXml(paras, sec.kind)}</w:tc></w:tr></w:tbl>`;
        const last = ci === sec.cards.length - 1;
        const notFinal = si < live.length - 1;
        body += spacer(last && notFinal ? sectPrXml(L, sec.cols, si > 0) : '');
      });
    });
    const lastSec = live[live.length - 1];
    body += sectPrXml(L, lastSec ? lastSec.cols : 1, live.length > 1);
    const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
    const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    return {
      '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>',
      '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>',
      'word/_rels/document.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>',
      'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}</w:body></w:document>`,
      'word/styles.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"/><w:sz w:val="16"/><w:szCs w:val="16"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style><w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>`,
      'word/settings.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings ${NS}><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`,
      'docProps/core.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>Labels and ingredients</dc:title><dc:creator>Label and Ingredients Maker</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`,
      'docProps/app.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Microsoft Office Word</Application></Properties>',
    };
  }

  root.LabelCore = {
    parseDocx, planImport, normKey, parasEqual, parasToText, paraText, isPricePara, mergeRuns, normSpace,
    fitLabelSize, autoLabel, buildDocxParts, layoutNumbers, PAPER,
  };
})(typeof window !== 'undefined' ? window : globalThis);

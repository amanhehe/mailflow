// directoryScraper.js
//
// Generalized faculty/staff directory scraper. Instead of guessing whether an
// individual link "looks like a name" against a fixed blocklist of nav words
// (which breaks on every new site's specific menu text), this looks for
// STRUCTURE that only a real listing of people has:
//
//   1. A <table> where one column is consistently links, and most of those
//      links look like names (e.g. IIM Mumbai's faculty table, numeric-ID URLs).
//   2. A cluster of links sharing the same URL path "shape" (same prefix,
//      different last segment — a name-slug OR a numeric id), where most of
//      the link text looks like names (e.g. IIMA's /faculty-directory/slug,
//      or /faculty/profile/40 style numeric IDs).
//   3. A cluster of sibling DOM elements (cards/list items) that repeat under
//      the same parent, where most contain a name-like link — for sites with
//      no consistent URL pattern at all.
//
// Nav menus and footers are stripped before any of this runs, which removes
// the majority of false positives by itself. The remaining strategies are
// tried in order and the first one that finds a confident cluster wins.
const cheerio = require('cheerio');

function scrapeProfiles(html, pageUrl) {
  const $ = cheerio.load(html);

  // Strip obvious non-content chrome first — removes most nav/footer junk
  // before any name-detection logic even runs.
  $('script, style, noscript, nav, header, footer, iframe, svg').remove();
  $('[class*="navbar" i], [class*="nav-menu" i], [id*="navbar" i], [class*="breadcrumb" i], [class*="sidebar" i], [class*="footer" i], [id*="footer" i], [class*="cookie" i], [class*="dropdown-menu" i], [class*="mega-menu" i]').remove();

  const TITLE_PREFIX = /^(prof(essor)?\.?|dr\.?|mr\.?|mrs\.?|ms\.?|shri|smt)\s+/i;
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const isAllCaps = (s) => {
    const letters = s.replace(/[^A-Za-z]/g, '');
    return letters.length > 3 && letters === letters.toUpperCase();
  };

  // Text-shape check. Deliberately loose on its own (lots of nav phrases are
  // "2-4 capitalized words" too) — it's only trustworthy combined with the
  // structural checks below, which is why each strategy also requires a
  // minimum cluster size and a minimum hit-rate before trusting its matches.
  const isLikelyPersonName = (text) => {
    const t = clean(text);
    if (t.length < 4 || t.length > 60) return false;
    if (/\d/.test(t)) return false;
    if (isAllCaps(t)) return false; // section headers tend to be ALL CAPS
    if (!/^[A-Za-z.\-'\u00C0-\u024F\s]+$/.test(t)) return false;
    const stripped = t.replace(TITLE_PREFIX, '');
    const words = stripped.split(/\s+/).filter(Boolean);
    if (words.length < 2 || words.length > 5) return false;
    if (!/^[A-Z]/.test(stripped)) return false;
    return true;
  };

  const toAbs = (href) => {
    try { return href.startsWith('http') ? href : new URL(href, pageUrl).href; } catch { return null; }
  };

  // Some directory markup concatenates a person's name directly against a
  // following label with no separating whitespace (e.g. an <img alt="Jane Doe">
  // plus a <strong>Jane Doe</strong> plus trailing text "Jane DoeFinance Dept").
  // Pull the name out using the most reliable signal available (alt/bold text),
  // falling back to a lowercase->uppercase boundary split.
  const extractNameAndArea = ($el, fullText) => {
    const boldText = clean($el.find('strong, b').first().text());
    const altText = clean($el.find('img[alt]').first().attr('alt') || '');
    let name = '';
    if (boldText && isLikelyPersonName(boldText)) name = boldText;
    else if (altText && isLikelyPersonName(altText)) name = altText;

    if (name) {
      const rest = clean(fullText.split(name).join(' '));
      return { name, area: rest };
    }
    const idx = fullText.search(/[a-z][A-Z]/);
    if (idx !== -1) {
      const candidateName = fullText.slice(0, idx + 1);
      if (isLikelyPersonName(candidateName)) {
        return { name: candidateName, area: clean(fullText.slice(idx + 1)) };
      }
    }
    return { name: fullText, area: '' };
  };

  let profiles = [];
  let strategyUsed = null;

  // ---------------- STRATEGY 1: TABLE-BASED DIRECTORY ----------------
  // Common on Indian university sites: one <tr> per person, one column with
  // a profile link (e.g. /faculty/profile/40 — note: NOT a name slug).
  $('table').each((ti, table) => {
    if (profiles.length >= 3) return;
    const $table = $(table);
    const rows = $table.find('tr').toArray();
    if (rows.length < 3) return;

    const rowData = rows.map((tr) => {
      const $cells = $(tr).find('td, th');
      const cellArr = $cells.toArray();
      let linkInfo = null;
      for (let ci = 0; ci < cellArr.length; ci++) {
        const $cell = $(cellArr[ci]);
        const $a = $cell.find('a[href]').first();
        if ($a.length) { linkInfo = { colIndex: ci, text: clean($a.text()), href: $a.attr('href') }; break; }
      }
      if (!linkInfo) return null;
      const cellTexts = cellArr.map((c) => clean($(c).text()));
      return { ...linkInfo, cellTexts };
    });

    const withLinks = rowData.filter(Boolean);
    if (withLinks.length < 3) return;

    const colCounts = {};
    withLinks.forEach((r) => { colCounts[r.colIndex] = (colCounts[r.colIndex] || 0) + 1; });
    const dominantCol = Object.entries(colCounts).sort((a, b) => b[1] - a[1])[0];
    if (!dominantCol || Number(dominantCol[1]) < 3) return;

    const candidateRows = withLinks.filter((r) => r.colIndex === Number(dominantCol[0]));
    const nameLikeRows = candidateRows.filter((r) => isLikelyPersonName(r.text));
    if (nameLikeRows.length < 3) return;
    if (nameLikeRows.length / candidateRows.length < 0.5) return;

    // Column is now structurally confirmed as "a list of people" — keep ALL
    // rows in it (not just the ones that individually pass the text-shape
    // check) so legitimate edge cases like "K.S.Ranjani" (no space between
    // initials) aren't dropped once the column itself is trustworthy.
    const tableProfiles = [];
    candidateRows.forEach((r) => {
      if (!r.text || r.text.length < 3) return;
      const fullHref = toAbs(r.href);
      if (!fullHref) return;
      const otherText = r.cellTexts
        .filter((_, idx) => idx !== r.colIndex)
        .filter((t) => t && !/^\d+$/.test(t))
        .join(' — ');
      tableProfiles.push({ name: r.text, raw_text: otherText || r.text, profile_url: fullHref });
    });

    if (tableProfiles.length >= 3) { profiles = tableProfiles; strategyUsed = 'table'; }
  });

  // ---------------- STRATEGY 2: REPEATED PROFILE-LIKE URL PREFIXES ----------------
  // Groups links by path-with-last-segment-stripped. Catches both name-slug
  // URLs (/faculty-directory/jane-doe) and numeric-ID URLs (/faculty/profile/40)
  // without needing the name to be derivable from the URL itself.
  if (profiles.length < 3) {
    const DIRECTORY_KEYWORDS = /(faculty|people|profile|staff|directory|person|team|member)/i;
    const groups = new Map();
    $('a[href]').each((i, el) => {
      const $el = $(el);
      const href = $el.attr('href') || '';
      const fullHref = toAbs(href);
      if (!fullHref) return;
      let u;
      try { u = new URL(fullHref); } catch { return; }
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length < 2) return;
      const prefix = u.origin + '/' + parts.slice(0, -1).join('/');
      const fullText = clean($el.text());
      if (!fullText) return;
      const { name, area } = extractNameAndArea($el, fullText);
      if (!groups.has(prefix)) groups.set(prefix, []);
      groups.get(prefix).push({ name, area, href: fullHref });
    });

    let bestGroup = null;
    for (const [prefix, links] of groups.entries()) {
      const seenHref = new Set();
      const uniq = [];
      for (const l of links) { if (!seenHref.has(l.href)) { seenHref.add(l.href); uniq.push(l); } }
      if (uniq.length < 3) continue;
      const nameLike = uniq.filter((l) => isLikelyPersonName(l.name));
      if (nameLike.length < 3) continue;
      const fraction = nameLike.length / uniq.length;
      const keywordMatch = DIRECTORY_KEYWORDS.test(prefix);
      const looksLikeDirectory = (keywordMatch && fraction >= 0.4) || (fraction >= 0.6 && nameLike.length >= 4);
      if (!looksLikeDirectory) continue;
      if (!bestGroup || nameLike.length > bestGroup.nameLike.length) bestGroup = { prefix, nameLike };
    }
    if (bestGroup) {
      profiles = bestGroup.nameLike.map((l) => ({ name: l.name, raw_text: l.area || l.name, profile_url: l.href }));
      strategyUsed = 'url-prefix';
    }
  }

  // ---------------- STRATEGY 3: REPEATED SIBLING BLOCKS (CARD LAYOUTS) ----------------
  // Last resort for sites with no table and no consistent URL shape at all:
  // find groups of sibling elements that repeat under the same parent, where
  // most contain a name-like link.
  if (profiles.length < 3) {
    const parentMap = new Map();
    $('a[href]').each((i, el) => {
      const $el = $(el);
      const fullText = clean($el.text());
      if (!fullText) return;
      const href = $el.attr('href');
      const fullHref = href ? toAbs(href) : null;
      const { name, area } = extractNameAndArea($el, fullText);
      const parent = el.parent;
      if (!parent) return;
      // If the link itself has no extra context, the area/department text
      // often sits in the surrounding container instead (e.g.
      // "<li><a>Jane Doe</a> — Behavioral Economics</li>").
      let containerArea = area;
      if (!containerArea) {
        const containerText = clean($(parent).text());
        containerArea = clean(containerText.split(name).join(' '));
      }
      if (!parentMap.has(parent)) parentMap.set(parent, []);
      parentMap.get(parent).push({ name, area: containerArea, href: fullHref });
    });

    const siblingGroups = new Map();
    for (const [parentEl, entries] of parentMap.entries()) {
      const grandparent = parentEl.parent;
      if (!grandparent) continue;
      if (!siblingGroups.has(grandparent)) siblingGroups.set(grandparent, []);
      siblingGroups.get(grandparent).push(...entries);
    }

    let bestGroup = null;
    for (const [, entries] of siblingGroups.entries()) {
      if (entries.length < 4) continue;
      const seenHref = new Set();
      const uniq = [];
      for (const e of entries) { if (e.href && !seenHref.has(e.href)) { seenHref.add(e.href); uniq.push(e); } }
      if (uniq.length < 4) continue;
      const nameLike = uniq.filter((e) => isLikelyPersonName(e.name));
      if (nameLike.length < 4) continue;
      if (nameLike.length / uniq.length < 0.5) continue;
      if (!bestGroup || nameLike.length > bestGroup.length) bestGroup = nameLike;
    }
    if (bestGroup) {
      profiles = bestGroup.map((e) => ({ name: e.name, raw_text: e.area || e.name, profile_url: e.href || pageUrl }));
      strategyUsed = 'sibling-cards';
    }
  }

  const finalSeen = new Set();
  const deduped = [];
  for (const p of profiles) {
    const key = p.name + '|' + p.profile_url;
    if (finalSeen.has(key)) continue;
    finalSeen.add(key);
    deduped.push(p);
  }

  return { profiles: deduped.slice(0, 100), count: deduped.length, strategyUsed };
}

module.exports = { scrapeProfiles };

const express = require('express');
const cheerio = require('cheerio');
const { pool } = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { scrapeProfiles } = require('./directoryScraper');
const router = express.Router();

// ---------------------------------------------------------------------------
// STEP 1: Scrape a faculty/contact directory page and extract raw profile text
// ---------------------------------------------------------------------------
// POST /api/personalize/scrape
// body: { url: "https://university.edu/faculty-directory" }
// returns: { profiles: [{ name, raw_text, profile_url }] }
//
// The actual extraction logic lives in directoryScraper.js. It works by
// detecting STRUCTURE (a table of people, a cluster of same-shaped profile
// URLs, or a repeating block of sibling cards) rather than guessing from a
// site-specific blocklist of "nav-sounding" words — that's what kept breaking
// on every new university site (each has different nav text, different URL
// shapes — some use name slugs, some use numeric profile IDs).
router.post('/scrape', authMiddleware, async (req, res) => {
  try {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: 'url is required' });

    const response = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    });
    if (!response.ok) {
      return res.status(502).json({ error: `Failed to fetch page (status ${response.status})` });
    }
    const html = await response.text();
    const { profiles, count, strategyUsed } = scrapeProfiles(html, url);

    res.json({ profiles, count, strategy: strategyUsed });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// STEP 1b: Enrich a profile by visiting its individual page for fuller bio text
// ---------------------------------------------------------------------------
// POST /api/personalize/enrich
// body: { profile_url }
// returns: { raw_text }
router.post('/enrich', authMiddleware, async (req, res) => {
  try {
    const { profile_url } = req.body;
    if (!profile_url) return res.status(400).json({ error: 'profile_url is required' });

    const response = await fetch(profile_url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    });
    if (!response.ok) return res.status(502).json({ error: `Failed to fetch profile (status ${response.status})` });

    const html = await response.text();
    const $ = cheerio.load(html);
    $('script, style, nav, header, footer').remove();

    // Try common content containers first, else fall back to body text
    let text = '';
    const containers = ['.faculty-bio', '.profile-content', 'main', '.content', 'article', 'body'];
    for (const sel of containers) {
      const t = $(sel).first().text().replace(/\s+/g, ' ').trim();
      if (t.length > 200) { text = t; break; }
    }

    res.json({ raw_text: text.slice(0, 3000) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// STEP 2: AI-personalize a single profile against the user's background
// ---------------------------------------------------------------------------
// POST /api/personalize/generate
// body: { name, raw_text, user_background }
// returns: { specific_research, relevant_work }
router.post('/generate', authMiddleware, async (req, res) => {
  try {
    const { name, raw_text, user_background } = req.body;
    if (!name || !raw_text) return res.status(400).json({ error: 'name and raw_text are required' });

    const background = user_background || `Second-year Chemical Engineering student at IIT Bombay.
Background: backtested trading strategies (MACD, RSI, Supertrend) on 15+ years of stock data in C++, integrated a PyTorch neural network achieving +115% higher returns; evaluated Blinkit's early-stage business model in a course project; pitched a legal-tech startup at IIT Bombay's E-Cell; completed Yale's Financial Markets course and Bloomberg Market Concepts.`;

    const prompt = `You are helping a student write an honest, non-exaggerated cold email to a professor/contact for a research internship or job opportunity.

Given this profile text scraped from a faculty page:
Name: ${name}
Profile text: ${raw_text}

And the student's actual background:
${background}

Generate TWO things as JSON only (no markdown, no explanation):
1. "specific_research" - a specific, accurate 1-sentence description of this person's research area/expertise, based ONLY on what's in the profile text. Do not invent details not present in the text.
2. "relevant_work" - 1 honest sentence connecting the student's ACTUAL background above to this person's research area. Do NOT exaggerate or invent achievements. If the connection is weak, keep it general (e.g. "completed relevant coursework").

Return ONLY valid JSON: {"specific_research": "...", "relevant_work": "..."}`;

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': process.env.GEMINI_API_KEY
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }]
        })
      }
    );

    const data = await response.json();
    if (data.error) return res.status(500).json({ error: data.error.message });

    const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const cleaned = text.replace(/```json|```/g, '').trim();
    let parsed;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      return res.status(500).json({ error: 'AI response was not valid JSON', raw: text });
    }

    res.json(parsed);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// STEP 3: Batch personalize - scrape + generate (+ optionally fill an
// explicit {{variable}} draft template) for all profiles, optionally save
// directly as contacts to a sequence.
// ---------------------------------------------------------------------------
// POST /api/personalize/batch
// body: { url, user_background, sequence_id (optional), email_domain (optional),
//         draft (optional) — a template containing explicit {{variable}}
//         placeholders (e.g. {{full_name}}, {{specific_research}}). If
//         provided, merged_email is produced by literal substitution AFTER
//         the AI extracts the facts — the AI never touches the draft's
//         wording at all, so there's no risk of it rephrasing or
//         restructuring anything you wrote. Supported tokens:
//         {{first_name}} {{full_name}} {{email}} {{department}}
//         {{specific_research}} {{relevant_work}}
function fillTemplate(template, values) {
  let out = template;
  for (const [key, val] of Object.entries(values)) {
    out = out.split(`{{${key}}}`).join(val || '');
  }
  return out;
}

const FIXED_VAR_KEYS = new Set(['first_name', 'full_name', 'email', 'department', 'specific_research', 'relevant_work']);

// Custom variables come from the user, but still get sanitized server-side
// (not just trusted from the frontend) before being spliced into the Gemini
// prompt or used as object keys.
function sanitizeVarKey(raw) {
  return (raw || '').toString().trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
}

function cleanCustomVariables(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const v of rawList) {
    const key = sanitizeVarKey(v && v.key);
    if (!key || FIXED_VAR_KEYS.has(key) || seen.has(key)) continue;
    seen.add(key);
    const mode = v && v.mode === 'ai' ? 'ai' : 'static';
    out.push({
      key,
      mode,
      value: ((v && v.value) || '').toString().slice(0, 500),
      instruction: ((v && v.instruction) || '').toString().slice(0, 300),
    });
  }
  return out;
}

router.post('/batch', authMiddleware, async (req, res) => {
  try {
    const { url, user_background, sequence_id, email_domain, draft } = req.body;
    if (!url) return res.status(400).json({ error: 'url is required' });
    const customVariables = cleanCustomVariables(req.body.custom_variables);
    const staticVars = customVariables.filter((v) => v.mode === 'static');
    const aiVars = customVariables.filter((v) => v.mode === 'ai');

    // Reuse scrape logic via internal fetch to this same server
    const scrapeRes = await fetch(`${process.env.BACKEND_URL}/api/personalize/scrape`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: req.headers.authorization
      },
      body: JSON.stringify({ url })
    });
    const { profiles } = await scrapeRes.json();
    if (!profiles || profiles.length === 0) {
      return res.status(404).json({ error: 'No profiles found on this page. Try a more specific faculty directory URL.' });
    }

    const results = [];
    for (const profile of profiles.slice(0, 15)) { // cap at 15 per batch - stays within Gemini free tier (15 RPM)
      try {
        // Enrich: if raw_text is short (just an area/department name from the
        // listing page), visit the individual profile page for real bio text
        let enrichedText = profile.raw_text;
        if (enrichedText.length < 150 && profile.profile_url && profile.profile_url !== url) {
          try {
            const enrichResp = await fetch(profile.profile_url, {
              headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
            });
            if (enrichResp.ok) {
              const enrichHtml = await enrichResp.text();
              const $$ = cheerio.load(enrichHtml);
              $$('script, style, nav, header, footer').remove();
              let fuller = '';
              for (const sel of ['.faculty-bio', '.profile-content', 'main', '.content', 'article', 'body']) {
                const t = $$(sel).first().text().replace(/\s+/g, ' ').trim();
                if (t.length > 200) { fuller = t; break; }
              }
              if (fuller) enrichedText = fuller.slice(0, 3000);
            }
          } catch { /* fall back to listing-page text below */ }
        }

        const backgroundText = user_background || 'Second-year Chemical Engineering student at IIT Bombay with finance projects (algorithmic trading, startup evaluation) and Yale/Bloomberg finance certifications.';

        // If the user defined any AI-extracted custom variables, ask for them
        // in the same call — same honesty rule as the built-in fields: empty
        // string if it's not actually in the text, never invent it.
        const aiVarsBlock = aiVars.length
          ? `\n\nAlso return these additional fields, extracted only from the profile text above. If the information isn't present in the text, return an empty string for that field — do not invent it:\n` +
            aiVars.map((v) => `- "${v.key}": ${v.instruction || ('the ' + v.key.replace(/_/g, ' '))}`).join('\n')
          : '';
        const aiVarsSchema = aiVars.map((v) => `, "${v.key}": "..."`).join('');

        // The AI's ONLY job is extracting facts from the bio text. It never
        // sees or touches the draft — so there is nothing for it to rewrite.
        const prompt = `You are helping extract facts for an honest, non-exaggerated cold email a student is sending to a professor/contact for a research internship or job opportunity.

Profile name: ${profile.name}
Profile text: ${enrichedText}

Student background: ${backgroundText}
${aiVarsBlock}

Return ONLY JSON (no markdown fences): {"specific_research": "1 sentence on their actual research area from the text above, no invention. If the text only gives a department/area name with no detail, just state that department/area honestly rather than inventing specifics.", "relevant_work": "1 honest sentence connecting student background to their area, no exaggeration", "first_name": "their first name only", "guessed_email": "best guess email in format firstname@${email_domain || 'domain.edu'} using their actual first name, lowercase, no spaces"${aiVarsSchema}}`;

        const genRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': process.env.GEMINI_API_KEY
            },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: prompt }] }]
            })
          }
        );
        const genData = await genRes.json();

        if (genData.error) {
          console.error(`❌ Personalize AI error for "${profile.name}":`, genData.error.message || genData.error);
          results.push({ full_name: profile.name, profile_url: profile.profile_url, error: genData.error.message || 'AI request failed' });
          // Gemini free tier rate limit: back off longer on error (likely 429)
          await new Promise(r => setTimeout(r, 4000));
          continue;
        }
        const rawText = genData.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!rawText) {
          console.error(`❌ Personalize: empty AI response for "${profile.name}"`, JSON.stringify(genData).slice(0, 300));
          results.push({ full_name: profile.name, profile_url: profile.profile_url, error: 'Empty AI response' });
          continue;
        }

        const text = rawText.replace(/```json|```/g, '').trim();
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch (parseErr) {
          console.error(`❌ Personalize: AI response wasn't valid JSON for "${profile.name}":`, text.slice(0, 200));
          results.push({ full_name: profile.name, profile_url: profile.profile_url, error: 'AI response was not valid JSON' });
          continue;
        }

        const firstName = parsed.first_name || profile.name.split(' ')[0];
        const guessedEmail = parsed.guessed_email || '';
        const specificResearch = parsed.specific_research || '';
        const relevantWork = parsed.relevant_work || '';
        // {{department}} comes straight from the scraped listing data, not
        // the AI — it's already known, no need to ask the model to repeat it.
        const department = profile.raw_text || '';

        // Custom variable values: static ones are the same for every
        // contact (e.g. {{my_linkedin}}); AI ones come from this same parsed
        // response, falling back to '' (never inventing a missing value).
        const customValues = {};
        for (const v of staticVars) customValues[v.key] = v.value;
        for (const v of aiVars) customValues[v.key] = (parsed[v.key] || '').toString();

        // Deterministic substitution — plain string replace, no AI involved.
        // This is what makes the merge step 100% reliable: it CANNOT rephrase,
        // reorder, or drop anything in your draft, because it never reads or
        // reasons about the draft's prose at all.
        const mergedEmail = draft
          ? fillTemplate(draft, {
              first_name: firstName,
              full_name: profile.name,
              email: guessedEmail,
              department,
              specific_research: specificResearch,
              relevant_work: relevantWork,
              ...customValues,
            })
          : '';

        console.log(`✅ Personalized: ${profile.name}`);
        results.push({
          full_name: profile.name,
          first_name: firstName,
          email: guessedEmail,
          specific_research: specificResearch,
          relevant_work: relevantWork,
          department,
          ...customValues,
          merged_email: mergedEmail,
          profile_url: profile.profile_url
        });

        // Gemini free tier: 15 requests/min on Flash-Lite -> ~4s between calls is safe
        await new Promise(r => setTimeout(r, 4200));
      } catch (e) {
        console.error(`❌ Personalize: unexpected error for "${profile.name}":`, e.message);
        results.push({ full_name: profile.name, profile_url: profile.profile_url, error: e.message });
      }
    }

    // Optionally save straight into a sequence as contacts
    if (sequence_id) {
      for (const r of results) {
        if (!r.email) continue;
        await pool.query(
          `INSERT INTO contacts (sequence_id, email, data) VALUES ($1, $2, $3)`,
          [sequence_id, r.email, JSON.stringify(r)]
        );
      }
    }

    res.json({ results, count: results.length, saved_to_sequence: !!sequence_id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// STEP 4: Merge a draft email template with each contact's personalization
// data so the research area and relevant work read as one natural paragraph,
// not stitched-together fragments.
// ---------------------------------------------------------------------------
// POST /api/personalize/merge-draft
// body: { draft, contacts: [{ first_name, full_name, specific_research, relevant_work, email, ... }] }
// returns: { results: [{ ...contact, merged_email }] }
router.post('/merge-draft', authMiddleware, async (req, res) => {
  try {
    const { draft, contacts } = req.body;
    if (!draft) return res.status(400).json({ error: 'draft is required' });
    if (!contacts || !Array.isArray(contacts) || contacts.length === 0) {
      return res.status(400).json({ error: 'contacts array is required' });
    }

    const results = [];
    for (const contact of contacts.slice(0, 50)) {
      try {
        const prompt = `You are helping a student insert specific details into a fixed cold email draft.

FIXED DRAFT (the student's exact wording — DO NOT rewrite, rephrase, shorten, lengthen, or restructure ANY sentence in this draft that doesn't directly involve the research/background details below):
"""
${draft}
"""

DETAILS TO INSERT FOR THIS RECIPIENT:
Name: ${contact.full_name || contact.name}
Their research area (use ONLY this, do not invent anything beyond it): ${contact.specific_research || 'Not specified'}
Honest connection to student's background (use ONLY this, do not invent or exaggerate): ${contact.relevant_work || 'Not specified'}

TASK:
Take the FIXED DRAFT above and output it almost verbatim, making only these two types of changes:
1. Replace the recipient's name placeholder/greeting correctly (e.g. "Dear Professor [Name]" or "Hi [Name]") using their actual name in the same greeting style the draft already uses.
2. Wherever the draft mentions or gestures at "their research", "your work", "my background", or has a placeholder/bracket for these — insert the specific research area and relevant work details so that exact spot reads as a grammatically correct, natural phrase. Adjust ONLY the wording immediately around the insertion point (e.g. articles, verb agreement, connecting words) so it flows — do not touch any other sentence in the draft.

Every other word, sentence, and the overall structure, length, tone, and ordering of the draft must remain EXACTLY as the student wrote it. Do not add new sentences. Do not remove sentences. Do not summarize. Do not improve sentences unrelated to the insertion points, even if they could be phrased better.

Return ONLY the final email text, no explanation, no markdown formatting, no quotes around it`;

        const genRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': process.env.GEMINI_API_KEY
            },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: prompt }] }]
            })
          }
        );
        const genData = await genRes.json();

        if (genData.error) {
          console.error(`❌ Merge-draft error for "${contact.full_name}":`, genData.error.message || genData.error);
          results.push({ ...contact, merged_email: '', error: genData.error.message || 'AI request failed' });
          await new Promise(r => setTimeout(r, 4000));
          continue;
        }

        const mergedText = genData.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (!mergedText) {
          results.push({ ...contact, merged_email: '', error: 'Empty AI response' });
          continue;
        }

        console.log(`✅ Merged draft for: ${contact.full_name}`);
        results.push({ ...contact, merged_email: mergedText });

        // Stay within Gemini free tier (15 RPM on Flash-Lite)
        await new Promise(r => setTimeout(r, 4200));
      } catch (e) {
        console.error(`❌ Merge-draft unexpected error for "${contact.full_name}":`, e.message);
        results.push({ ...contact, merged_email: '', error: e.message });
      }
    }

    res.json({ results, count: results.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;

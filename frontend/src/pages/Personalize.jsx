import { useState, useRef, useMemo } from 'react';
import toast from 'react-hot-toast';
import api from '../utils/api';

// Built-in variables the backend always knows how to fill. {{department}}
// comes straight from the scraped listing/table row; specific_research and
// relevant_work come from the AI's per-contact extraction step.
const VARIABLES = [
  { key: 'first_name', label: 'First name' },
  { key: 'full_name', label: 'Full name' },
  { key: 'email', label: 'Email' },
  { key: 'department', label: 'Department' },
  { key: 'specific_research', label: 'Research' },
  { key: 'relevant_work', label: 'Your angle' },
];
const FIXED_KEYS = VARIABLES.map((v) => v.key);

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function sanitizeKey(raw) {
  return raw.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
}

export default function Personalize() {
  // Draft now comes FIRST — it no longer waits on a prior successful scrape.
  const [draft, setDraft] = useState('');
  const textareaRef = useRef(null);
  const overlayRef = useRef(null);

  // Custom variables you define yourself: { key, mode: 'static'|'ai', value, instruction }
  // 'static'  -> same value inserted for every contact (e.g. your LinkedIn URL)
  // 'ai'      -> the backend asks Gemini to pull this from each contact's profile text
  const [customVariables, setCustomVariables] = useState([]);
  const [showAddVar, setShowAddVar] = useState(false);
  const [newVarName, setNewVarName] = useState('');
  const [newVarMode, setNewVarMode] = useState('static');
  const [newVarValue, setNewVarValue] = useState('');

  const [url, setUrl] = useState('');
  const [emailDomain, setEmailDomain] = useState('');
  const [background, setBackground] = useState(
    `Second-year Chemical Engineering student at IIT Bombay. Backtested trading strategies (MACD, RSI, Supertrend) on 15+ years of stock data in C++, integrated a PyTorch neural network achieving +115% higher returns. Evaluated Blinkit's early-stage business model in a course project. Pitched a legal-tech startup at IIT Bombay's E-Cell. Completed Yale's Financial Markets course and Bloomberg Market Concepts.`
  );
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState([]);
  const [selectedIdx, setSelectedIdx] = useState(0);

  const allKeys = useMemo(() => [...FIXED_KEYS, ...customVariables.map((v) => v.key)], [customVariables]);
  // Two SEPARATE regex objects (not one reused for both replace and test) —
  // sharing a single global-flag regex across .replace() and .test() calls
  // causes its internal lastIndex to carry over between them, which makes
  // .test() flip-flop incorrectly on repeated calls.
  const tokenReplaceRe = useMemo(() => new RegExp(`\\{\\{\\s*(${allKeys.join('|')})\\s*\\}\\}`, 'g'), [allKeys]);
  const tokenTestRe = useMemo(() => new RegExp(`\\{\\{\\s*(${allKeys.join('|')})\\s*\\}\\}`), [allKeys]);

  const highlightedHtml = useMemo(() => {
    const escaped = escapeHtml(draft);
    return escaped.replace(tokenReplaceRe, (match) => (
      `<span style="color:#a78bfa;background:rgba(167,139,250,0.18);font-weight:600;">${match}</span>`
    )) + '\n'; // trailing newline keeps the last empty line from collapsing
  }, [draft, tokenReplaceRe]);

  const hasAnyVariable = useMemo(() => tokenTestRe.test(draft), [draft, tokenTestRe]);

  const insertVariable = (key) => {
    const el = textareaRef.current;
    const token = `{{${key}}}`;
    if (!el) { setDraft((d) => d + token); return; }
    const start = el.selectionStart ?? draft.length;
    const end = el.selectionEnd ?? draft.length;
    const newValue = draft.slice(0, start) + token + draft.slice(end);
    setDraft(newValue);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + token.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const syncScroll = () => {
    if (overlayRef.current && textareaRef.current) {
      overlayRef.current.scrollTop = textareaRef.current.scrollTop;
      overlayRef.current.scrollLeft = textareaRef.current.scrollLeft;
    }
  };

  const addCustomVariable = () => {
    const key = sanitizeKey(newVarName);
    if (!key) { toast.error('Give the variable a name'); return; }
    if (FIXED_KEYS.includes(key) || customVariables.some((v) => v.key === key)) {
      toast.error(`{{${key}}} already exists — pick a different name`);
      return;
    }
    if (!newVarValue.trim()) {
      toast.error(newVarMode === 'static' ? 'Add the value to insert for every contact' : "Describe what to pull from each contact's profile");
      return;
    }
    setCustomVariables((prev) => [...prev, {
      key,
      mode: newVarMode,
      value: newVarMode === 'static' ? newVarValue.trim() : '',
      instruction: newVarMode === 'ai' ? newVarValue.trim() : '',
    }]);
    setNewVarName('');
    setNewVarValue('');
    setNewVarMode('static');
    setShowAddVar(false);
    toast.success(`Added {{${key}}}`);
  };

  const removeCustomVariable = (key) => {
    setCustomVariables((prev) => prev.filter((v) => v.key !== key));
  };

  const runBatch = async () => {
    if (!draft.trim()) { toast.error('Paste your draft email first'); return; }
    if (!hasAnyVariable) {
      toast.error('Add at least one {{variable}} to your draft (e.g. {{specific_research}}) so it actually personalizes per contact');
      return;
    }
    if (!url.trim()) { toast.error('Paste a faculty directory URL'); return; }
    setLoading(true);
    setResults([]);
    try {
      // Draft is sent as a literal template — the backend fills in
      // {{variables}} with plain string substitution AFTER the AI extracts
      // facts about each contact. The AI never sees or rewrites your draft.
      const res = await api.post('/personalize/batch', {
        url: url.trim(),
        user_background: background,
        email_domain: emailDomain.trim() || undefined,
        draft: draft.trim(),
        custom_variables: customVariables,
      });
      const ok = (res.data.results || []).filter(r => !r.error);
      setResults(res.data.results || []);
      setSelectedIdx(0);
      toast.success(`Generated ${ok.length} personalized emails`);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to generate. Try a different URL.');
    } finally {
      setLoading(false);
    }
  };

  const downloadCSV = (rows, filename) => {
    if (rows.length === 0) return;
    const headers = Object.keys(rows[0]);
    const csvRows = rows.map(r => headers.map(h => `"${(r[h] || '').toString().replace(/"/g, '""')}"`).join(','));
    const csv = [headers.join(','), ...csvRows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
  };

  const successCount = results.filter(r => !r.error && r.merged_email).length;
  const pillBtnStyle = {
    fontSize: 12, padding: '4px 10px', borderRadius: 6,
    border: '1px solid var(--border)', background: 'var(--bg2)',
    color: '#a78bfa', cursor: 'pointer', fontWeight: 600,
  };

  return (
    <div className="page" style={{ padding: 32, maxWidth: 900, overflowY: 'auto', height: '100%' }}>      <h1 style={{ marginBottom: 4 }}>✨ Personalization Engine</h1>
      <p style={{ color: 'var(--text2)', marginBottom: 24 }}>
        Paste your draft first and drop in {`{{variables}}`} where you want each contact's details to go.
        Then point it at a directory — it scrapes, fills in the variables, and that's the email. Nothing else gets rewritten.
      </p>

      {/* ---------------- STEP 1: DRAFT FIRST, WITH VARIABLES ---------------- */}
      <div className="card" style={{ padding: 20, marginBottom: 20 }}>
        <h3 style={{ marginBottom: 12 }}>Step 1 — Your draft email</h3>
        <p style={{ fontSize: 13, color: 'var(--text2)', marginBottom: 12 }}>
          Click a variable to insert it at your cursor, or type {`{{specific_research}}`} etc. directly.
          Everything outside the variables is sent exactly as written — only the highlighted tokens get replaced per contact.
        </p>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8, alignItems: 'center' }}>
          <span style={{ fontSize: 12, color: 'var(--text3)', marginRight: 4 }}>Variables:</span>
          {VARIABLES.map((v) => (
            <button
              key={v.key}
              type="button"
              onClick={() => insertVariable(v.key)}
              style={pillBtnStyle}
              title={`Insert {{${v.key}}}`}
            >
              {`{{${v.key}}}`}
            </button>
          ))}
          {customVariables.map((v) => (
            <span key={v.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
              <button
                type="button"
                onClick={() => insertVariable(v.key)}
                style={pillBtnStyle}
                title={v.mode === 'static' ? `Same for everyone: "${v.value}"` : `AI-extracted: ${v.instruction}`}
              >
                {`{{${v.key}}}`}
              </button>
              <button
                type="button"
                onClick={() => removeCustomVariable(v.key)}
                title={`Remove {{${v.key}}}`}
                style={{ border: 'none', background: 'none', color: 'var(--text3)', cursor: 'pointer', fontSize: 14, padding: '0 4px' }}
              >
                ×
              </button>
            </span>
          ))}
          <button
            type="button"
            onClick={() => setShowAddVar((s) => !s)}
            style={{ ...pillBtnStyle, color: 'var(--text2)', border: '1px dashed var(--border)', background: 'transparent' }}
          >
            + Add variable
          </button>
        </div>

        {showAddVar && (
          <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12, marginBottom: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <input
              className="input"
              placeholder="Variable name, e.g. linkedin_url or lab_name"
              value={newVarName}
              onChange={(e) => setNewVarName(e.target.value)}
            />
            <div style={{ display: 'flex', gap: 12, fontSize: 13 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                <input type="radio" checked={newVarMode === 'static'} onChange={() => setNewVarMode('static')} />
                Same value for everyone
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                <input type="radio" checked={newVarMode === 'ai'} onChange={() => setNewVarMode('ai')} />
                Extract from their profile (AI)
              </label>
            </div>
            <input
              className="input"
              placeholder={newVarMode === 'static'
                ? 'The value to insert, e.g. your LinkedIn URL'
                : 'What should the AI look for? e.g. "the name of their research lab, if mentioned"'}
              value={newVarValue}
              onChange={(e) => setNewVarValue(e.target.value)}
            />
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-primary" type="button" onClick={addCustomVariable}>Add</button>
              <button className="btn" type="button" onClick={() => setShowAddVar(false)}>Cancel</button>
            </div>
          </div>
        )}

        <div style={{ position: 'relative' }}>
          <div
            ref={overlayRef}
            aria-hidden="true"
            style={{
              position: 'absolute', inset: 0, margin: 0,
              padding: '12px 14px',
              whiteSpace: 'pre-wrap', wordWrap: 'break-word',
              overflow: 'auto', pointerEvents: 'none',
              color: 'var(--text1)', fontFamily: 'inherit', fontSize: 14, lineHeight: 1.6,
              borderRadius: 8, border: '1px solid transparent',
            }}
            dangerouslySetInnerHTML={{ __html: highlightedHtml }}
          />
          <textarea
            ref={textareaRef}
            className="input"
            style={{
              position: 'relative', minHeight: 220, fontFamily: 'inherit', fontSize: 14, lineHeight: 1.6,
              color: 'transparent', caretColor: 'var(--text1)', background: 'transparent',
              padding: '12px 14px',
            }}
            placeholder={`Dear {{full_name}},\n\nI hope you are doing well. I am Aman Jain, a second-year undergraduate student at IIT Bombay...\n\nI am writing to express interest in your work on {{specific_research}}. My background connects to your work in that {{relevant_work}}.\n\nI have attached my resume for your consideration.\n\nWarm regards,\nAman Jain`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onScroll={syncScroll}
          />
        </div>
        <p style={{ fontSize: 12, color: 'var(--text3)', marginTop: 8 }}>
          💡 Purple highlights show variables — recipients see the real value, never the {`{{...}}`} text.
        </p>
      </div>

      {/* ---------------- STEP 2: DIRECTORY + BACKGROUND ---------------- */}
      <div className="card" style={{ padding: 20, marginBottom: 20 }}>
        <h3 style={{ marginBottom: 12 }}>Step 2 — Directory to pull contacts from</h3>
        <label className="label">FACULTY / DIRECTORY PAGE URL</label>
        <input
          className="input"
          placeholder="https://university.edu/department/faculty"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />

        <label className="label" style={{ marginTop: 16 }}>EMAIL DOMAIN (for guessing addresses)</label>
        <input
          className="input"
          placeholder="e.g. university.edu"
          value={emailDomain}
          onChange={(e) => setEmailDomain(e.target.value)}
        />

        <label className="label" style={{ marginTop: 16 }}>YOUR BACKGROUND (used for honest personalization)</label>
        <textarea
          className="input"
          style={{ minHeight: 100 }}
          value={background}
          onChange={(e) => setBackground(e.target.value)}
        />

        <button className="btn btn-primary" style={{ marginTop: 16 }} onClick={runBatch} disabled={loading}>
          {loading ? 'Scraping & filling in your draft... (this can take a few minutes)' : '⚡ Generate Personalized Emails'}
        </button>
      </div>

      {/* ---------------- RESULTS ---------------- */}
      {results.length > 0 && (
        <div className="card" style={{ padding: 20 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <h3>{successCount} / {results.length} emails generated</h3>
            <button className="btn" onClick={() => downloadCSV(results, 'personalized_emails.csv')}>⬇ Download CSV</button>
          </div>

          <div style={{ display: 'flex', gap: 16 }}>
            <div style={{ width: 220, maxHeight: 500, overflowY: 'auto', borderRight: '1px solid var(--border)', paddingRight: 12 }}>
              {results.map((r, i) => (
                <div
                  key={i}
                  onClick={() => setSelectedIdx(i)}
                  style={{
                    padding: '8px 10px', borderRadius: 6, cursor: 'pointer', fontSize: 13,
                    background: i === selectedIdx ? 'var(--bg2)' : 'transparent',
                    color: r.error ? 'var(--danger)' : 'inherit'
                  }}
                >
                  {r.full_name}
                </div>
              ))}
            </div>
            <div style={{ flex: 1 }}>
              {results[selectedIdx]?.merged_email ? (
                <>
                  <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 14, lineHeight: 1.6 }}>
                    {results[selectedIdx].merged_email}
                  </pre>
                  <div style={{ marginTop: 12, fontSize: 12, color: 'var(--text3)' }}>
                    <div><b>Research:</b> {results[selectedIdx].specific_research}</div>
                    <div><b>Your angle:</b> {results[selectedIdx].relevant_work}</div>
                    {results[selectedIdx].department && <div><b>Department:</b> {results[selectedIdx].department}</div>}
                    {results[selectedIdx].email && <div><b>Guessed email:</b> {results[selectedIdx].email}</div>}
                    {customVariables.map((v) => (
                      results[selectedIdx][v.key] ? (
                        <div key={v.key}><b>{`{{${v.key}}}`}:</b> {results[selectedIdx][v.key]}</div>
                      ) : null
                    ))}
                  </div>
                </>
              ) : (
                <div style={{ color: 'var(--danger)' }}>Error: {results[selectedIdx]?.error || 'No email generated'}</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../utils/api';
import toast from 'react-hot-toast';

const STATUS_COLORS = {
  active: 'badge-active', paused: 'badge-paused', stopped: 'badge-stopped',
  draft: 'badge-draft', completed: 'badge-completed'
};

const FOLDER_COLORS = [
  '#7c6fff','#00e5cc','#ff4d8d','#ffb830','#4da6ff',
  '#a855f7','#f97316','#10b981','#ef4444','#3b82f6'
];

const STAT_CONFIG = [
  { label: 'Total Contacts', key: 'total',   icon: '👥', grad: 'linear-gradient(135deg,rgba(124,111,255,0.15),rgba(124,111,255,0.03))', glow: 'rgba(124,111,255,0.2)', color: 'var(--purple2)' },
  { label: 'Emails Sent',    key: 'sent',    icon: '📤', grad: 'linear-gradient(135deg,rgba(0,229,160,0.12),rgba(0,229,160,0.02))',    glow: 'rgba(0,229,160,0.18)',   color: 'var(--green)'   },
  { label: 'Opened',         key: 'opened',  icon: '👁',  grad: 'linear-gradient(135deg,rgba(255,184,48,0.12),rgba(255,184,48,0.02))',  glow: 'rgba(255,184,48,0.18)',  color: 'var(--amber)'   },
  { label: 'Replied',        key: 'replied', icon: '💬', grad: 'linear-gradient(135deg,rgba(0,229,204,0.12),rgba(0,229,204,0.02))',    glow: 'rgba(0,229,204,0.18)',   color: 'var(--cyan)'    },
];

export default function Dashboard() {
  const [folders, setFolders] = useState([]);
  const [sequences, setSequences] = useState([]);
  const [trashed, setTrashed] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showTrash, setShowTrash] = useState(false);
  const [openFolder, setOpenFolder] = useState(null);
  const [showCreateFolder, setShowCreateFolder] = useState(false);
  const [showCreateSeq, setShowCreateSeq] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderColor, setNewFolderColor] = useState('#7c6fff');
  const [newSeqName, setNewSeqName] = useState('');
  const [newSeqFolder, setNewSeqFolder] = useState('');
  const [creating, setCreating] = useState(false);
  const [editFolder, setEditFolder] = useState(null);
  const [dragSeq, setDragSeq] = useState(null);
  const [dragOver, setDragOver] = useState(null);
  const navigate = useNavigate();

  const load = async () => {
    try {
      const [fRes, sRes] = await Promise.all([api.get('/folders'), api.get('/sequences')]);
      setFolders(fRes.data);
      setSequences(sRes.data);
      if (!openFolder && fRes.data.length > 0) setOpenFolder(fRes.data[0].id);
    } catch { toast.error('Failed to load'); }
    finally { setLoading(false); }
  };

  const loadTrash = async () => {
    try { const res = await api.get('/sequences/trash'); setTrashed(res.data); }
    catch { toast.error('Failed to load trash'); }
  };

  useEffect(() => { load(); }, []);
  useEffect(() => { if (showTrash) loadTrash(); }, [showTrash]);

  const createFolder = async (e) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    try {
      await api.post('/folders', { name: newFolderName.trim(), color: newFolderColor });
      toast.success('Folder created!');
      setShowCreateFolder(false); setNewFolderName(''); setNewFolderColor('#7c6fff');
      load();
    } catch { toast.error('Failed to create folder'); }
  };

  const saveEditFolder = async (e) => {
    e.preventDefault();
    try {
      await api.put(`/folders/${editFolder.id}`, { name: editFolder.name, color: editFolder.color });
      toast.success('Folder updated!'); setEditFolder(null); load();
    } catch { toast.error('Failed to update folder'); }
  };

  const deleteFolder = async (id, e) => {
    e.stopPropagation();
    if (!window.confirm('Delete folder? Sequences inside will become unfoldered.')) return;
    try { await api.delete(`/folders/${id}`); toast.success('Folder deleted'); if (openFolder === id) setOpenFolder(null); load(); }
    catch { toast.error('Failed'); }
  };

  const createSeq = async (e) => {
    e.preventDefault();
    if (!newSeqName.trim() || !newSeqFolder) return toast.error('Please select a folder');
    setCreating(true);
    try {
      const res = await api.post('/sequences', { name: newSeqName.trim() });
      await api.post('/folders/move', { sequence_id: res.data.id, folder_id: newSeqFolder });
      toast.success('Sequence created!');
      navigate(`/sequences/${res.data.id}/edit`);
    } catch { toast.error('Failed to create'); setCreating(false); }
  };

  const duplicate = async (id, e) => {
    e.stopPropagation();
    try {
      const res = await api.post(`/sequences/${id}/duplicate`);
      const orig = sequences.find(s => s.id === id);
      if (orig?.folder_id) await api.post('/folders/move', { sequence_id: res.data.id, folder_id: orig.folder_id });
      toast.success('Duplicated!'); navigate(`/sequences/${res.data.id}/edit`);
    } catch { toast.error('Failed'); }
  };

  const pause   = async (id, e) => { e.stopPropagation(); try { await api.post(`/sequences/${id}/pause`);  toast.success('Paused');   load(); } catch { toast.error('Failed'); } };
  const resume  = async (id, e) => { e.stopPropagation(); try { await api.post(`/sequences/${id}/resume`); toast.success('Resumed');  load(); } catch { toast.error('Failed'); } };
  const stop    = async (id, e) => { e.stopPropagation(); if (!window.confirm('Stop this sequence?')) return; try { await api.post(`/sequences/${id}/stop`); toast.success('Stopped'); load(); } catch { toast.error('Failed'); } };
  const trashSeq = async (id, e) => { e.stopPropagation(); if (!window.confirm('Move to trash?')) return; try { await api.post(`/sequences/${id}/trash`); toast.success('Moved to trash'); load(); } catch { toast.error('Failed'); } };
  const restoreSeq = async (id) => { try { await api.post(`/sequences/${id}/restore`); toast.success('Restored!'); loadTrash(); load(); } catch { toast.error('Failed'); } };
  const deleteForever = async (id) => { if (!window.confirm('Permanently delete?')) return; try { await api.delete(`/sequences/${id}`); toast.success('Deleted'); loadTrash(); } catch { toast.error('Failed'); } };

  const onDragStart = (e, seq) => { setDragSeq(seq); e.dataTransfer.effectAllowed = 'move'; };
  const onDragOver  = (e, folderId) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDragOver(folderId); };
  const onDrop = async (e, folderId) => {
    e.preventDefault(); setDragOver(null);
    if (!dragSeq || dragSeq.folder_id === folderId) return;
    try { await api.post('/folders/move', { sequence_id: dragSeq.id, folder_id: folderId }); toast.success('Moved!'); load(); }
    catch { toast.error('Failed to move'); }
    setDragSeq(null);
  };

  const daysLeft = (trashedAt) => Math.max(0, 7 - Math.floor((Date.now() - new Date(trashedAt)) / 86400000));
  const folderSeqs = (folderId) => sequences.filter(s => s.folder_id === folderId);
  const unfoldered = sequences.filter(s => !s.folder_id);
  const totalStats = sequences.reduce((acc, s) => ({
    total: acc.total + parseInt(s.total_contacts || 0),
    sent: acc.sent + parseInt(s.sent_count || 0),
    opened: acc.opened + parseInt(s.opened_count || 0),
    replied: acc.replied + parseInt(s.replied_count || 0),
  }), { total: 0, sent: 0, opened: 0, replied: 0 });

  return (
    <div className="main-content">
      {/* Header */}
      <div className="page-header">
        <div>
          <div className="page-title">{showTrash ? '🗑 Trash' : 'Dashboard'}</div>
          <div className="page-subtitle">
            {showTrash ? 'Sequences deleted after 7 days' : `${sequences.length} sequence${sequences.length !== 1 ? 's' : ''} · ${folders.length} folder${folders.length !== 1 ? 's' : ''}`}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn btn-secondary" onClick={() => setShowTrash(t => !t)}>
            {showTrash ? '← Back' : '🗑 Trash'}
          </button>
          {!showTrash && <>
            <button className="btn btn-secondary" onClick={() => setShowCreateFolder(true)}>📁 New Folder</button>
            <button className="btn btn-primary" onClick={() => setShowCreateSeq(true)}>＋ New Sequence</button>
          </>}
        </div>
      </div>

      <div className="page-body">
        {!showTrash ? (
          <>
            {/* Stats */}
            <div className="stats-grid" style={{ marginBottom: 28 }}>
              {STAT_CONFIG.map(s => (
                <div key={s.key} style={{
                  background: s.grad,
                  border: '1px solid var(--border)',
                  borderRadius: 14,
                  padding: '20px 22px',
                  position: 'relative',
                  overflow: 'hidden',
                  transition: 'transform 0.2s, box-shadow 0.2s',
                  cursor: 'default',
                }}
                  onMouseEnter={e => { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.boxShadow = `0 8px 32px ${s.glow}`; }}
                  onMouseLeave={e => { e.currentTarget.style.transform = 'none'; e.currentTarget.style.boxShadow = 'none'; }}
                >
                  <div style={{ fontSize: 24, marginBottom: 10, filter: 'drop-shadow(0 0 6px currentColor)' }}>{s.icon}</div>
                  <div style={{ fontSize: 32, fontWeight: 800, letterSpacing: '-2px', color: s.color, lineHeight: 1 }}>
                    {totalStats[s.key].toLocaleString()}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 6, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.8px' }}>
                    {s.label}
                  </div>
                  <div style={{ position: 'absolute', top: -20, right: -20, width: 80, height: 80, borderRadius: '50%', background: s.glow, filter: 'blur(20px)', pointerEvents: 'none' }} />
                </div>
              ))}
            </div>

            {loading ? <div className="page-loader"><div className="spinner" /></div> : (
              <>
                {folders.length === 0 ? (
                  <div className="empty-state">
                    <div className="empty-state-icon">📁</div>
                    <div className="empty-state-title">No folders yet</div>
                    <div className="empty-state-desc">Create a folder to organise your sequences</div>
                    <button className="btn btn-primary" onClick={() => setShowCreateFolder(true)}>Create Folder</button>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    {folders.map(folder => (
                      <div key={folder.id}
                        onDragOver={e => onDragOver(e, folder.id)}
                        onDragLeave={() => setDragOver(null)}
                        onDrop={e => onDrop(e, folder.id)}
                        style={{
                          borderRadius: 14,
                          overflow: 'hidden',
                          border: `1px solid ${dragOver === folder.id ? folder.color : 'var(--border)'}`,
                          background: dragOver === folder.id ? `${folder.color}12` : 'var(--bg2)',
                          boxShadow: openFolder === folder.id ? `0 0 0 1px ${folder.color}30, 0 8px 32px rgba(0,0,0,0.3)` : 'none',
                          transition: 'all 0.2s',
                        }}>

                        {/* Folder Header */}
                        <div
                          style={{
                            padding: '14px 18px',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            borderBottom: openFolder === folder.id ? '1px solid var(--border)' : 'none',
                            background: openFolder === folder.id ? `${folder.color}08` : 'transparent',
                          }}
                          onClick={() => setOpenFolder(openFolder === folder.id ? null : folder.id)}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                            <div style={{
                              width: 10, height: 10, borderRadius: '50%',
                              background: folder.color,
                              boxShadow: `0 0 10px ${folder.color}80`,
                            }} />
                            <div>
                              <div style={{ fontWeight: 700, fontSize: 14, color: folder.color }}>{folder.name}</div>
                              <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 1 }}>
                                {folder.sequence_count || 0} sequence{(folder.sequence_count || 0) !== 1 ? 's' : ''}
                              </div>
                            </div>
                          </div>
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }} onClick={e => e.stopPropagation()}>
                            <button className="btn btn-ghost btn-sm" onClick={() => setEditFolder({ id: folder.id, name: folder.name, color: folder.color })}>✏️</button>
                            <button className="btn btn-danger btn-sm" onClick={e => deleteFolder(folder.id, e)}>🗑</button>
                            <span style={{ color: 'var(--text3)', fontSize: 14, marginLeft: 4, transition: 'transform 0.2s', transform: openFolder === folder.id ? 'rotate(90deg)' : 'none', display: 'inline-block' }}>▸</span>
                          </div>
                        </div>

                        {/* Sequences */}
                        {openFolder === folder.id && (
                          <div style={{ padding: '10px 14px 14px' }}>
                            {folderSeqs(folder.id).length === 0 ? (
                              <div style={{ textAlign: 'center', padding: '24px', color: 'var(--text3)', fontSize: 13, border: '1px dashed var(--border)', borderRadius: 10 }}>
                                Drop sequences here or create new
                              </div>
                            ) : (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                {folderSeqs(folder.id).map(seq => (
                                  <SeqRow key={seq.id} seq={seq} onDragStart={onDragStart} dragSeq={dragSeq}
                                    onNavigate={() => navigate(`/sequences/${seq.id}`)}
                                    onEdit={e => { e.stopPropagation(); navigate(`/sequences/${seq.id}/edit`); }}
                                    onDuplicate={e => duplicate(seq.id, e)}
                                    onPause={e => pause(seq.id, e)}
                                    onResume={e => resume(seq.id, e)}
                                    onStop={e => stop(seq.id, e)}
                                    onTrash={e => trashSeq(seq.id, e)}
                                  />
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    ))}

                    {unfoldered.length > 0 && (
                      <div style={{ border: '1px dashed var(--border)', borderRadius: 14, padding: 14 }}>
                        <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 10, textTransform: 'uppercase', letterSpacing: '0.6px', fontWeight: 600 }}>
                          📌 Unfoldered — drag to a folder
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          {unfoldered.map(seq => (
                            <SeqRow key={seq.id} seq={seq} onDragStart={onDragStart} dragSeq={dragSeq}
                              onNavigate={() => navigate(`/sequences/${seq.id}`)}
                              onEdit={e => { e.stopPropagation(); navigate(`/sequences/${seq.id}/edit`); }}
                              onDuplicate={e => duplicate(seq.id, e)}
                              onPause={e => pause(seq.id, e)}
                              onResume={e => resume(seq.id, e)}
                              onStop={e => stop(seq.id, e)}
                              onTrash={e => trashSeq(seq.id, e)}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        ) : (
          <div>
            {trashed.length === 0 ? (
              <div className="empty-state">
                <div className="empty-state-icon">🗑</div>
                <div className="empty-state-title">Trash is empty</div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {trashed.map(seq => (
                  <div key={seq.id} className="card" style={{ padding: '16px 20px', opacity: 0.8 }}>
                    <div className="flex-between">
                      <div>
                        <div style={{ fontWeight: 600 }}>{seq.name}</div>
                        <div style={{ fontSize: 11, color: 'var(--red)', marginTop: 3 }}>
                          🗑 {daysLeft(seq.trashed_at)} day(s) until permanent deletion
                        </div>
                      </div>
                      <div className="flex-center gap-8">
                        <button className="btn btn-secondary btn-sm" onClick={() => restoreSeq(seq.id)}>↩ Restore</button>
                        <button className="btn btn-danger btn-sm" onClick={() => deleteForever(seq.id)}>✕ Delete Forever</button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Create Folder Modal */}
      {showCreateFolder && (
        <div className="modal-overlay" onClick={() => setShowCreateFolder(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title">📁 New Folder</div>
              <button className="btn btn-ghost btn-icon" onClick={() => setShowCreateFolder(false)}>✕</button>
            </div>
            <form onSubmit={createFolder}>
              <div className="modal-body">
                <div className="form-group">
                  <label className="form-label">Folder Name</label>
                  <input className="input" autoFocus value={newFolderName} onChange={e => setNewFolderName(e.target.value)} placeholder="e.g. IB Outreach" required />
                </div>
                <div className="form-group">
                  <label className="form-label">Color</label>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
                    {FOLDER_COLORS.map(c => (
                      <div key={c} onClick={() => setNewFolderColor(c)} style={{
                        width: 30, height: 30, borderRadius: '50%', background: c, cursor: 'pointer',
                        border: newFolderColor === c ? `3px solid white` : '3px solid transparent',
                        boxShadow: newFolderColor === c ? `0 0 12px ${c}` : 'none',
                        transition: 'all 0.15s',
                      }} />
                    ))}
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowCreateFolder(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary">Create Folder</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Folder Modal */}
      {editFolder && (
        <div className="modal-overlay" onClick={() => setEditFolder(null)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title">✏️ Edit Folder</div>
              <button className="btn btn-ghost btn-icon" onClick={() => setEditFolder(null)}>✕</button>
            </div>
            <form onSubmit={saveEditFolder}>
              <div className="modal-body">
                <div className="form-group">
                  <label className="form-label">Folder Name</label>
                  <input className="input" autoFocus value={editFolder.name} onChange={e => setEditFolder(f => ({ ...f, name: e.target.value }))} required />
                </div>
                <div className="form-group">
                  <label className="form-label">Color</label>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
                    {FOLDER_COLORS.map(c => (
                      <div key={c} onClick={() => setEditFolder(f => ({ ...f, color: c }))} style={{
                        width: 30, height: 30, borderRadius: '50%', background: c, cursor: 'pointer',
                        border: editFolder.color === c ? '3px solid white' : '3px solid transparent',
                        boxShadow: editFolder.color === c ? `0 0 12px ${c}` : 'none',
                        transition: 'all 0.15s',
                      }} />
                    ))}
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setEditFolder(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary">Save</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create Sequence Modal */}
      {showCreateSeq && (
        <div className="modal-overlay" onClick={() => setShowCreateSeq(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title">✉️ New Sequence</div>
              <button className="btn btn-ghost btn-icon" onClick={() => setShowCreateSeq(false)}>✕</button>
            </div>
            <form onSubmit={createSeq}>
              <div className="modal-body">
                <div className="form-group">
                  <label className="form-label">Sequence Name</label>
                  <input className="input" autoFocus value={newSeqName} onChange={e => setNewSeqName(e.target.value)} placeholder="e.g. IIM Professors Outreach" required />
                </div>
                <div className="form-group">
                  <label className="form-label">Folder</label>
                  <select className="input" value={newSeqFolder} onChange={e => setNewSeqFolder(e.target.value)} required>
                    <option value="">Select a folder...</option>
                    {folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </select>
                  {folders.length === 0 && <div className="form-hint" style={{ color: 'var(--red)' }}>Create a folder first!</div>}
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowCreateSeq(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={creating || folders.length === 0}>
                  {creating ? 'Creating...' : 'Create & Edit →'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function SeqRow({ seq, onDragStart, dragSeq, onNavigate, onEdit, onDuplicate, onPause, onResume, onStop, onTrash }) {
  const [hovered, setHovered] = useState(false);
  const statusColor = { active: 'var(--green)', paused: 'var(--amber)', stopped: 'var(--red)', draft: 'var(--text3)', completed: 'var(--cyan)' }[seq.status] || 'var(--text3)';

  return (
    <div
      draggable
      onDragStart={e => onDragStart(e, seq)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={onNavigate}
      style={{
        padding: '13px 16px',
        borderRadius: 10,
        border: `1px solid ${hovered ? 'var(--border2)' : 'var(--border)'}`,
        background: hovered ? 'rgba(124,111,255,0.05)' : 'var(--bg3)',
        cursor: 'pointer',
        opacity: dragSeq?.id === seq.id ? 0.4 : 1,
        transition: 'all 0.15s',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
      }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
        {/* Status dot */}
        <div style={{
          width: 8, height: 8, borderRadius: '50%',
          background: statusColor,
          boxShadow: seq.status === 'active' ? `0 0 8px ${statusColor}` : 'none',
          flexShrink: 0,
        }} />
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 600, fontSize: 13.5, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{seq.name}</div>
          <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>
            {seq.from_email || 'No sender set'} · {seq.total_contacts || 0} contacts
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 20, flexShrink: 0 }}>
        {/* Stats */}
        <div style={{ display: 'flex', gap: 14, fontSize: 12 }}>
          <span style={{ color: 'var(--text2)' }}>📤 <b style={{ color: 'var(--text)' }}>{seq.sent_count || 0}</b></span>
          <span style={{ color: 'var(--text2)' }}>👁 <b style={{ color: 'var(--text)' }}>{seq.opened_count || 0}</b></span>
          <span style={{ color: 'var(--text2)' }}>💬 <b style={{ color: 'var(--text)' }}>{seq.replied_count || 0}</b></span>
          {seq.failed_count > 0 && <span style={{ color: 'var(--red)' }}>❌ {seq.failed_count}</span>}
        </div>

        {/* Actions */}
        <div style={{ display: 'flex', gap: 4 }} onClick={e => e.stopPropagation()}>
          <button className="btn btn-ghost btn-sm btn-icon" onClick={onEdit} title="Edit">✏️</button>
          <button className="btn btn-ghost btn-sm btn-icon" onClick={onDuplicate} title="Duplicate">⧉</button>
          {seq.status === 'active'  && <button className="btn btn-ghost btn-sm btn-icon" onClick={onPause}  title="Pause">⏸</button>}
          {seq.status === 'paused'  && <button className="btn btn-ghost btn-sm btn-icon" style={{ color: 'var(--green)' }} onClick={onResume} title="Resume">▶</button>}
          {['active','paused'].includes(seq.status) && <button className="btn btn-ghost btn-sm btn-icon" style={{ color: 'var(--red)' }} onClick={onStop} title="Stop">⏹</button>}
          <button className="btn btn-ghost btn-sm btn-icon" style={{ color: 'var(--red)' }} onClick={onTrash} title="Trash">🗑</button>
        </div>
      </div>
    </div>
  );
}

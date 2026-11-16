export async function render(ctx) {
  const COLORS = [
    { id: 'yellow', bg: '#FFF9C4', border: '#F9E84E', label: 'Yellow' },
    { id: 'pink',   bg: '#FCE4EC', border: '#F48FB1', label: 'Pink'   },
    { id: 'blue',   bg: '#E3F2FD', border: '#90CAF9', label: 'Blue'   },
    { id: 'green',  bg: '#E8F5E9', border: '#A5D6A7', label: 'Green'  },
    { id: 'orange', bg: '#FFF3E0', border: '#FFCC80', label: 'Orange' },
    { id: 'purple', bg: '#F3E5F5', border: '#CE93D8', label: 'Purple' },
  ];
  const colorMap = Object.fromEntries(COLORS.map(c => [c.id, c]));
  const dark = ctx.theme.dark;
  const T = ctx.theme.colors;

  // --- Styles ---
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }

    .board {
      display: flex;
      flex-direction: column;
      height: 100%;
      font-family: system-ui, sans-serif;
      background: ${dark ? '#1a1a2e' : '#f0eff5'};
      color: ${T.text};
      overflow: hidden;
    }

    /* ── TOP BAR ── */
    .topbar {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 14px;
      background: ${dark ? '#12122a' : '#fff'};
      border-bottom: 1px solid ${dark ? '#2a2a4a' : '#ddd'};
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .topbar-left {
      display: flex;
      align-items: center;
      gap: 8px;
      flex: 1;
    }
    .open-badge {
      font-size: 13px;
      font-weight: 700;
      background: ${T.accent};
      color: #fff;
      border-radius: 999px;
      padding: 2px 10px;
      min-width: 28px;
      text-align: center;
      letter-spacing: 0.01em;
    }
    .open-label {
      font-size: 13px;
      color: ${dark ? '#aaa' : '#666'};
      font-weight: 500;
    }
    .color-swatches {
      display: flex;
      gap: 5px;
      align-items: center;
      flex-wrap: wrap;
    }
    .swatch {
      width: 20px;
      height: 20px;
      border-radius: 50%;
      cursor: pointer;
      border: 3px solid transparent;
      transition: transform 0.12s, border-color 0.12s;
      flex-shrink: 0;
    }
    .swatch:hover { transform: scale(1.2); }
    .swatch.selected { border-color: ${dark ? '#fff' : '#333'}; transform: scale(1.18); }
    .add-btn {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 14px;
      background: ${T.accent};
      color: #fff;
      border: none;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      flex-shrink: 0;
      transition: opacity 0.15s, transform 0.12s;
    }
    .add-btn:hover { opacity: 0.88; transform: translateY(-1px); }
    .add-btn:active { transform: translateY(0); }

    /* ── SCROLL AREA ── */
    .scroll-area {
      flex: 1;
      overflow-y: auto;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 0;
    }

    /* ── EMPTY STATE ── */
    .empty-state {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      color: ${dark ? '#666' : '#aaa'};
      text-align: center;
      padding: 40px 20px;
      pointer-events: none;
      user-select: none;
    }
    .empty-icon { font-size: 48px; line-height: 1; }
    .empty-title { font-size: 17px; font-weight: 600; color: ${dark ? '#555' : '#bbb'}; }
    .empty-hint  { font-size: 13px; color: ${dark ? '#444' : '#ccc'}; line-height: 1.5; }

    /* ── NOTES GRID ── */
    .notes-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
      gap: 12px;
      align-content: start;
    }

    /* ── DONE SECTION ── */
    .done-section { margin-top: 20px; }
    .done-header {
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: ${dark ? '#555' : '#bbb'};
      margin-bottom: 10px;
      padding-bottom: 6px;
      border-bottom: 1px dashed ${dark ? '#333' : '#ddd'};
    }

    /* ── NOTE CARD ── */
    .note-card {
      border-radius: 10px;
      border-width: 2px;
      border-style: solid;
      display: flex;
      flex-direction: column;
      min-height: 120px;
      box-shadow: 0 2px 8px rgba(0,0,0,${dark ? '0.35' : '0.10'});
      animation: popIn 0.18s ease-out both;
      position: relative;
      transition: opacity 0.25s, box-shadow 0.2s;
    }
    .note-card.done-card {
      opacity: 0.55;
      box-shadow: none;
    }
    @keyframes popIn {
      from { opacity:0; transform: scale(0.92) translateY(6px); }
      to   { opacity:1; transform: scale(1) translateY(0); }
    }

    /* ── CARD HEADER ── */
    .card-header {
      display: flex;
      align-items: center;
      gap: 5px;
      padding: 7px 8px 5px;
      border-bottom: 1px solid rgba(0,0,0,0.08);
    }
    .done-check {
      width: 16px;
      height: 16px;
      cursor: pointer;
      accent-color: ${T.accent};
      flex-shrink: 0;
    }
    .card-color-swatches {
      display: flex;
      gap: 4px;
      flex: 1;
    }
    .card-swatch {
      width: 13px;
      height: 13px;
      border-radius: 50%;
      cursor: pointer;
      border: 2px solid transparent;
      transition: transform 0.1s, border-color 0.1s;
      flex-shrink: 0;
    }
    .card-swatch:hover { transform: scale(1.3); }
    .card-swatch.active { border-color: ${dark ? '#fff' : '#333'}; }
    .delete-btn {
      background: none;
      border: none;
      cursor: pointer;
      font-size: 14px;
      line-height: 1;
      padding: 2px 3px;
      border-radius: 4px;
      color: ${dark ? '#888' : '#aaa'};
      flex-shrink: 0;
      transition: color 0.15s, background 0.15s;
    }
    .delete-btn:hover { color: #e53935; background: rgba(229,57,53,0.12); }

    /* ── TEXTAREA ── */
    .note-ta {
      flex: 1;
      border: none;
      background: transparent;
      resize: none;
      padding: 9px 10px;
      font-size: 14px;
      line-height: 1.55;
      color: ${dark ? '#222' : '#222'};
      font-family: inherit;
      outline: none;
      min-height: 80px;
      overflow: hidden;
    }
    .note-ta.done-text {
      text-decoration: line-through;
      color: #999;
    }

    /* ── DELETE CONFIRM ── */
    .confirm-overlay {
      position: absolute;
      inset: 0;
      border-radius: 10px;
      background: rgba(0,0,0,0.7);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 10px;
      z-index: 10;
    }
    .confirm-msg {
      color: #fff;
      font-size: 13px;
      font-weight: 600;
      text-align: center;
    }
    .confirm-btns { display: flex; gap: 8px; }
    .confirm-yes {
      background: #e53935; color: #fff; border: none;
      padding: 5px 14px; border-radius: 6px; font-size: 13px; font-weight: 600;
      cursor: pointer;
    }
    .confirm-no {
      background: #fff; color: #333; border: none;
      padding: 5px 14px; border-radius: 6px; font-size: 13px; font-weight: 600;
      cursor: pointer;
    }
  `;
  document.head.appendChild(style);

  // --- State ---
  let notes = []; // [{ key, id, text, color, done, createdAt }]
  let selectedColor = COLORS[0].id;
  let pendingSaves = {}; // legacy timer slots; current edits reach the host immediately
  let loaded = false;
  let confirmingKey = null;

  // --- DOM ---
  const board = document.createElement('div');
  board.className = 'board';
  ctx.mount.appendChild(board);

  // Top bar
  const topbar = document.createElement('div');
  topbar.className = 'topbar';
  board.appendChild(topbar);

  const topLeft = document.createElement('div');
  topLeft.className = 'topbar-left';
  topbar.appendChild(topLeft);

  const openBadge = document.createElement('span');
  openBadge.className = 'open-badge';
  openBadge.textContent = '0';
  topLeft.appendChild(openBadge);

  const openLabel = document.createElement('span');
  openLabel.className = 'open-label';
  openLabel.textContent = 'open';
  topLeft.appendChild(openLabel);

  const swatchRow = document.createElement('div');
  swatchRow.className = 'color-swatches';
  topbar.appendChild(swatchRow);

  COLORS.forEach(c => {
    const s = document.createElement('div');
    s.className = 'swatch' + (c.id === selectedColor ? ' selected' : '');
    s.title = c.label;
    s.style.cssText = `background:${c.bg}; border-color:${c.id === selectedColor ? (dark ? '#fff' : '#333') : c.border};`;
    s.addEventListener('click', () => {
      selectedColor = c.id;
      swatchRow.querySelectorAll('.swatch').forEach((el, i) => {
        const ci = COLORS[i];
        el.className = 'swatch' + (ci.id === selectedColor ? ' selected' : '');
        el.style.borderColor = ci.id === selectedColor ? (dark ? '#fff' : '#333') : ci.border;
      });
    });
    swatchRow.appendChild(s);
  });

  const addBtn = document.createElement('button');
  addBtn.className = 'add-btn';
  addBtn.disabled = true;
  addBtn.innerHTML = '＋ Add Note';
  topbar.appendChild(addBtn);

  // Scroll area
  const scrollArea = document.createElement('div');
  scrollArea.className = 'scroll-area';
  board.appendChild(scrollArea);

  // --- Helpers ---
  function flushSave(key) {
    if (pendingSaves[key]) {
      clearTimeout(pendingSaves[key]);
      delete pendingSaves[key];
    }
    const note = notes.find(n => n.key === key);
    if (note) {
      const { key: _key, ...value } = note;
      ctx.store.put(note.key, { ...value, schemaVersion: value.schemaVersion ?? 1 }).catch(() => {
        let error = board.querySelector('[data-save-error]');
        if (!error) { error = document.createElement('p'); error.dataset.saveError = ''; error.setAttribute('role', 'status'); topbar.appendChild(error); }
        error.textContent = 'Could not save this note. Keep it open and retry.';
      });
    }
  }

  function scheduleSave(key) {
    flushSave(key);
  }

  function updateBadge() {
    const openCount = notes.filter(n => !n.done).length;
    openBadge.textContent = openCount;
    openLabel.textContent = openCount === 1 ? 'open' : 'open';
  }

  function autoResize(ta) {
    ta.style.height = 'auto';
    ta.style.height = ta.scrollHeight + 'px';
  }

  function makeNoteCard(note) {
    const col = colorMap[note.color] || COLORS[0];

    const card = document.createElement('div');
    card.className = 'note-card' + (note.done ? ' done-card' : '');
    card.dataset.key = note.key;
    card.style.cssText = `background:${col.bg}; border-color:${col.border};`;

    // Header
    const header = document.createElement('div');
    header.className = 'card-header';

    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'done-check';
    check.checked = note.done;
    check.title = note.done ? 'Mark open' : 'Mark done';
    check.addEventListener('change', () => {
      note.done = check.checked;
      flushSave(note.key);
      render_notes();
    });

    const cardSwatches = document.createElement('div');
    cardSwatches.className = 'card-color-swatches';
    COLORS.forEach(c => {
      const s = document.createElement('div');
      s.className = 'card-swatch' + (c.id === note.color ? ' active' : '');
      s.title = c.label;
      s.style.cssText = `background:${c.bg}; border-color:${c.id === note.color ? (dark ? '#fff' : '#333') : c.border};`;
      s.addEventListener('click', () => {
        note.color = c.id;
        flushSave(note.key);
        render_notes();
      });
      cardSwatches.appendChild(s);
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'delete-btn';
    delBtn.title = 'Delete note';
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', () => {
      confirmingKey = note.key;
      render_notes();
    });

    header.appendChild(check);
    header.appendChild(cardSwatches);
    header.appendChild(delBtn);
    card.appendChild(header);

    // Textarea
    const ta = document.createElement('textarea');
    ta.className = 'note-ta' + (note.done ? ' done-text' : '');
    ta.value = note.text;
    ta.placeholder = 'Type your note…';
    ta.readOnly = note.done;
    ta.addEventListener('input', () => {
      note.text = ta.value;
      autoResize(ta);
      scheduleSave(note.key);
    });
    ta.addEventListener('focus', autoResize.bind(null, ta));
    card.appendChild(ta);

    // Confirm overlay
    if (confirmingKey === note.key) {
      const overlay = document.createElement('div');
      overlay.className = 'confirm-overlay';
      const msg = document.createElement('div');
      msg.className = 'confirm-msg';
      msg.textContent = 'Delete this note?';
      const btns = document.createElement('div');
      btns.className = 'confirm-btns';
      const yes = document.createElement('button');
      yes.className = 'confirm-yes';
      yes.textContent = 'Delete';
      yes.addEventListener('click', async () => {
        if (pendingSaves[note.key]) { clearTimeout(pendingSaves[note.key]); delete pendingSaves[note.key]; }
        await ctx.store.delete(note.key);
        notes = notes.filter(n => n.key !== note.key);
        confirmingKey = null;
        render_notes();
      });
      const no = document.createElement('button');
      no.className = 'confirm-no';
      no.textContent = 'Keep';
      no.addEventListener('click', () => { confirmingKey = null; render_notes(); });
      btns.appendChild(yes);
      btns.appendChild(no);
      overlay.appendChild(msg);
      overlay.appendChild(btns);
      card.appendChild(overlay);
    }

    requestAnimationFrame(() => autoResize(ta));
    return card;
  }

  function render_notes() {
    scrollArea.innerHTML = '';
    updateBadge();

    const open = notes.filter(n => !n.done).sort((a, b) => a.createdAt - b.createdAt);
    const done = notes.filter(n =>  n.done).sort((a, b) => a.createdAt - b.createdAt);

    if (notes.length === 0) {
      // Empty state
      const es = document.createElement('div');
      es.className = 'empty-state';
      es.innerHTML = `
        <div class="empty-icon">🗒️</div>
        <div class="empty-title">No notes yet</div>
        <div class="empty-hint">Pick a colour above and click <strong>＋ Add Note</strong><br>to create your first sticky note.</div>
      `;
      scrollArea.appendChild(es);
      return;
    }

    if (open.length > 0) {
      const grid = document.createElement('div');
      grid.className = 'notes-grid';
      open.forEach(n => grid.appendChild(makeNoteCard(n)));
      scrollArea.appendChild(grid);
    }

    if (done.length > 0) {
      const doneSection = document.createElement('div');
      doneSection.className = 'done-section';
      const doneHeader = document.createElement('div');
      doneHeader.className = 'done-header';
      doneHeader.textContent = `✓ Done (${done.length})`;
      doneSection.appendChild(doneHeader);
      const grid = document.createElement('div');
      grid.className = 'notes-grid';
      done.forEach(n => grid.appendChild(makeNoteCard(n)));
      doneSection.appendChild(grid);
      scrollArea.appendChild(doneSection);
    }
  }

  // --- Add note ---
  addBtn.addEventListener('click', async () => {
    if (!loaded) return;
    const id = crypto.randomUUID();
    const key = 'note:' + id;
    const note = { key, id, text: '', color: selectedColor, done: false, createdAt: Date.now() };
    await ctx.store.put(key, { id, text: '', color: selectedColor, done: false, createdAt: note.createdAt });
    notes.push(note);
    render_notes();
    // Focus the new note's textarea
    requestAnimationFrame(() => {
      const cards = scrollArea.querySelectorAll('.note-card');
      const last = cards[cards.length - 1];
      if (last) {
        const ta = last.querySelector('textarea');
        if (ta) { ta.focus(); ta.select(); }
        last.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  });

  // --- Load from store ---
  const items = await ctx.store.list();
  loaded = true; addBtn.disabled = false;
  notes = items
    .filter(item => item.key.startsWith('note:'))
    .map(item => ({
      ...item.value,
      key: item.key,
      id: item.value.id || item.key.replace('note:', ''),
      text: item.value.text || '',
      color: item.value.color || COLORS[0].id,
      done: !!item.value.done,
      createdAt: item.value.createdAt || 0,
    }));

  render_notes();

  // --- Cleanup ---
  ctx.onCleanup(() => {
    // Flush all pending saves
    Object.keys(pendingSaves).forEach(key => {
      clearTimeout(pendingSaves[key]);
      const note = notes.find(n => n.key === key);
      if (note) ctx.store.put(note.key, { id: note.id, text: note.text, color: note.color, done: note.done, createdAt: note.createdAt });
    });
    style.remove();
  });
}

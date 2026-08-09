export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // --- Palette ---
  const PALETTES = [
    { id: 'yellow',  bg: '#FFF176', border: '#F9A825', text: '#3E2723' },
    { id: 'pink',    bg: '#F48FB1', border: '#C2185B', text: '#1a0010' },
    { id: 'blue',    bg: '#90CAF9', border: '#1565C0', text: '#0a1628' },
    { id: 'green',   bg: '#A5D6A7', border: '#2E7D32', text: '#0a1f0a' },
    { id: 'orange',  bg: '#FFCC80', border: '#E65100', text: '#1a0a00' },
    { id: 'purple',  bg: '#CE93D8', border: '#6A1B9A', text: '#1a0028' },
  ];

  function getPalette(id) {
    return PALETTES.find(p => p.id === id) || PALETTES[0];
  }

  // --- State ---
  let notes = []; // { key, id, text, color, done, createdAt }
  const pendingSaves = new Map(); // key -> timeoutId

  // --- Styles ---
  const styleEl = document.createElement('style');
  styleEl.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    .board {
      width: 100%; height: 100%;
      background: ${dark ? '#1a1a2e' : '#f0ede8'};
      display: flex; flex-direction: column;
      font-family: 'Segoe UI', sans-serif;
      overflow: hidden;
    }
    .toolbar {
      display: flex; align-items: center; gap: 8px;
      padding: 10px 14px;
      background: ${dark ? '#12122a' : '#e0dbd2'};
      border-bottom: 1px solid ${dark ? '#2a2a4a' : '#ccc8be'};
      flex-shrink: 0;
    }
    .toolbar-title {
      font-weight: 700; font-size: 15px;
      color: ${dark ? '#e8e8ff' : '#333'};
      flex: 1;
    }
    .color-pick {
      display: flex; gap: 5px; align-items: center;
    }
    .color-dot {
      width: 20px; height: 20px; border-radius: 50%;
      cursor: pointer; border: 2px solid transparent;
      transition: transform 0.15s, border-color 0.15s;
      flex-shrink: 0;
    }
    .color-dot:hover { transform: scale(1.2); }
    .color-dot.selected { border-color: ${dark ? '#fff' : '#333'}; transform: scale(1.15); }
    .add-btn {
      padding: 6px 14px; border-radius: 20px; border: none;
      background: ${dark ? '#5c6bc0' : '#5c6bc0'}; color: #fff;
      font-size: 13px; font-weight: 600; cursor: pointer;
      transition: background 0.15s, transform 0.1s;
      white-space: nowrap;
    }
    .add-btn:hover { background: #3949ab; transform: scale(1.03); }
    .scroll-area {
      flex: 1; overflow-y: auto; padding: 14px;
      display: flex; flex-direction: column; gap: 0;
    }
    .section-label {
      font-size: 11px; font-weight: 700; letter-spacing: 0.08em;
      text-transform: uppercase; padding: 4px 2px 8px;
      color: ${dark ? '#7878aa' : '#999'};
      user-select: none;
    }
    .notes-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
      gap: 12px;
      align-content: start;
    }
    .note-card {
      border-radius: 8px; padding: 10px 10px 8px;
      display: flex; flex-direction: column; gap: 6px;
      position: relative; border: 2px solid transparent;
      box-shadow: 0 2px 8px rgba(0,0,0,0.12);
      animation: noteIn 0.2s ease;
      transition: opacity 0.2s, filter 0.2s, box-shadow 0.15s;
    }
    .note-card:hover { box-shadow: 0 4px 16px rgba(0,0,0,0.2); }
    .note-card.done {
      opacity: 0.45; filter: grayscale(0.35);
    }
    @keyframes noteIn {
      from { transform: scale(0.88); opacity: 0; }
      to   { transform: scale(1);    opacity: 1; }
    }
    .note-header {
      display: flex; align-items: center; gap: 6px;
    }
    .done-check {
      width: 18px; height: 18px; border-radius: 4px;
      border: 2px solid currentColor; background: transparent;
      cursor: pointer; flex-shrink: 0;
      display: flex; align-items: center; justify-content: center;
      font-size: 12px; font-weight: 700;
      transition: background 0.15s;
      user-select: none;
    }
    .done-check.checked { background: rgba(0,0,0,0.25); }
    .color-bar {
      display: flex; gap: 4px; flex: 1; justify-content: flex-end;
    }
    .note-color-dot {
      width: 14px; height: 14px; border-radius: 50%;
      cursor: pointer; border: 1.5px solid rgba(0,0,0,0.18);
      transition: transform 0.12s;
    }
    .note-color-dot:hover { transform: scale(1.25); }
    .note-color-dot.active { border-color: rgba(0,0,0,0.55); transform: scale(1.2); }
    .delete-btn {
      background: none; border: none; cursor: pointer;
      font-size: 15px; line-height: 1; padding: 1px 2px;
      opacity: 0.5; transition: opacity 0.15s, color 0.15s;
      color: inherit; flex-shrink: 0;
    }
    .delete-btn:hover { opacity: 1; color: #c62828; }
    .note-textarea {
      width: 100%; border: none; background: transparent;
      font-size: 13px; line-height: 1.5; resize: none;
      min-height: 60px; outline: none; font-family: inherit;
      color: inherit; overflow: hidden;
    }
    .note-timestamp {
      font-size: 10px; opacity: 0.5; text-align: right;
      user-select: none;
    }
    .confirm-overlay {
      position: absolute; inset: 0; border-radius: 6px;
      background: rgba(0,0,0,0.72); display: flex;
      flex-direction: column; align-items: center; justify-content: center;
      gap: 8px; z-index: 10;
    }
    .confirm-overlay span {
      color: #fff; font-size: 12px; font-weight: 600; text-align: center; padding: 0 8px;
    }
    .confirm-row { display: flex; gap: 8px; }
    .conf-yes { padding: 5px 14px; border-radius: 12px; border: none;
      background: #c62828; color: #fff; font-size: 12px; font-weight: 700; cursor: pointer; }
    .conf-yes:hover { background: #b71c1c; }
    .conf-no  { padding: 5px 14px; border-radius: 12px; border: none;
      background: rgba(255,255,255,0.2); color: #fff; font-size: 12px; cursor: pointer; }
    .conf-no:hover { background: rgba(255,255,255,0.35); }
    .empty-state {
      text-align: center; color: ${dark ? '#555580' : '#bbb'};
      font-size: 14px; padding: 40px 0; grid-column: 1/-1;
    }
  `;
  document.head.appendChild(styleEl);

  // --- DOM ---
  const board = document.createElement('div');
  board.className = 'board';
  ctx.mount.appendChild(board);

  let selectedColor = 'yellow';

  const toolbar = document.createElement('div');
  toolbar.className = 'toolbar';
  toolbar.innerHTML = `<span class="toolbar-title">📝 Sticky Notes</span>`;

  const colorPick = document.createElement('div');
  colorPick.className = 'color-pick';
  PALETTES.forEach(p => {
    const dot = document.createElement('div');
    dot.className = 'color-dot' + (p.id === selectedColor ? ' selected' : '');
    dot.style.background = p.bg;
    dot.title = p.id;
    dot.addEventListener('click', () => {
      selectedColor = p.id;
      colorPick.querySelectorAll('.color-dot').forEach(d => d.classList.remove('selected'));
      dot.classList.add('selected');
    });
    colorPick.appendChild(dot);
  });
  toolbar.appendChild(colorPick);

  const addBtn = document.createElement('button');
  addBtn.className = 'add-btn';
  addBtn.textContent = '+ Add Note';
  toolbar.appendChild(addBtn);

  board.appendChild(toolbar);

  const scrollArea = document.createElement('div');
  scrollArea.className = 'scroll-area';
  board.appendChild(scrollArea);

  // --- Helpers ---
  function formatDate(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function autoResize(ta) {
    ta.style.height = 'auto';
    ta.style.height = ta.scrollHeight + 'px';
  }

  function scheduleSave(note) {
    if (pendingSaves.has(note.key)) clearTimeout(pendingSaves.get(note.key));
    const t = setTimeout(async () => {
      pendingSaves.delete(note.key);
      await ctx.store.put(note.key, { id: note.id, text: note.text, color: note.color, done: note.done, createdAt: note.createdAt });
    }, 600);
    pendingSaves.set(note.key, t);
  }

  async function flushAll() {
    for (const [key, t] of pendingSaves) {
      clearTimeout(t);
      pendingSaves.delete(key);
      const note = notes.find(n => n.key === key);
      if (note) await ctx.store.put(key, { id: note.id, text: note.text, color: note.color, done: note.done, createdAt: note.createdAt });
    }
  }

  async function deleteNote(key) {
    await flushAll();
    await ctx.store.delete(key);
    notes = notes.filter(n => n.key !== key);
    renderNotes();
  }

  function changeNoteColor(note, newColor) {
    note.color = newColor;
    scheduleSave(note);
    renderNotes();
  }

  function toggleDone(note) {
    note.done = !note.done;
    scheduleSave(note);
    renderNotes();
  }

  // --- Render Notes ---
  function renderNotes() {
    scrollArea.innerHTML = '';

    const active = notes.filter(n => !n.done).sort((a, b) => b.createdAt - a.createdAt);
    const done   = notes.filter(n =>  n.done).sort((a, b) => b.createdAt - a.createdAt);

    function buildGrid(list, showEmpty) {
      const grid = document.createElement('div');
      grid.className = 'notes-grid';
      if (showEmpty && list.length === 0) {
        const em = document.createElement('div');
        em.className = 'empty-state';
        em.textContent = 'No notes yet — click "+ Add Note" to begin!';
        grid.appendChild(em);
      }
      list.forEach(note => grid.appendChild(buildCard(note)));
      return grid;
    }

    // Active section
    scrollArea.appendChild(buildGrid(active, notes.length === 0));

    // Done section
    if (done.length > 0) {
      const label = document.createElement('div');
      label.className = 'section-label';
      label.textContent = `✓ Done (${done.length})`;
      label.style.marginTop = active.length ? '18px' : '0';
      scrollArea.appendChild(label);
      scrollArea.appendChild(buildGrid(done, false));
    }
  }

  function buildCard(note) {
    const pal = getPalette(note.color);
    const card = document.createElement('div');
    card.className = 'note-card' + (note.done ? ' done' : '');
    card.style.background = pal.bg;
    card.style.borderColor = pal.border;
    card.style.color = pal.text;

    // Header row
    const header = document.createElement('div');
    header.className = 'note-header';

    // Done checkbox
    const check = document.createElement('div');
    check.className = 'done-check' + (note.done ? ' checked' : '');
    check.style.color = pal.text;
    check.textContent = note.done ? '✓' : '';
    check.title = note.done ? 'Mark undone' : 'Mark done';
    check.addEventListener('click', () => toggleDone(note));
    header.appendChild(check);

    // Color picker dots (inline)
    const colorBar = document.createElement('div');
    colorBar.className = 'color-bar';
    PALETTES.forEach(p => {
      const dot = document.createElement('div');
      dot.className = 'note-color-dot' + (p.id === note.color ? ' active' : '');
      dot.style.background = p.bg;
      dot.title = p.id;
      dot.addEventListener('click', () => changeNoteColor(note, p.id));
      colorBar.appendChild(dot);
    });
    header.appendChild(colorBar);

    // Delete button
    const delBtn = document.createElement('button');
    delBtn.className = 'delete-btn';
    delBtn.innerHTML = '✕';
    delBtn.title = 'Delete note';
    header.appendChild(delBtn);

    card.appendChild(header);

    // Textarea
    const ta = document.createElement('textarea');
    ta.className = 'note-textarea';
    ta.style.color = pal.text;
    ta.value = note.text;
    ta.placeholder = 'Write something…';
    if (note.done) ta.style.textDecoration = 'line-through';
    ta.addEventListener('input', () => {
      note.text = ta.value;
      autoResize(ta);
      scheduleSave(note);
    });
    ta.addEventListener('focus', () => autoResize(ta));
    card.appendChild(ta);
    // defer resize until in DOM
    requestAnimationFrame(() => autoResize(ta));

    // Timestamp
    const ts = document.createElement('div');
    ts.className = 'note-timestamp';
    ts.textContent = formatDate(note.createdAt);
    card.appendChild(ts);

    // Delete confirm overlay
    let confirmVisible = false;
    function showConfirm() {
      if (confirmVisible) return;
      confirmVisible = true;
      const ov = document.createElement('div');
      ov.className = 'confirm-overlay';
      ov.innerHTML = `<span>Delete this note?</span><div class="confirm-row">
        <button class="conf-yes">Delete</button>
        <button class="conf-no">Cancel</button>
      </div>`;
      ov.querySelector('.conf-yes').addEventListener('click', () => deleteNote(note.key));
      ov.querySelector('.conf-no').addEventListener('click', () => { ov.remove(); confirmVisible = false; });
      card.appendChild(ov);
    }
    delBtn.addEventListener('click', showConfirm);

    return card;
  }

  // --- Add Note ---
  addBtn.addEventListener('click', async () => {
    const id = crypto.randomUUID();
    const key = 'note:' + id;
    const note = { key, id, text: '', color: selectedColor, done: false, createdAt: Date.now() };
    await ctx.store.put(key, { id, text: '', color: selectedColor, done: false, createdAt: note.createdAt });
    notes.unshift(note);
    renderNotes();
    // focus the new card's textarea
    const firstTa = scrollArea.querySelector('.note-card:first-child textarea');
    if (firstTa) firstTa.focus();
  });

  // --- Load from store ---
  scrollArea.innerHTML = `<div style="text-align:center;padding:40px;color:${dark ? '#666' : '#aaa'};font-size:14px;">Loading notes…</div>`;
  try {
    const items = await ctx.store.list();
    notes = items
      .filter(it => it.key.startsWith('note:'))
      .map(it => ({
        key: it.key,
        id: it.value.id || it.key.replace('note:', ''),
        text: it.value.text || '',
        color: it.value.color || 'yellow',
        done: !!it.value.done,
        createdAt: it.value.createdAt || 0,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch (e) {
    scrollArea.innerHTML = `<div style="color:#c62828;padding:20px;font-size:13px;">Failed to load notes: ${e.message}</div>`;
    return;
  }

  renderNotes();

  ctx.onCleanup(async () => {
    await flushAll();
    styleEl.remove();
  });
}

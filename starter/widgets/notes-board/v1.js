export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Styles ──────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }

    .board {
      width: 100%; height: 100%;
      background: ${dark ? '#1a1a2e' : '#f0ece3'};
      overflow-y: auto;
      padding: 16px;
      font-family: 'Segoe UI', system-ui, sans-serif;
      display: flex;
      flex-direction: column;
      gap: 0;
    }

    .toolbar {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 16px;
      flex-shrink: 0;
    }

    .toolbar h1 {
      font-size: 15px;
      font-weight: 700;
      color: ${colors.text};
      opacity: 0.7;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      flex: 1;
    }

    .btn-add {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 7px 14px;
      border-radius: 20px;
      border: none;
      cursor: pointer;
      font-size: 13px;
      font-weight: 600;
      background: ${colors.accent};
      color: #fff;
      transition: opacity .15s, transform .1s;
    }
    .btn-add:hover { opacity: 0.85; transform: scale(1.03); }
    .btn-add:active { transform: scale(0.97); }

    .notes-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
      gap: 14px;
      align-content: start;
    }

    .note {
      border-radius: 10px;
      padding: 12px;
      min-height: 130px;
      display: flex;
      flex-direction: column;
      position: relative;
      box-shadow: 0 2px 8px rgba(0,0,0,.15), 0 1px 2px rgba(0,0,0,.08);
      transition: box-shadow .2s, transform .15s;
      cursor: default;
    }
    .note:hover { box-shadow: 0 6px 18px rgba(0,0,0,.2); transform: translateY(-2px); }

    .note-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 8px;
    }

    .note-date {
      font-size: 10px;
      opacity: 0.55;
      color: #000;
    }

    .btn-delete {
      background: none;
      border: none;
      cursor: pointer;
      padding: 2px 4px;
      border-radius: 4px;
      font-size: 13px;
      line-height: 1;
      opacity: 0;
      transition: opacity .15s, background .15s;
      color: rgba(0,0,0,0.5);
    }
    .note:hover .btn-delete { opacity: 1; }
    .btn-delete:hover { background: rgba(0,0,0,.12); }

    .note-body {
      flex: 1;
      font-size: 13.5px;
      line-height: 1.55;
      color: rgba(0,0,0,0.8);
      white-space: pre-wrap;
      word-break: break-word;
      cursor: text;
      outline: none;
      border: none;
      background: transparent;
      resize: none;
      width: 100%;
      font-family: inherit;
      min-height: 80px;
    }
    .note-body:focus {
      outline: none;
    }
    .note-body::placeholder { opacity: 0.45; }

    .empty-state {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 10px;
      opacity: 0.45;
      padding: 40px;
      text-align: center;
    }
    .empty-state .icon { font-size: 40px; }
    .empty-state p { font-size: 14px; color: ${colors.text}; }

    /* confirm-delete overlay on note */
    .confirm-overlay {
      position: absolute;
      inset: 0;
      border-radius: 10px;
      background: rgba(0,0,0,0.55);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 8px;
      z-index: 5;
    }
    .confirm-overlay p { color: #fff; font-size: 12px; font-weight: 600; }
    .confirm-row { display: flex; gap: 8px; }
    .btn-confirm { padding: 5px 12px; border-radius: 6px; border: none; cursor: pointer; font-size: 12px; font-weight: 600; }
    .btn-confirm.yes { background: #e74c3c; color: #fff; }
    .btn-confirm.no  { background: rgba(255,255,255,.25); color: #fff; }
  `;
  document.head.appendChild(style);

  // ── Root ────────────────────────────────────────────────────────────────
  const board = document.createElement('div');
  board.className = 'board';
  ctx.mount.appendChild(board);

  const toolbar = document.createElement('div');
  toolbar.className = 'toolbar';
  toolbar.innerHTML = `<h1>📌 Sticky Notes</h1>`;

  const btnAdd = document.createElement('button');
  btnAdd.className = 'btn-add';
  btnAdd.innerHTML = `<span>＋</span> Add note`;
  toolbar.appendChild(btnAdd);
  board.appendChild(toolbar);

  const grid = document.createElement('div');
  grid.className = 'notes-grid';
  board.appendChild(grid);

  const emptyEl = document.createElement('div');
  emptyEl.className = 'empty-state';
  emptyEl.innerHTML = `<div class="icon">🗒️</div><p>No notes yet.<br>Click <strong>Add note</strong> to get started.</p>`;
  board.appendChild(emptyEl);

  // ── Pastel colours for notes ─────────────────────────────────────────────
  const PALETTES = [
    '#fff9c4', '#fce4ec', '#e8f5e9', '#e3f2fd',
    '#fff3e0', '#f3e5f5', '#e0f7fa', '#fbe9e7',
  ];
  const pickColor = (id) => PALETTES[Math.abs(hashStr(id)) % PALETTES.length];

  function hashStr(s) {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
    return h;
  }

  // ── State ────────────────────────────────────────────────────────────────
  // notes: Map<key, { text, createdAt }>
  const notes = new Map();
  // pending debounce timers per key
  const saveTimers = new Map();
  // elements per key
  const noteEls = new Map();

  // ── Load from durable store ──────────────────────────────────────────────
  const items = await ctx.store.list();
  for (const item of items) {
    if (item.key.startsWith('note:')) {
      notes.set(item.key, item.value);
    }
  }
  renderAll();

  // ── Render ────────────────────────────────────────────────────────────────
  function renderAll() {
    grid.innerHTML = '';
    noteEls.clear();

    const sorted = [...notes.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt);

    emptyEl.style.display = sorted.length === 0 ? 'flex' : 'none';
    grid.style.display = sorted.length === 0 ? 'none' : 'grid';

    for (const [key, note] of sorted) {
      appendNoteEl(key, note);
    }
  }

  function appendNoteEl(key, note) {
    const color = pickColor(key);

    const el = document.createElement('div');
    el.className = 'note';
    el.style.background = color;

    const date = new Date(note.createdAt);
    const dateStr = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

    el.innerHTML = `
      <div class="note-header">
        <span class="note-date">${dateStr}</span>
        <button class="btn-delete" title="Delete note">✕</button>
      </div>
    `;

    const textarea = document.createElement('textarea');
    textarea.className = 'note-body';
    textarea.placeholder = 'Write something…';
    textarea.value = note.text || '';
    textarea.spellcheck = true;
    el.appendChild(textarea);

    // Auto-resize textarea
    const autoResize = () => {
      textarea.style.height = 'auto';
      textarea.style.height = textarea.scrollHeight + 'px';
    };
    textarea.addEventListener('input', () => {
      autoResize();
      scheduleSave(key, textarea.value);
    });
    textarea.addEventListener('focus', autoResize);
    setTimeout(autoResize, 0);

    // Delete button with inline confirm
    const btnDel = el.querySelector('.btn-delete');
    btnDel.addEventListener('click', () => showConfirm(el, key));

    grid.appendChild(el);
    noteEls.set(key, el);
    return el;
  }

  function showConfirm(noteEl, key) {
    // Don't double-add
    if (noteEl.querySelector('.confirm-overlay')) return;
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    overlay.innerHTML = `
      <p>Delete this note?</p>
      <div class="confirm-row">
        <button class="btn-confirm yes">Delete</button>
        <button class="btn-confirm no">Cancel</button>
      </div>
    `;
    overlay.querySelector('.yes').addEventListener('click', () => deleteNote(key));
    overlay.querySelector('.no').addEventListener('click', () => overlay.remove());
    noteEl.appendChild(overlay);
  }

  async function deleteNote(key) {
    await ctx.store.delete(key);
    notes.delete(key);
    // clear any pending save
    if (saveTimers.has(key)) {
      clearTimeout(saveTimers.get(key));
      saveTimers.delete(key);
    }
    const el = noteEls.get(key);
    if (el) {
      el.style.transition = 'opacity .2s, transform .2s';
      el.style.opacity = '0';
      el.style.transform = 'scale(0.85)';
      setTimeout(() => {
        el.remove();
        noteEls.delete(key);
        if (notes.size === 0) {
          emptyEl.style.display = 'flex';
          grid.style.display = 'none';
        }
      }, 200);
    }
  }

  function scheduleSave(key, text) {
    if (saveTimers.has(key)) clearTimeout(saveTimers.get(key));
    const timer = setTimeout(async () => {
      const existing = notes.get(key);
      if (!existing) return;
      const updated = { ...existing, text };
      notes.set(key, updated);
      await ctx.store.put(key, updated);
      saveTimers.delete(key);
    }, 600);
    saveTimers.set(key, timer);
  }

  // ── Add note ──────────────────────────────────────────────────────────────
  btnAdd.addEventListener('click', async () => {
    const id = crypto.randomUUID();
    const key = 'note:' + id;
    const note = { text: '', createdAt: Date.now() };
    await ctx.store.put(key, note);
    notes.set(key, note);

    emptyEl.style.display = 'none';
    grid.style.display = 'grid';

    const el = appendNoteEl(key, note);

    // animate in
    el.style.opacity = '0';
    el.style.transform = 'scale(0.85)';
    el.style.transition = 'opacity .2s, transform .2s';
    requestAnimationFrame(() => {
      el.style.opacity = '1';
      el.style.transform = 'scale(1)';
    });

    // focus the textarea
    setTimeout(() => {
      const ta = el.querySelector('textarea');
      if (ta) ta.focus();
    }, 50);
  });

  // ── Theme reactivity ──────────────────────────────────────────────────────
  ctx.onThemeChange((theme) => {
    board.style.background = theme.dark ? '#1a1a2e' : '#f0ece3';
  });

  // ── Cleanup ───────────────────────────────────────────────────────────────
  ctx.onCleanup(() => {
    // flush any pending saves immediately
    for (const [key, timer] of saveTimers) {
      clearTimeout(timer);
      const el = noteEls.get(key);
      if (el) {
        const ta = el.querySelector('textarea');
        if (ta) {
          const existing = notes.get(key);
          if (existing) ctx.store.put(key, { ...existing, text: ta.value });
        }
      }
    }
    style.remove();
  });
}

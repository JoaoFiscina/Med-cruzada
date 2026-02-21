// engine.js (ESM)
// Engine robusta:
// - carrega puzzles de puzzles/index.json
// - cada puzzle define entries (palavra + pista + posição + direção)
// - engine monta a grade, numera, renderiza, navega, valida, salva progresso

const $ = (sel) => document.querySelector(sel);

const els = {
  pillMeta: $("#pillMeta"),
  puzzleSelect: $("#puzzleSelect"),
  status: $("#status"),
  grid: $("#grid"),
  acrossList: $("#acrossList"),
  downList: $("#downList"),
  errorBox: $("#errorBox"),
  errorText: $("#errorText"),
  checkBtn: $("#checkBtn"),
  clearBtn: $("#clearBtn"),
  revealBtn: $("#revealBtn"),
  revealOneBtn: $("#revealOneBtn"),
};

const STORAGE_PREFIX = "cw-progress:";

function normalizeAnswer(s) {
  return (s ?? "")
    .toString()
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
}

async function fetchJSON(path) {
  const res = await fetch(path, { cache: "no-cache" });
  if (!res.ok) throw new Error(`Falha ao carregar ${path} (${res.status})`);
  return res.json();
}

function showError(err) {
  els.errorBox.hidden = false;
  els.errorText.textContent = String(err?.stack || err?.message || err);
}
function clearError() {
  els.errorBox.hidden = true;
  els.errorText.textContent = "";
}

/**
 * Puzzle schema (JSON):
 * {
 *   "id": "med-01",
 *   "title": "Medicina Geral — Pro #1",
 *   "description": "…",
 *   "size": { "rows": 15, "cols": 15 },
 *   "entries": [
 *     { "direction":"across"|"down", "row":0, "col":0, "answer":"DIAGNOSTICO", "clue":"..." }
 *   ]
 * }
 */
function buildModel(puzzle) {
  const rows = puzzle?.size?.rows ?? puzzle?.rows;
  const cols = puzzle?.size?.cols ?? puzzle?.cols;
  if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows <= 0 || cols <= 0) {
    throw new Error("Puzzle sem size válido. Use { size: { rows, cols } }.");
  }
  if (!Array.isArray(puzzle?.entries) || puzzle.entries.length === 0) {
    throw new Error("Puzzle sem entries. Defina entries: [{direction,row,col,answer,clue}, ...].");
  }

  // grid: null = bloco | 'A'..'Z' = letra solução
  const grid = Array.from({ length: rows }, () => Array(cols).fill(null));

  const entries = puzzle.entries.map((e, idx) => {
    const direction = e.direction;
    const row = e.row;
    const col = e.col;
    const answer = normalizeAnswer(e.answer);
    const clue = (e.clue ?? "").toString().trim();

    if (!["across", "down"].includes(direction)) {
      throw new Error(`Entry #${idx}: direction inválida (${e.direction}). Use "across" ou "down".`);
    }
    if (!Number.isInteger(row) || !Number.isInteger(col)) {
      throw new Error(`Entry #${idx}: row/col inválidos.`);
    }
    if (!answer || !/^[A-Z]+$/.test(answer)) {
      throw new Error(`Entry #${idx}: answer inválida. Use apenas letras A-Z (sem acento).`);
    }
    if (!clue) {
      throw new Error(`Entry #${idx}: clue vazio. (Coloque uma pista.)`);
    }

    return { id: e.id ?? `${direction}-${row}-${col}-${answer}`, direction, row, col, answer, clue };
  });

  // coloca letras e valida conflitos
  for (const ent of entries) {
    const dr = ent.direction === "down" ? 1 : 0;
    const dc = ent.direction === "across" ? 1 : 0;

    const endR = ent.row + dr * (ent.answer.length - 1);
    const endC = ent.col + dc * (ent.answer.length - 1);

    if (endR < 0 || endR >= rows || endC < 0 || endC >= cols || ent.row < 0 || ent.col < 0) {
      throw new Error(`"${ent.answer}" fora da grade (row/col/len).`);
    }

    for (let i = 0; i < ent.answer.length; i++) {
      const r = ent.row + dr * i;
      const c = ent.col + dc * i;
      const ch = ent.answer[i];

      const cur = grid[r][c];
      if (cur === null) {
        grid[r][c] = ch;
      } else if (cur !== ch) {
        throw new Error(
          `Conflito em (${r},${c}): já tem "${cur}", tentou colocar "${ch}" (palavra "${ent.answer}").`
        );
      }
    }
  }

  // mapa para achar quais entries passam por uma célula (para foco/toggle)
  const cellToEntries = new Map();
  for (const ent of entries) {
    const dr = ent.direction === "down" ? 1 : 0;
    const dc = ent.direction === "across" ? 1 : 0;
    const cells = [];
    for (let i = 0; i < ent.answer.length; i++) {
      const r = ent.row + dr * i;
      const c = ent.col + dc * i;
      cells.push([r, c]);
      const key = `${r},${c}`;
      const arr = cellToEntries.get(key) ?? [];
      arr.push(ent.id);
      cellToEntries.set(key, arr);
    }
    ent.cells = cells;
  }

  // numeração padrão: varre top-left->bottom-right e numera inícios reais de entries (da lista)
  const startCells = new Map(); // key => {acrossId?, downId?}
  for (const ent of entries) {
    const key = `${ent.row},${ent.col}`;
    const obj = startCells.get(key) ?? {};
    obj[ent.direction] = ent.id;
    startCells.set(key, obj);
  }

  const cellNumber = Array.from({ length: rows }, () => Array(cols).fill(null));
  let n = 1;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (grid[r][c] === null) continue;
      const key = `${r},${c}`;
      if (startCells.has(key)) {
        cellNumber[r][c] = n;
        n++;
      }
    }
  }

  const idToEntry = new Map(entries.map(e => [e.id, e]));
  for (const ent of entries) {
    ent.number = cellNumber[ent.row][ent.col];
    if (!ent.number) {
      // Isso só ocorreria se a célula inicial fosse bloco (não deve) — ou se grid não tivesse letra (não deve).
      throw new Error(`Falha ao numerar "${ent.answer}".`);
    }
  }

  const across = entries.filter(e => e.direction === "across").sort((a,b) => a.number - b.number);
  const down = entries.filter(e => e.direction === "down").sort((a,b) => a.number - b.number);

  return {
    puzzle,
    rows,
    cols,
    grid,
    cellNumber,
    entries,
    across,
    down,
    idToEntry,
    cellToEntries,
  };
}

function loadProgress(puzzleId) {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + puzzleId);
    if (!raw) return null;
    const data = JSON.parse(raw);
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}
function saveProgress(puzzleId, lettersByKey) {
  try {
    localStorage.setItem(STORAGE_PREFIX + puzzleId, JSON.stringify(lettersByKey));
  } catch {
    // ignore
  }
}

function setStatus(text) {
  els.status.textContent = text;
}

let state = {
  model: null,
  // cells: Map "r,c" -> {cellEl, inputEl}
  uiCells: new Map(),
  // focus
  activeEntryId: null,
  activeDirection: "across",
  lastClickedCellKey: null,
  lettersByKey: {}, // for persistence
};

function clearUI() {
  els.grid.innerHTML = "";
  els.acrossList.innerHTML = "";
  els.downList.innerHTML = "";
  state.uiCells.clear();
  state.activeEntryId = null;
  state.lastClickedCellKey = null;
  state.lettersByKey = {};
}

function render(model) {
  clearError();
  clearUI();
  state.model = model;

  // meta pill
  els.pillMeta.textContent = `🩺 ${model.across.length} horizontais • ${model.down.length} verticais`;

  // grid
  els.grid.style.gridTemplateColumns = `repeat(${model.cols}, 40px)`;

  for (let r = 0; r < model.rows; r++) {
    for (let c = 0; c < model.cols; c++) {
      const key = `${r},${c}`;
      const cell = document.createElement("div");
      cell.className = "cell";
      cell.dataset.r = String(r);
      cell.dataset.c = String(c);

      if (model.grid[r][c] === null) {
        cell.classList.add("block");
        els.grid.appendChild(cell);
        continue;
      }

      const num = model.cellNumber[r][c];
      if (num) {
        const numEl = document.createElement("div");
        numEl.className = "num";
        numEl.textContent = String(num);
        cell.appendChild(numEl);
      }

      const input = document.createElement("input");
      input.className = "letter";
      input.maxLength = 1;
      input.autocomplete = "off";
      input.spellcheck = false;
      input.inputMode = "text";
      input.dataset.r = String(r);
      input.dataset.c = String(c);

      input.addEventListener("keydown", onKeyDown);
      input.addEventListener("input", onInput);
      input.addEventListener("focus", () => {
        // remove correctness border on focus, keep focus highlight
        cell.classList.remove("correct","incorrect");
        focusByCell(r,c);
      });

      cell.addEventListener("click", () => {
        input.focus();
      });

      cell.appendChild(input);
      els.grid.appendChild(cell);

      state.uiCells.set(key, { cellEl: cell, inputEl: input });
    }
  }

  // load persisted letters
  const saved = loadProgress(model.puzzle.id);
  if (saved?.lettersByKey) state.lettersByKey = saved.lettersByKey;

  for (const [key, v] of Object.entries(state.lettersByKey)) {
    const ui = state.uiCells.get(key);
    if (ui && typeof v === "string") {
      ui.inputEl.value = normalizeAnswer(v).slice(0,1);
    }
  }

  // clues
  renderClues(model);

  // initial focus: first across
  const first = model.across[0] ?? model.entries[0];
  if (first) {
    setActiveEntry(first.id);
    focusFirstEmptyInActive();
  }

  setStatus("Pronto. Preencha e clique em “Verificar”.");
}

function renderClues(model) {
  const makeItem = (ent) => {
    const li = document.createElement("li");
    li.dataset.entryId = ent.id;
    li.innerHTML = `<strong>${ent.number}.</strong> ${ent.clue}`;
    li.addEventListener("click", () => {
      setActiveEntry(ent.id);
      focusFirstEmptyInActive();
    });
    return li;
  };

  model.across.forEach(ent => els.acrossList.appendChild(makeItem(ent)));
  model.down.forEach(ent => els.downList.appendChild(makeItem(ent)));
}

function setActiveEntry(entryId) {
  const model = state.model;
  if (!model) return;
  const ent = model.idToEntry.get(entryId);
  if (!ent) return;

  state.activeEntryId = entryId;
  state.activeDirection = ent.direction;

  // highlight clues
  for (const list of [els.acrossList, els.downList]) {
    for (const li of list.querySelectorAll("li")) {
      li.classList.toggle("active", li.dataset.entryId === entryId);
    }
  }

  // highlight cells
  clearFocusHighlights();
  for (const [r,c] of ent.cells) {
    const key = `${r},${c}`;
    const ui = state.uiCells.get(key);
    if (ui) ui.cellEl.classList.add("focused");
  }
}

function clearFocusHighlights() {
  for (const { cellEl } of state.uiCells.values()) {
    cellEl.classList.remove("focused");
  }
}

function focusByCell(r,c) {
  const model = state.model;
  if (!model) return;
  const key = `${r},${c}`;
  const entIds = model.cellToEntries.get(key) ?? [];
  if (entIds.length === 0) return;

  // se célula pertence a 2 palavras, alterna ao clicar repetido na mesma célula
  let chosenId = entIds[0];
  if (entIds.length > 1) {
    if (state.lastClickedCellKey === key && state.activeEntryId) {
      const idx = entIds.indexOf(state.activeEntryId);
      chosenId = entIds[(idx + 1) % entIds.length];
    } else {
      // preferir direção atual se existir
      const pref = entIds.find(id => state.model.idToEntry.get(id)?.direction === state.activeDirection);
      chosenId = pref ?? entIds[0];
    }
  }

  state.lastClickedCellKey = key;
  setActiveEntry(chosenId);
}

function focusFirstEmptyInActive() {
  const model = state.model;
  if (!model || !state.activeEntryId) return;
  const ent = model.idToEntry.get(state.activeEntryId);
  if (!ent) return;

  for (const [r,c] of ent.cells) {
    const ui = state.uiCells.get(`${r},${c}`);
    if (ui && !ui.inputEl.value) {
      ui.inputEl.focus();
      return;
    }
  }
  // se tudo preenchido, foca no começo
  const [r0,c0] = ent.cells[0];
  state.uiCells.get(`${r0},${c0}`)?.inputEl.focus();
}

function moveFocus(r,c,dir) {
  const model = state.model;
  if (!model) return;

  let dr=0, dc=0;
  if (dir==="up") dr=-1;
  if (dir==="down") dr=1;
  if (dir==="left") dc=-1;
  if (dir==="right") dc=1;

  let rr=r+dr, cc=c+dc;
  while (rr>=0 && rr<model.rows && cc>=0 && cc<model.cols && model.grid[rr][cc] === null) {
    rr += dr; cc += dc;
  }
  const ui = state.uiCells.get(`${rr},${cc}`);
  if (ui) ui.inputEl.focus();
}

function stepInActive(delta) {
  const model = state.model;
  if (!model || !state.activeEntryId) return;
  const ent = model.idToEntry.get(state.activeEntryId);
  if (!ent) return;

  const activeEl = document.activeElement;
  if (!(activeEl instanceof HTMLInputElement)) return;
  const r = Number(activeEl.dataset.r);
  const c = Number(activeEl.dataset.c);
  const idx = ent.cells.findIndex(([rr,cc]) => rr===r && cc===c);
  if (idx < 0) return;

  const next = ent.cells[idx + delta];
  if (!next) return;
  const ui = state.uiCells.get(`${next[0]},${next[1]}`);
  if (ui) ui.inputEl.focus();
}

function onKeyDown(e) {
  const r = Number(e.target.dataset.r);
  const c = Number(e.target.dataset.c);

  if (e.key === "ArrowUp"){ e.preventDefault(); moveFocus(r,c,"up"); return; }
  if (e.key === "ArrowDown"){ e.preventDefault(); moveFocus(r,c,"down"); return; }
  if (e.key === "ArrowLeft"){ e.preventDefault(); moveFocus(r,c,"left"); return; }
  if (e.key === "ArrowRight"){ e.preventDefault(); moveFocus(r,c,"right"); return; }

  if (e.key === "Tab") {
    // Tab: anda dentro da palavra ativa
    e.preventDefault();
    stepInActive(e.shiftKey ? -1 : 1);
    return;
  }

  if (e.key === "Backspace") {
    const ui = state.uiCells.get(`${r},${c}`);
    ui?.cellEl.classList.remove("correct","incorrect");

    if (e.target.value === "") {
      e.preventDefault();
      stepInActive(-1);
    }
    return;
  }

  // só letras
  if (e.key.length === 1) {
    const ch = normalizeAnswer(e.key);
    if (!/^[A-Z]$/.test(ch)) e.preventDefault();
  }
}

function onInput(e) {
  const r = Number(e.target.dataset.r);
  const c = Number(e.target.dataset.c);
  const key = `${r},${c}`;

  const ui = state.uiCells.get(key);
  if (ui) ui.cellEl.classList.remove("correct","incorrect");

  e.target.value = normalizeAnswer(e.target.value).slice(0,1);

  // persist
  if (e.target.value) state.lettersByKey[key] = e.target.value;
  else delete state.lettersByKey[key];

  saveProgress(state.model.puzzle.id, { lettersByKey: state.lettersByKey });

  // avança dentro da palavra ativa
  if (e.target.value) stepInActive(1);
}

function check() {
  const model = state.model;
  if (!model) return;

  let total = 0, filled = 0, correct = 0;

  for (const [key, ui] of state.uiCells.entries()) {
    const [r,c] = key.split(",").map(Number);
    const expected = model.grid[r][c];
    if (expected === null) continue;

    total++;
    const got = normalizeAnswer(ui.inputEl.value);

    ui.cellEl.classList.remove("correct","incorrect");

    if (got) {
      filled++;
      if (got === expected) {
        correct++;
        ui.cellEl.classList.add("correct");
      } else {
        ui.cellEl.classList.add("incorrect");
      }
    }
  }

  if (filled === 0) {
    setStatus("Ainda vazio. Preencha algumas letras e verifique.");
    return;
  }

  if (correct === total) setStatus(`Perfeito! ✅ ${correct}/${total}.`);
  else setStatus(`Resultado: ${correct}/${total} corretas (${filled}/${total} preenchidas).`);
}

function clearAll() {
  for (const [key, ui] of state.uiCells.entries()) {
    ui.inputEl.value = "";
    ui.cellEl.classList.remove("correct","incorrect");
  }
  state.lettersByKey = {};
  saveProgress(state.model.puzzle.id, { lettersByKey: {} });
  setStatus("Limpo.");
  focusFirstEmptyInActive();
}

function reveal() {
  const model = state.model;
  if (!model) return;

  for (const [key, ui] of state.uiCells.entries()) {
    const [r,c] = key.split(",").map(Number);
    const expected = model.grid[r][c];
    if (expected === null) continue;

    ui.inputEl.value = expected;
    ui.cellEl.classList.remove("incorrect");
    ui.cellEl.classList.add("correct");
    state.lettersByKey[key] = expected;
  }
  saveProgress(model.puzzle.id, { lettersByKey: state.lettersByKey });
  setStatus("Gabarito revelado. ✅");
}

function revealOneLetter() {
  const model = state.model;
  if (!model) return;

  const candidates = [];
  for (const [key, ui] of state.uiCells.entries()) {
    const [r,c] = key.split(",").map(Number);
    const expected = model.grid[r][c];
    if (expected === null) continue;

    const got = normalizeAnswer(ui.inputEl.value);
    if (got !== expected) candidates.push({ key, expected, ui });
  }

  if (candidates.length === 0) {
    setStatus("Nada para revelar — tudo já está correto. ✅");
    return;
  }

  const pick = candidates[Math.floor(Math.random() * candidates.length)];
  pick.ui.inputEl.value = pick.expected;
  pick.ui.cellEl.classList.remove("incorrect");
  pick.ui.cellEl.classList.add("correct");
  state.lettersByKey[pick.key] = pick.expected;
  saveProgress(model.puzzle.id, { lettersByKey: state.lettersByKey });
  setStatus("Revelei 1 letra. 💡");
}

async function init() {
  try {
    clearError();
    setStatus("Carregando lista de puzzles…");

    // IMPORTANTE: em GitHub Pages funciona direto.
    // Se abrir index.html localmente (file://), fetch pode falhar. Use um servidor local.
    const manifest = await fetchJSON("./puzzles/index.json");
    if (!Array.isArray(manifest) || manifest.length === 0) {
      throw new Error("puzzles/index.json vazio ou inválido.");
    }

    els.puzzleSelect.innerHTML = "";
    for (const item of manifest) {
      const opt = document.createElement("option");
      opt.value = item.file;
      opt.textContent = item.title ?? item.id ?? item.file;
      opt.dataset.puzzleId = item.id ?? "";
      els.puzzleSelect.appendChild(opt);
    }

    els.puzzleSelect.addEventListener("change", async () => {
      await loadSelectedPuzzle();
    });

    els.checkBtn.addEventListener("click", check);
    els.clearBtn.addEventListener("click", clearAll);
    els.revealBtn.addEventListener("click", reveal);
    els.revealOneBtn.addEventListener("click", revealOneLetter);

    await loadSelectedPuzzle();
  } catch (err) {
    showError(err);
    setStatus("Falha ao iniciar.");
  }
}

async function loadSelectedPuzzle() {
  try {
    clearError();
    setStatus("Carregando puzzle…");

    const file = els.puzzleSelect.value;
    const puzzle = await fetchJSON(`./puzzles/${file}`);

    const model = buildModel(puzzle);
    render(model);
  } catch (err) {
    showError(err);
    setStatus("Erro ao carregar puzzle.");
  }
}

init();

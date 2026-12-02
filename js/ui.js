import { OWNER_USER_ID } from "./supabase-client.js";
import {
  fetchAllData, ensureInitialLists, createList, createTask,
  updateTask, toggleCompleteTask, moveTaskToList, archiveTask, restoreTask,
  readOfflineCache, writeOfflineCache, recalcLocalParentProgress,
  readCycleDoneMap, clearCycleDoneLocal
} from "./tasks-service.js";
import {
  describeRecurrence, buildPresetRutinaDiferenciada,
  getBogotaParts, getLocalTodayISO, isTaskScheduledForFutureCycle, formatResetHint
} from "./recurrence.js";
import {
  AREAS_MARCO, ESTADOS_EMOCIONALES, BLOQUES_TIEMPO, PRESUPUESTOS_CALI,
  matchesDecisionFilter, evaluateTaskDecision
} from "./decision-filter.js";
import {
  BLOCK_DEFINITIONS, COMPLEXITY_PRESETS, analyzeTimeAndRisks, sortTasksInBlock,
  buildSuggestion, computeRemainingMinutes
} from "./prediction-engine.js";
import { initNotifications, scheduleTodayReminders } from "./notifications.js";

const state = {
  userId: OWNER_USER_ID,
  listas: [],
  tareas: [],
  archived: [],
  activeTab: "hoy", // "hoy" | "archivados" | list.id
  collapsedParents: new Set(),
  showDone: false,
  marco: { enabled: false, area: "Todas", estado: "Todos", maxMin: null, carga: "Todas" },
  decision: { taskId: null, presupuesto: "0", timerSec: 0, timerTotalSec: 0, timerRunning: false, timerId: null },
  editingTask: null
};

const $ = (id) => document.getElementById(id);

const ICONS = {
  warn: `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>`,
  clock: `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>`,
  calendar: `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>`,
  repeat: `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="17 1 21 5 17 9"></polyline><path d="M3 11V9a4 4 0 0 1 4-4h14"></path><polyline points="7 23 3 19 7 15"></polyline><path d="M21 13v2a4 4 0 0 1-4 4H3"></path></svg>`,
  play: `<svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>`,
  edit: `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>`,
  archive: `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="21 8 21 21 3 21 3 8"></polyline><rect x="1" y="3" width="22" height="5"></rect><line x1="10" y1="12" x2="14" y2="12"></line></svg>`
};

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  }[c]));
}

function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.style.display = "block";
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.style.display = "none"; }, 2400);
}

function todayISO() {
  return getLocalTodayISO();
}

function formatReminderPill(fecha, hora) {
  if (!fecha && !hora) return "";
  const hoy = todayISO();
  let dateLbl = fecha || "";
  if (fecha === hoy) {
    dateLbl = "Hoy";
  } else if (fecha) {
    const dt = new Date(`${fecha}T12:00:00`);
    dateLbl = dt.toLocaleDateString("es-CO", { weekday: "short", day: "numeric", month: "short" });
  }
  const timeLbl = hora ? formatTime12(String(hora).slice(0, 5)) : "";
  return [dateLbl, timeLbl].filter(Boolean).join(" · ");
}

function formatTime12(hhmm) {
  const [hStr, mStr] = hhmm.split(":");
  const h = Number(hStr);
  if (Number.isNaN(h)) return hhmm;
  const suffix = h >= 12 ? "p. m." : "a. m.";
  const h12 = h % 12 || 12;
  return `${h12}:${mStr} ${suffix}`;
}

function deadlinePill(fechaLimite) {
  if (!fechaLimite) return "";
  const due = new Date(fechaLimite);
  const diffHours = (due.getTime() - Date.now()) / 3600000;
  const label = due.toLocaleDateString("es-CO", { weekday: "short", day: "numeric", month: "short" });
  if (diffHours < 0) return `<span class="pill-chip due-over">Vencida · ${esc(label)}</span>`;
  if (diffHours <= 48) return `<span class="pill-chip due-soon">Límite: ${esc(label)}</span>`;
  return `<span class="pill-chip">Límite: ${esc(label)}</span>`;
}

function isHoyOrDestacada(t, includeFutureCycle = false) {
  if (t.parent_id) return false;
  const hoy = todayISO();
  if (!includeFutureCycle && isTaskScheduledForFutureCycle(t, hoy)) return false;
  if (t.es_destacada) return true;
  if (t.fecha_recordatorio && t.fecha_recordatorio <= hoy) return true;
  if (t.fecha_limite) {
    const limitPlus2 = new Date(Date.now() + 48 * 3600 * 1000);
    if (new Date(t.fecha_limite) <= limitPlus2) return true;
  }
  return false;
}

function sortHoy(a, b) {
  const now = Date.now();
  const aOver = a.fecha_limite && new Date(a.fecha_limite).getTime() <= now + 48 * 3600 * 1000 ? 0 : 1;
  const bOver = b.fecha_limite && new Date(b.fecha_limite).getTime() <= now + 48 * 3600 * 1000 ? 0 : 1;
  if (aOver !== bOver) return aOver - bOver;
  if (Boolean(a.es_destacada) !== Boolean(b.es_destacada)) return a.es_destacada ? -1 : 1;
  if ((a.prioridad_manual || 3) !== (b.prioridad_manual || 3)) return (a.prioridad_manual || 3) - (b.prioridad_manual || 3);
  const ha = a.hora_recordatorio || "99:99";
  const hb = b.hora_recordatorio || "99:99";
  if (ha !== hb) return ha.localeCompare(hb);
  return (a.orden || 100) - (b.orden || 100);
}

function updateNetworkPill(syncing = false) {
  const p = $("netPill");
  if (!p) return;
  if (!navigator.onLine) {
    p.className = "sync-pill off";
    p.innerHTML = `<span class="sync-dot"></span>Offline`;
  } else if (syncing) {
    p.className = "sync-pill ok";
    p.innerHTML = `<span class="sync-dot"></span>Sync…`;
  } else {
    p.className = "sync-pill ok";
    p.innerHTML = `<span class="sync-dot"></span>Sync`;
  }
}

async function refreshData() {
  updateNetworkPill(true);
  try {
    const { listas, tareas, archived } = await fetchAllData();
    if (!listas.length) {
      await ensureInitialLists();
      const again = await fetchAllData();
      state.listas = again.listas;
      state.tareas = again.tareas;
      state.archived = again.archived || [];
    } else {
      state.listas = listas;
      state.tareas = tareas;
      state.archived = archived || [];
    }
  } catch (err) {
    const cached = readOfflineCache();
    if (cached) {
      state.listas = cached.listas || [];
      state.tareas = cached.tareas || [];
      state.archived = cached.archived || [];
      toast("Modo offline: caché local");
    } else {
      toast(`Error de sincronización: ${err.message}`);
    }
  }
  updateNetworkPill(false);
  renderApp();
}

function renderTabs() {
  const hoy = todayISO();
  const isActivePending = (t) => !t.parent_id && t.estado !== "completada" && !isTaskScheduledForFutureCycle(t, hoy);
  const hoyCount = state.tareas.filter((t) => isActivePending(t) && isHoyOrDestacada(t)).length;
  const listCounts = new Map();
  for (const t of state.tareas) {
    if (isActivePending(t)) {
      listCounts.set(t.lista_id, (listCounts.get(t.lista_id) || 0) + 1);
    }
  }

  let html = `
    <button type="button" class="tab ${state.activeTab === "hoy" ? "active" : ""}" data-tab="hoy" title="Destacadas / Hoy">
      <span class="tab-star">★</span>
      <span>Destacadas</span>
      <span class="tab-cnt">${hoyCount}</span>
    </button>
  `;

  for (const l of state.listas) {
    const cnt = listCounts.get(l.id) || 0;
    html += `
      <button type="button" class="tab ${state.activeTab === l.id ? "active" : ""}" data-tab="${l.id}">
        <span>${esc(l.nombre)}</span>
        ${cnt ? `<span class="tab-cnt">${cnt}</span>` : ""}
      </button>
    `;
  }

  html += `
    <button type="button" class="tab tab-new" id="btnNewList">+ Nueva lista</button>
  `;

  $("tabsWrap").innerHTML = html;
  $("tabsWrap").querySelectorAll(".tab[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.dataset.tab;
      renderApp();
    });
  });

  $("btnNewList")?.addEventListener("click", async () => {
    const nombre = prompt("Nombre de la nueva lista:");
    if (!nombre || !nombre.trim()) return;
    try {
      const l = await createList(state.userId, { nombre });
      state.activeTab = l.id;
      await refreshData();
      toast(`Lista "${l.nombre}" creada`);
    } catch (err) {
      toast(err.message);
    }
  });
}

function formatMinutes(min) {
  const m = Math.max(0, Math.round(Number(min || 0)));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? `${h}h ${rem}m` : `${h}h`;
}

function renderTaskRow(task, subtasks, listById, analysis = null, opts = {}) {
  const hoy = todayISO();
  const isFutureCycle = isTaskScheduledForFutureCycle(task, hoy);
  const isDone = opts.forceDone ?? (task.estado === "completada" || isFutureCycle);
  const parentTask = opts.parentTask || null;
  const activeSubs = subtasks.filter((s) => s.estado !== "completada" && !isTaskScheduledForFutureCycle(s, hoy));
  const hasSubs = subtasks.length > 0;
  const doneSubs = subtasks.length - activeSubs.length;
  const pct = hasSubs ? Number(task.progreso_pct ?? Math.round((doneSubs * 100) / subtasks.length)) : (isDone ? 100 : 0);
  const isCollapsed = state.collapsedParents.has(task.id);
  const showSubBox = !isDone && activeSubs.length > 0 && !isCollapsed;
  const listObj = listById.get(task.lista_id);
  const recDesc = describeRecurrence(task.recurrencia);
  const remText = formatReminderPill(task.fecha_recordatorio, task.hora_recordatorio);
  const areaLbl = task.area_marco && task.area_marco !== "General" ? task.area_marco : "";
  const prioLbl = task.prioridad_manual && task.prioridad_manual <= 2 ? `P${task.prioridad_manual}` : "";
  const isAtRisk = !isDone && Boolean(analysis?.atRiskIds?.has(task.id));
  const riskReason = isAtRisk ? (analysis.riskReasons.get(task.id) || "Poco margen") : "";
  const remMin = !isDone ? computeRemainingMinutes(task, subtasks) : 0;
  const resetHint = isDone ? formatResetHint(task, parentTask, hoy) : "";

  return `
    <div class="task-row ${isDone ? "done" : ""} ${isAtRisk ? "is-at-risk" : ""} ${parentTask ? "done-sub-item" : ""}" data-id="${task.id}" ${parentTask ? `data-parent-id="${parentTask.id}"` : ""}>
      <div class="task-main-line">
        <input type="checkbox" class="circle-chk js-toggle" ${isDone ? "checked" : ""} aria-label="${isDone ? "Restaurar" : "Completar"} ${esc(task.titulo)}">
        <div class="task-body js-edit">
          <div class="task-title">${prioLbl ? `<span class="prio-dot p${task.prioridad_manual}">${prioLbl}</span>` : ""}${esc(task.titulo)}</div>
          ${task.notas ? `<div class="task-notes">${esc(task.notas)}</div>` : ""}
          ${(isAtRisk || resetHint || parentTask || remText || recDesc || task.fecha_limite || areaLbl || (!isDone && remMin) || (state.activeTab === "hoy" && listObj)) ? `
            <div class="task-pills">
              ${isAtRisk ? `<span class="pill-chip due-over">${ICONS.warn}<span>${esc(riskReason)}</span></span>` : ""}
              ${parentTask ? `<span class="pill-chip area-tag">Subtarea de: ${esc(parentTask.titulo)}</span>` : ""}
              ${resetHint ? `<span class="pill-chip reset-hint">${ICONS.repeat}<span>${esc(resetHint)}</span></span>` : ""}
              ${!isDone && remMin ? `<span class="pill-chip dur-tag">${ICONS.clock}<span>${esc(formatMinutes(remMin))}</span></span>` : ""}
              ${remText && !isDone ? `<span class="pill-chip time">${esc(remText)}</span>` : ""}
              ${recDesc && !isDone ? `<span class="pill-chip">${ICONS.repeat}<span>${esc(recDesc)}</span></span>` : ""}
              ${!isDone ? deadlinePill(task.fecha_limite) : ""}
              ${areaLbl ? `<span class="pill-chip area-tag">${esc(areaLbl)}</span>` : ""}
              ${state.activeTab === "hoy" && listObj ? `
                <span class="pill-chip list-tag">
                  <span class="list-dot" style="background:${esc(listObj.color || "#60A5FA")}"></span>
                  ${esc(listObj.nombre)}
                </span>
              ` : ""}
            </div>
          ` : ""}
          ${hasSubs && !isDone ? `
            <div class="sub-progress">
              <button type="button" class="btn-sub-collapse js-sub-collapse" title="${isCollapsed ? "Expandir subtareas" : "Colapsar subtareas"}">${isCollapsed ? "▸" : "▾"}</button>
              <div class="sub-track"><div class="sub-fill" style="width:${pct}%"></div></div>
              <span class="sub-pct">${pct}% (${doneSubs}/${subtasks.length})</span>
            </div>
          ` : ""}
        </div>
        <div class="task-right">
          ${!isDone ? `<button type="button" class="btn-exec-map js-exec-map" data-id="${task.id}" title="Evaluar en Marco de Decisión y Ejecutar">${ICONS.play}<span>Ejecutar</span></button>` : ""}
          <button type="button" class="star-btn ${task.es_destacada ? "on" : ""} js-star" title="${task.es_destacada ? "Quitar de Destacadas" : "Destacar"}">
            ${task.es_destacada ? "★" : "☆"}
          </button>
          <div class="more-wrap">
            <button type="button" class="more-btn js-more" title="Más opciones" aria-label="Opciones de tarea">⋯</button>
          </div>
        </div>
      </div>

      ${showSubBox ? `
        <div class="subtasks-box">
          ${activeSubs.map((s) => {
            const subPrio = s.prioridad_manual && s.prioridad_manual <= 2 ? `<span class="prio-dot p${s.prioridad_manual}">P${s.prioridad_manual}</span>` : "";
            const subRem = formatReminderPill(s.fecha_recordatorio, s.hora_recordatorio);
            return `
            <div class="sub-row" data-subid="${s.id}">
              <input type="checkbox" class="circle-chk sm js-sub-toggle" aria-label="Completar subtarea ${esc(s.titulo)}">
              <span class="sub-title">${subPrio}${esc(s.titulo)}${subRem ? ` <span class="sub-rem-tag">${esc(subRem)}</span>` : ""}</span>
            </div>`;
          }).join("")}
        </div>
      ` : ""}
    </div>
  `;
}

function renderCapacityAndSuggestion(analysis, suggestion) {
  const capEl = $("capacityPill");
  const sugEl = $("suggestionBanner");
  if (!capEl || !sugEl) return;

  if (state.activeTab !== "hoy") {
    capEl.style.display = "none";
    sugEl.style.display = "none";
    sugEl.innerHTML = "";
    return;
  }

  const margin = analysis.marginTodayMin;
  const loadTxt = formatMinutes(analysis.plannedTodayMin);
  if (margin < 0) {
    capEl.className = "capacity-pill over";
    capEl.textContent = `Hoy ${loadTxt} · Exceso ${formatMinutes(Math.abs(margin))}`;
  } else if (margin <= 60) {
    capEl.className = "capacity-pill warn";
    capEl.textContent = `Hoy ${loadTxt} · Margen ${formatMinutes(margin)}`;
  } else {
    capEl.className = "capacity-pill";
    capEl.textContent = `Hoy ${loadTxt} · Libre ${formatMinutes(margin)}`;
  }
  capEl.style.display = "inline-flex";

  sugEl.className = `suggestion-banner level-${suggestion.level || "normal"}`;
  const t = suggestion.task;
  const actionBtns = t ? `
    <div class="sug-actions">
      <button type="button" class="btn-sug js-sug-go" data-id="${t.id}">${ICONS.play}<span>Ir</span></button>
      <button type="button" class="btn-sug js-sug-done" data-id="${t.id}">✓ Marcar</button>
    </div>
  ` : "";

  sugEl.innerHTML = `
    <div class="sug-main">
      <div class="sug-badge">${esc(suggestion.badge)}</div>
      <div class="sug-title">${esc(suggestion.title)}</div>
      <div class="sug-detail">${esc(suggestion.detail)}</div>
    </div>
    ${actionBtns}
  `;
  sugEl.style.display = "flex";

  sugEl.querySelector(".js-sug-go")?.addEventListener("click", () => {
    const tid = t.id;
    state.collapsedParents.delete(tid);
    renderTasks();
    const row = $("taskList").querySelector(`.task-row[data-id="${tid}"]`);
    if (row) {
      row.scrollIntoView({ behavior: "smooth", block: "center" });
      row.classList.add("sug-pulse");
      setTimeout(() => row.classList.remove("sug-pulse"), 1800);
    }
  });

  sugEl.querySelector(".js-sug-done")?.addEventListener("click", async () => {
    try {
      const res = await toggleCompleteTask(t);
      if (res?.recurrente) {
        toast(`Reprogramada para ${res.proxima_fecha}${res.proxima_hora ? ` ${String(res.proxima_hora).slice(0, 5)}` : ""}`);
      } else {
        toast("Completada");
      }
      await refreshData();
    } catch (err) {
      toast(err.message);
    }
  });
}

function renderArchivedRow(task, listById, allById) {
  const listObj = listById.get(task.lista_id);
  const parentObj = task.parent_id ? allById.get(task.parent_id) : null;
  const remText = formatReminderPill(task.fecha_recordatorio, task.hora_recordatorio);
  const archDate = task.updated_at ? new Date(task.updated_at).toLocaleDateString("es-CO", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";

  return `
    <div class="task-row archived-row" data-arch-id="${task.id}">
      <div class="task-main-line">
        <div class="task-body">
          <div class="task-title">${esc(task.titulo)}</div>
          <div class="task-pills">
            ${parentObj ? `<span class="pill-chip area-tag">Subtarea de: ${esc(parentObj.titulo)}</span>` : ""}
            ${listObj ? `<span class="pill-chip list-tag"><span class="list-dot" style="background:${esc(listObj.color || "#60A5FA")}"></span>${esc(listObj.nombre)}</span>` : ""}
            ${remText ? `<span class="pill-chip time">${esc(remText)}</span>` : ""}
            ${archDate ? `<span class="pill-chip">Archivada: ${esc(archDate)}</span>` : ""}
          </div>
        </div>
        <div class="task-right">
          <button type="button" class="btn-restore js-restore-arch" data-id="${task.id}" title="Restaurar a pendiente">↩ Restaurar</button>
        </div>
      </div>
    </div>
  `;
}

async function syncParentProgressRemote(parentId) {
  if (!parentId || !navigator.onLine) return;
  const parent = state.tareas.find((t) => t.id === parentId);
  if (!parent) return;
  await updateTask(parentId, {
    progreso_pct: Number(parent.progreso_pct || 0),
    estado: parent.estado,
    completada_at: parent.completada_at || null
  });
}

async function handleRestoreArchived(id) {
  const item = state.archived.find((t) => t.id === id);
  if (!item) return;
  try {
    item.estado = "pendiente";
    item.completada_at = null;
    state.archived = state.archived.filter((t) => t.id !== id);
    state.tareas.push(item);
    if (item.parent_id) recalcLocalParentProgress(state.tareas, item.parent_id);
    writeOfflineCache(state.listas, state.tareas, state.archived);
    await restoreTask(id);
    if (item.parent_id) await syncParentProgressRemote(item.parent_id);
    if (navigator.onLine) await refreshData();
    else renderApp();
    toast(item.parent_id ? "Subtarea restaurada" : "Tarea restaurada");
  } catch (err) {
    toast(err.message);
  }
}

function renderTasks() {
  const listById = new Map(state.listas.map((l) => [l.id, l]));
  const quickForm = $("quickForm");

  if (state.activeTab === "archivados") {
    if (quickForm) quickForm.style.display = "none";
    renderCapacityAndSuggestion({ marginTodayMin: 0, plannedTodayMin: 0 }, { task: null });
    $("activeListTitle").textContent = "Archivados";
    const sortedArch = [...state.archived].sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")));
    $("activeListCount").textContent = `${sortedArch.length} archivada${sortedArch.length === 1 ? "" : "s"}`;
    const allById = new Map([...state.tareas, ...state.archived].map((t) => [t.id, t]));
    $("taskList").innerHTML = sortedArch.length
      ? sortedArch.map((t) => renderArchivedRow(t, listById, allById)).join("")
      : `<div class="empty-state">No hay tareas ni subtareas archivadas.</div>`;
    $("taskList").querySelectorAll(".js-restore-arch").forEach((btn) => {
      btn.addEventListener("click", () => handleRestoreArchived(btn.dataset.id));
    });
    return;
  }

  if (quickForm) quickForm.style.display = "flex";
  const subsByParent = new Map();
  for (const t of state.tareas) {
    if (t.parent_id) {
      if (!subsByParent.has(t.parent_id)) subsByParent.set(t.parent_id, []);
      subsByParent.get(t.parent_id).push(t);
    }
  }

  const analysis = analyzeTimeAndRisks(state.tareas, listById);
  const suggestion = buildSuggestion(state.tareas, listById, analysis);
  renderCapacityAndSuggestion(analysis, suggestion);

  const hoy = todayISO();
  let roots = state.tareas.filter((t) => !t.parent_id);
  if (state.activeTab === "hoy") {
    roots = roots.filter((t) => isHoyOrDestacada(t, true)).sort(sortHoy);
    $("activeListTitle").textContent = "★ Destacadas";
  } else {
    const activeList = listById.get(state.activeTab);
    roots = roots.filter((t) => t.lista_id === state.activeTab);
    $("activeListTitle").textContent = activeList ? activeList.nombre : "Tareas";
  }

  roots = roots.filter((t) => matchesDecisionFilter(t, state.marco));

  const isDoneItem = (t) => t.estado === "completada" || isTaskScheduledForFutureCycle(t, hoy);
  const pending = roots.filter((t) => !isDoneItem(t));
  const completedRoots = roots.filter(isDoneItem);
  const rootById = new Map(roots.map((r) => [r.id, r]));
  const completedSubs = [];
  for (const r of roots) {
    const subs = subsByParent.get(r.id) || [];
    for (const s of subs) {
      if (isDoneItem(s)) completedSubs.push(s);
    }
  }
  const totalCompleted = completedRoots.length + completedSubs.length;

  $("activeListCount").textContent = `${pending.length} pendiente${pending.length === 1 ? "" : "s"}`;

  let html = "";
  if (!pending.length) {
    html += `<div class="empty-state">No hay tareas pendientes aquí. Escribe arriba para crear una.</div>`;
  } else if (state.activeTab === "hoy") {
    for (const block of BLOCK_DEFINITIONS) {
      const inBlock = sortTasksInBlock(
        pending.filter((t) => analysis.enriched.get(t.id)?.blockId === block.id),
        block.id,
        analysis,
        listById
      );
      if (!inBlock.length) continue; // Oculta automáticamente bloques vacíos
      const blockMin = inBlock.reduce((acc, t) => acc + computeRemainingMinutes(t, subsByParent.get(t.id) || []), 0);
      html += `
        <div class="block-group-head" data-block="${block.id}">
          <span class="block-group-title">${esc(block.label)}</span>
          <span class="block-group-meta">${inBlock.length} · ${esc(formatMinutes(blockMin))}</span>
        </div>
      `;
      html += inBlock.map((t) => renderTaskRow(t, subsByParent.get(t.id) || [], listById, analysis)).join("");
    }
  } else {
    html += pending.map((t) => renderTaskRow(t, subsByParent.get(t.id) || [], listById, analysis)).join("");
  }

  if (totalCompleted) {
    html += `
      <button type="button" class="done-accordion-btn" id="btnToggleDone" aria-expanded="${state.showDone ? "true" : "false"}">
        <span>${state.showDone ? "▾" : "▸"} Completadas (${totalCompleted})</span>
      </button>
    `;
    if (state.showDone) {
      html += `<div class="done-accordion-list">`;
      html += completedRoots.map((t) => renderTaskRow(t, subsByParent.get(t.id) || [], listById, analysis, { forceDone: true })).join("");
      html += completedSubs.map((s) => renderTaskRow(s, [], listById, analysis, { forceDone: true, parentTask: rootById.get(s.parent_id) })).join("");
      html += `</div>`;
    }
  }

  $("taskList").innerHTML = html;
  bindTaskEvents();
}

async function syncSubtaskLocalAndRemote(parentId, subId, localUpdater, remoteCall, toastMsg = "", syncParent = false) {
  const sub = state.tareas.find((s) => s.id === subId);
  if (!sub) return;
  localUpdater(sub);
  recalcLocalParentProgress(state.tareas, parentId);
  writeOfflineCache(state.listas, state.tareas, state.archived);
  try {
    await remoteCall();
    if (syncParent) await syncParentProgressRemote(parentId);
    if (navigator.onLine) {
      await refreshData();
    } else {
      renderApp();
    }
    if (toastMsg) toast(toastMsg);
  } catch (err) {
    toast(err.message);
  }
}

function bindTaskEvents() {
  $("btnToggleDone")?.addEventListener("click", () => {
    state.showDone = !state.showDone;
    renderTasks();
  });

  $("taskList").querySelectorAll(".task-row").forEach((row) => {
    const id = row.dataset.id;
    const task = state.tareas.find((t) => t.id === id);
    if (!task) return;

    row.querySelector(".js-toggle")?.addEventListener("change", async () => {
      try {
        if (task.parent_id) {
          const hoy = todayISO();
          const wasDone = task.estado === "completada" || isTaskScheduledForFutureCycle(task, hoy);
          const nextEstado = wasDone ? "pendiente" : "completada";
          await syncSubtaskLocalAndRemote(
            task.parent_id,
            task.id,
            (s) => {
              s.estado = nextEstado;
              s.completada_at = nextEstado === "completada" ? new Date().toISOString() : null;
              if (wasDone && isTaskScheduledForFutureCycle(s, hoy)) {
                s.fecha_recordatorio = hoy;
              }
            },
            () => toggleCompleteTask(task)
          );
          return;
        }
        const res = await toggleCompleteTask(task);
        if (res?.ignored) return;
        if (res?.recurrente) {
          toast(`Completada · Se restablece ${res.proxima_fecha}${res.proxima_hora ? ` ${String(res.proxima_hora).slice(0, 5)}` : ""}`);
        } else {
          toast(task.estado === "completada" || isTaskScheduledForFutureCycle(task) ? "Restaurada a pendiente" : "Completada");
        }
        await refreshData();
      } catch (e) { toast(e.message); }
    });

    row.querySelector(".js-exec-map")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openDecisionModal(task);
    });

    row.querySelector(".js-star")?.addEventListener("click", async (e) => {
      e.stopPropagation();
      try {
        await updateTask(id, { es_destacada: !task.es_destacada });
        await refreshData();
      } catch (e2) { toast(e2.message); }
    });

    row.querySelector(".js-edit")?.addEventListener("click", () => openTaskModal(task));

    row.querySelector(".js-sub-collapse")?.addEventListener("click", (e) => {
      e.stopPropagation();
      if (state.collapsedParents.has(id)) state.collapsedParents.delete(id);
      else state.collapsedParents.add(id);
      renderTasks();
    });

    row.querySelector(".js-more")?.addEventListener("click", (e) => {
      e.stopPropagation();
      document.querySelectorAll(".task-menu-pop").forEach((m) => m.remove());
      const wrap = row.querySelector(".more-wrap");
      const pop = document.createElement("div");
      pop.className = "task-menu-pop";
      const listOpts = state.listas.filter((l) => l.id !== task.lista_id)
        .map((l) => `<button type="button" class="tm-item js-tm-move" data-lid="${l.id}">↪ ${esc(l.nombre)}</button>`).join("");
      pop.innerHTML = `
        <button type="button" class="tm-item js-tm-edit">${ICONS.edit}<span>Editar detalles</span></button>
        <div class="tm-sep"></div>
        <div class="tm-lbl">Prioridad</div>
        <div class="tm-prio-row">
          ${[1, 2, 3, 4].map((p) => `<button type="button" class="tm-prio ${task.prioridad_manual === p ? "on" : ""}" data-p="${p}">P${p}</button>`).join("")}
        </div>
        ${listOpts ? `<div class="tm-sep"></div><div class="tm-lbl">Mover a</div>${listOpts}` : ""}
        <div class="tm-sep"></div>
        <button type="button" class="tm-item danger js-tm-arch">${ICONS.archive}<span>Archivar</span></button>
      `;
      wrap.appendChild(pop);
      pop.addEventListener("click", (ev) => ev.stopPropagation());
      pop.querySelector(".js-tm-edit").onclick = () => { pop.remove(); openTaskModal(task); };
      pop.querySelectorAll(".js-tm-prio").forEach((b) => {
        b.onclick = async () => {
          pop.remove();
          await updateTask(id, { prioridad_manual: Number(b.dataset.p) });
          await refreshData();
          toast(`Prioridad P${b.dataset.p}`);
        };
      });
      pop.querySelectorAll(".js-tm-move").forEach((b) => {
        b.onclick = async () => {
          pop.remove();
          await moveTaskToList(id, b.dataset.lid);
          await refreshData();
          toast("Tarea movida");
        };
      });
      pop.querySelector(".js-tm-arch").onclick = async () => {
        pop.remove();
        await archiveTask(id);
        await refreshData();
        toast("Tarea archivada");
      };
    });

    row.querySelectorAll(".js-sub-toggle").forEach((chk) => {
      chk.addEventListener("change", async () => {
        const subId = chk.closest(".sub-row").dataset.subid;
        const sub = state.tareas.find((s) => s.id === subId);
        if (!sub) return;
        const nextEstado = sub.estado === "completada" ? "pendiente" : "completada";
        await syncSubtaskLocalAndRemote(
          id,
          subId,
          (s) => { s.estado = nextEstado; s.completada_at = nextEstado === "completada" ? new Date().toISOString() : null; },
          () => toggleCompleteTask(sub)
        );
        const refreshedParent = state.tareas.find((t) => t.id === id);
        if (refreshedParent && refreshedParent.estado === "completada") {
          toast("Proyecto completado al 100%");
        }
      });
    });
  });
}

function syncCustomDaysVisibility() {
  const tipo = $("fRecTipo").value;
  $("customDaysWrap").style.display = tipo === "semanal_custom" ? "block" : "none";
  $("rutinaDifWrap").style.display = tipo === "rutina_dif" ? "block" : "none";
}

function inferSubtaskComplexityKey(sub) {
  const dur = Number(sub?.duracion_est_min || 30);
  if (sub?.carga_cognitiva === "baja") return "baja";
  if (sub?.carga_cognitiva === "alta") return dur >= 75 ? "critica" : "alta";
  if (dur <= 20) return "baja";
  if (dur >= 75) return "critica";
  if (dur >= 45) return "alta";
  return "media";
}

function renderModalSubtasks(task) {
  const sec = $("modalSubsSection");
  if (!task) {
    sec.style.display = "none";
    return;
  }
  sec.style.display = "block";
  const subs = state.tareas
    .filter((s) => s.parent_id === task.id && s.estado !== "archivada")
    .sort((a, b) => (a.orden || 100) - (b.orden || 100));
  const archSubs = state.archived.filter((s) => s.parent_id === task.id);
  const doneSubs = subs.filter((s) => s.estado === "completada").length;
  const pct = subs.length ? Math.round((doneSubs * 100) / subs.length) : 0;
  const pendingMin = subs
    .filter((s) => s.estado !== "completada")
    .reduce((acc, s) => acc + Math.max(5, Number(s.duracion_est_min || 30)), 0);
  const progEl = $("modalSubsProg");
  if (progEl) {
    progEl.textContent = subs.length
      ? `${pct}% (${doneSubs}/${subs.length}) · ${formatMinutes(pendingMin)} rest.`
      : "0%";
  }

  const subsHtml = subs.length
    ? subs.map((s, idx) => {
        const compKey = inferSubtaskComplexityKey(s);
        const estMin = Math.max(5, Number(s.duracion_est_min || COMPLEXITY_PRESETS[compKey].minutes));
        return `
        <div class="modal-sub-item ${s.estado === "completada" ? "done" : ""}" data-subid="${s.id}">
          <div class="modal-sub-top">
            <input type="checkbox" class="circle-chk sm js-modal-sub-chk" ${s.estado === "completada" ? "checked" : ""} aria-label="Completar ${esc(s.titulo)}">
            <input type="text" class="modal-sub-title-input js-modal-sub-title" value="${esc(s.titulo)}" maxlength="200" aria-label="Título de subtarea">
            <div class="modal-sub-actions">
              <select class="sub-prio-sel js-modal-sub-prio p${s.prioridad_manual || 3}" title="Prioridad" aria-label="Prioridad">
                ${[1, 2, 3, 4].map((p) => `<option value="${p}" ${(s.prioridad_manual || 3) === p ? "selected" : ""}>P${p}</option>`).join("")}
              </select>
              <button type="button" class="btn-sub-act js-modal-sub-star ${s.es_destacada ? "on" : ""}" title="${s.es_destacada ? "Quitar destacada" : "Destacar"}" aria-label="Destacar">${s.es_destacada ? "★" : "☆"}</button>
              <button type="button" class="btn-sub-act js-modal-sub-up" ${idx === 0 ? "disabled" : ""} title="Subir" aria-label="Subir subtarea">↑</button>
              <button type="button" class="btn-sub-act js-modal-sub-down" ${idx === subs.length - 1 ? "disabled" : ""} title="Bajar" aria-label="Bajar subtarea">↓</button>
              <button type="button" class="btn-sub-act danger js-modal-sub-arch" title="Archivar subtarea" aria-label="Archivar subtarea">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path></svg>
              </button>
            </div>
          </div>
          <div class="modal-sub-meta">
            <label class="sub-meta-field" title="Fecha recordatorio">
              <span class="sub-meta-lbl">${ICONS.calendar}</span>
              <input type="date" class="sub-meta-input js-modal-sub-date" value="${esc(s.fecha_recordatorio || "")}">
            </label>
            <label class="sub-meta-field" title="Hora recordatorio">
              <span class="sub-meta-lbl">${ICONS.clock}</span>
              <input type="time" class="sub-meta-input js-modal-sub-time" value="${esc(s.hora_recordatorio ? String(s.hora_recordatorio).slice(0, 5) : "")}">
            </label>
            <select class="sub-meta-input js-modal-sub-complexity" title="Complejidad y pronóstico de demora" aria-label="Complejidad">
              ${Object.entries(COMPLEXITY_PRESETS).map(([k, cfg]) => `<option value="${k}" ${compKey === k ? "selected" : ""}>${esc(cfg.label)}</option>`).join("")}
            </select>
            <label class="sub-meta-field" title="Minutos estimados ajustables">
              <span class="sub-meta-lbl">${ICONS.clock}</span>
              <input type="number" min="5" step="5" class="sub-meta-input sub-dur js-modal-sub-dur" value="${estMin}">
              <span class="sub-meta-lbl">m</span>
            </label>
            <span class="sub-forecast-badge" title="Pronóstico de demora">Demora est.: ${esc(formatMinutes(estMin))}</span>
          </div>
        </div>
      `;
      }).join("")
    : `<div style="font-size:12px;color:var(--txt-dim)">Sin subtareas aún.</div>`;

  const archHtml = archSubs.length
    ? `<div class="modal-sub-arch-box">
        <div class="modal-sub-arch-head">${ICONS.archive}<span>Subtareas archivadas (${archSubs.length})</span></div>
        ${archSubs.map((s) => `
          <div class="modal-sub-arch-row" data-subid="${s.id}">
            <span class="modal-sub-arch-title">${esc(s.titulo)}</span>
            <button type="button" class="btn-restore sm js-modal-sub-restore" data-id="${s.id}">↩ Restaurar</button>
          </div>
        `).join("")}
      </div>`
    : "";

  $("modalSubsList").innerHTML = subsHtml + archHtml;

  const refreshModal = () => {
    const refreshed = state.tareas.find((t) => t.id === task.id);
    if (refreshed) {
      state.editingTask = refreshed;
      renderModalSubtasks(refreshed);
    }
  };

  $("modalSubsList").querySelectorAll(".js-modal-sub-chk").forEach((chk) => {
    chk.addEventListener("change", async () => {
      const subId = chk.closest(".modal-sub-item").dataset.subid;
      const sub = state.tareas.find((s) => s.id === subId);
      if (!sub) return;
      const nextEstado = sub.estado === "completada" ? "pendiente" : "completada";
      await syncSubtaskLocalAndRemote(
        task.id,
        subId,
        (s) => { s.estado = nextEstado; s.completada_at = nextEstado === "completada" ? new Date().toISOString() : null; },
        () => toggleCompleteTask(sub)
      );
      refreshModal();
    });
  });

  $("modalSubsList").querySelectorAll(".js-modal-sub-title").forEach((inp) => {
    const commitTitle = async () => {
      const subId = inp.closest(".modal-sub-item").dataset.subid;
      const sub = state.tareas.find((s) => s.id === subId);
      const nextTitle = inp.value.trim();
      if (!sub || !nextTitle || nextTitle === sub.titulo) {
        if (sub && !nextTitle) inp.value = sub.titulo;
        return;
      }
      await syncSubtaskLocalAndRemote(
        task.id,
        subId,
        (s) => { s.titulo = nextTitle; },
        () => updateTask(subId, { titulo: nextTitle }),
        "Subtarea guardada"
      );
      refreshModal();
    };
    inp.addEventListener("blur", commitTitle);
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        inp.blur();
      }
    });
  });

  $("modalSubsList").querySelectorAll(".js-modal-sub-prio").forEach((sel) => {
    sel.addEventListener("change", async () => {
      const subId = sel.closest(".modal-sub-item").dataset.subid;
      const nextPrio = Number(sel.value || 3);
      await syncSubtaskLocalAndRemote(
        task.id,
        subId,
        (s) => { s.prioridad_manual = nextPrio; },
        () => updateTask(subId, { prioridad_manual: nextPrio }),
        `Prioridad P${nextPrio}`
      );
      refreshModal();
    });
  });

  $("modalSubsList").querySelectorAll(".js-modal-sub-date").forEach((inp) => {
    inp.addEventListener("change", async () => {
      const subId = inp.closest(".modal-sub-item").dataset.subid;
      const val = inp.value || null;
      await syncSubtaskLocalAndRemote(
        task.id,
        subId,
        (s) => { s.fecha_recordatorio = val; },
        () => updateTask(subId, { fecha_recordatorio: val }),
        "Fecha de subtarea guardada"
      );
      refreshModal();
    });
  });

  $("modalSubsList").querySelectorAll(".js-modal-sub-time").forEach((inp) => {
    inp.addEventListener("change", async () => {
      const subId = inp.closest(".modal-sub-item").dataset.subid;
      const val = inp.value || null;
      await syncSubtaskLocalAndRemote(
        task.id,
        subId,
        (s) => { s.hora_recordatorio = val; },
        () => updateTask(subId, { hora_recordatorio: val }),
        "Hora de subtarea guardada"
      );
      refreshModal();
    });
  });

  $("modalSubsList").querySelectorAll(".js-modal-sub-dur").forEach((inp) => {
    inp.addEventListener("change", async () => {
      const subId = inp.closest(".modal-sub-item").dataset.subid;
      const val = Math.max(5, Number(inp.value) || 30);
      inp.value = String(val);
      await syncSubtaskLocalAndRemote(
        task.id,
        subId,
        (s) => { s.duracion_est_min = val; },
        () => updateTask(subId, { duracion_est_min: val }),
        "Duración actualizada"
      );
      refreshModal();
    });
  });

  $("modalSubsList").querySelectorAll(".js-modal-sub-complexity").forEach((sel) => {
    sel.addEventListener("change", async () => {
      const item = sel.closest(".modal-sub-item");
      const subId = item.dataset.subid;
      const preset = COMPLEXITY_PRESETS[sel.value] || COMPLEXITY_PRESETS.media;
      const durInp = item.querySelector(".js-modal-sub-dur");
      if (durInp) durInp.value = String(preset.minutes);
      await syncSubtaskLocalAndRemote(
        task.id,
        subId,
        (s) => {
          s.carga_cognitiva = preset.carga;
          s.duracion_est_min = preset.minutes;
        },
        () => updateTask(subId, { carga_cognitiva: preset.carga, duracion_est_min: preset.minutes }),
        `Complejidad: ${preset.label}`
      );
      refreshModal();
    });
  });

  $("modalSubsList").querySelectorAll(".js-modal-sub-restore").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await handleRestoreArchived(btn.dataset.id);
      refreshModal();
    });
  });

  $("modalSubsList").querySelectorAll(".js-modal-sub-star").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const subId = btn.closest(".modal-sub-item").dataset.subid;
      const sub = state.tareas.find((s) => s.id === subId);
      if (!sub) return;
      const nextStar = !sub.es_destacada;
      await syncSubtaskLocalAndRemote(
        task.id,
        subId,
        (s) => { s.es_destacada = nextStar; },
        () => updateTask(subId, { es_destacada: nextStar })
      );
      refreshModal();
    });
  });

  const swapSubOrder = async (subId, delta) => {
    const idx = subs.findIndex((s) => s.id === subId);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= subs.length) return;
    const a = subs[idx];
    const b = subs[targetIdx];
    const ordA = Number(a.orden || (idx + 1) * 100);
    const ordB = Number(b.orden || (targetIdx + 1) * 100);
    const newOrdA = ordA === ordB ? (targetIdx + 1) * 100 : ordB;
    const newOrdB = ordA === ordB ? (idx + 1) * 100 : ordA;
    a.orden = newOrdA;
    b.orden = newOrdB;
    writeOfflineCache(state.listas, state.tareas, state.archived);
    try {
      await Promise.all([
        updateTask(a.id, { orden: newOrdA }),
        updateTask(b.id, { orden: newOrdB })
      ]);
      if (navigator.onLine) await refreshData();
      else renderApp();
      refreshModal();
    } catch (err) { toast(err.message); }
  };

  $("modalSubsList").querySelectorAll(".js-modal-sub-up").forEach((btn) => {
    btn.addEventListener("click", () => swapSubOrder(btn.closest(".modal-sub-item").dataset.subid, -1));
  });
  $("modalSubsList").querySelectorAll(".js-modal-sub-down").forEach((btn) => {
    btn.addEventListener("click", () => swapSubOrder(btn.closest(".modal-sub-item").dataset.subid, 1));
  });

  $("modalSubsList").querySelectorAll(".js-modal-sub-arch").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const subId = btn.closest(".modal-sub-item").dataset.subid;
      const subObj = state.tareas.find((t) => t.id === subId);
      if (subObj) {
        state.tareas = state.tareas.filter((t) => t.id !== subId);
        if (!state.archived.some((a) => a.id === subId)) state.archived.unshift({ ...subObj, estado: "archivada" });
        recalcLocalParentProgress(state.tareas, task.id);
        writeOfflineCache(state.listas, state.tareas, state.archived);
      }
      try {
        await archiveTask(subId);
        await syncParentProgressRemote(task.id);
        if (navigator.onLine) await refreshData();
        else renderApp();
        toast("Subtarea archivada");
      } catch (err) {
        toast(err.message);
      }
      refreshModal();
    });
  });
}

function openTaskModal(task = null) {
  state.editingTask = task;
  const isNew = !task;
  $("modalTitle").textContent = isNew ? "Nueva tarea" : "Detalles de la tarea";
  $("fTitulo").value = task?.titulo || "";
  $("fNotas").value = task?.notas || "";

  const defaultLista = (state.activeTab !== "hoy" && state.activeTab !== "archivados")
    ? state.activeTab
    : (state.listas.find((l) => l.slug === "pendientes")?.id || state.listas[0]?.id || "");
  $("fLista").innerHTML = state.listas.map((l) => `<option value="${l.id}">${esc(l.nombre)}</option>`).join("");
  $("fLista").value = task?.lista_id || defaultLista;

  $("fPrio").value = String(task?.prioridad_manual || 3);
  $("fDestacada").checked = Boolean(task ? task.es_destacada : state.activeTab === "hoy");
  $("fFechaRec").value = task?.fecha_recordatorio || (state.activeTab === "hoy" && isNew ? todayISO() : "");
  $("fHoraRec").value = task?.hora_recordatorio ? String(task.hora_recordatorio).slice(0, 5) : "";
  $("fFechaLim").value = task?.fecha_limite
    ? (() => {
        const p = getBogotaParts(new Date(task.fecha_limite));
        return `${p.iso}T${p.hhmm}`;
      })()
    : "";

  const rec = task?.recurrencia;
  $("fDaysRow").querySelectorAll(".day-chip").forEach((b) => b.classList.remove("on"));
  $("fHoraMarVie").value = "06:20";
  $("fHoraSabLun").value = "08:10";
  if (!rec) {
    $("fRecTipo").value = "none";
  } else if (rec.tipo === "semanal_horarios") {
    const h = rec.horarios || {};
    const isTwoBlock = h.mar && h.mar === h.mie && h.mar === h.jue && h.mar === h.vie && h.sab && h.sab === h.dom && h.sab === h.lun;
    if (isTwoBlock) {
      $("fRecTipo").value = "rutina_dif";
      $("fHoraMarVie").value = h.mar;
      $("fHoraSabLun").value = h.sab;
    } else {
      $("fRecTipo").value = "semanal_custom";
      $("fDaysRow").querySelectorAll(".day-chip").forEach((b) => {
        if (rec.horarios?.[b.dataset.day]) b.classList.add("on");
      });
    }
  } else {
    $("fRecTipo").value = rec.tipo;
  }
  syncCustomDaysVisibility();

  $("fArea").innerHTML = AREAS_MARCO.filter((a) => a !== "Todas").map((a) => `<option value="${a}">${a}</option>`).join("");
  $("fArea").value = task?.area_marco || "General";
  $("fCarga").value = task?.carga_cognitiva || "media";
  $("fDuracion").value = task?.duracion_est_min || 30;

  $("btnArchiveTask").style.display = isNew ? "none" : "inline-flex";
  renderModalSubtasks(task);
  $("taskModal").classList.add("open");
}

function renderMarcoControls() {
  $("mArea").innerHTML = AREAS_MARCO.map((a) => `<option value="${a}">${a}</option>`).join("");
  $("mArea").value = state.marco.area;
  $("mEstado").innerHTML = ESTADOS_EMOCIONALES.map((e) => `<option value="${e}">${e}</option>`).join("");
  $("mEstado").value = state.marco.estado;
  $("mTiempo").innerHTML = BLOQUES_TIEMPO.map((b) => `<option value="${b.maxMin ?? ""}">${b.label}</option>`).join("");
  $("mTiempo").value = state.marco.maxMin ? String(state.marco.maxMin) : "";
}

function updateAccountMenu() {
  const cnt = state.archived.length;
  const badge = $("accountArchBadge");
  if (badge) {
    badge.textContent = String(cnt);
    badge.style.display = cnt > 0 ? "inline-block" : "none";
  }
  const cntEl = $("accountArchCount");
  if (cntEl) cntEl.textContent = String(cnt);
  $("btnAccount")?.classList.toggle("active", state.activeTab === "archivados");
}

function renderApp() {
  updateNetworkPill(false);
  updateAccountMenu();
  renderTabs();
  renderMarcoControls();
  renderTasks();
  scheduleTodayReminders(state.tareas);
}

function stopDecisionTimer() {
  if (state.decision.timerId) {
    clearInterval(state.decision.timerId);
    state.decision.timerId = null;
  }
  state.decision.timerRunning = false;
}

function formatTimerClock(totalSec) {
  const s = Math.max(0, Math.floor(totalSec));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function closeDecisionModal() {
  stopDecisionTimer();
  state.decision.taskId = null;
  $("decisionModal")?.classList.remove("open");
}

function openDecisionModal(task) {
  if (!task) return;
  stopDecisionTimer();
  state.decision.taskId = task.id;
  const subs = state.tareas.filter((s) => s.parent_id === task.id && s.estado !== "archivada");
  const listObj = state.listas.find((l) => l.id === task.lista_id) || null;
  const ev = evaluateTaskDecision(task, {
    estado: state.marco.estado === "Todos" ? "Estable" : state.marco.estado,
    maxMin: state.marco.maxMin,
    presupuesto: state.decision.presupuesto
  }, subs, listObj);
  state.decision.timerTotalSec = ev.timerMin * 60;
  state.decision.timerSec = ev.timerMin * 60;
  renderDecisionModal();
  $("decisionModal")?.classList.add("open");
}

function renderDecisionModal() {
  const body = $("decisionModalBody");
  if (!body || !state.decision.taskId) return;
  const task = state.tareas.find((t) => t.id === state.decision.taskId);
  if (!task) {
    closeDecisionModal();
    return;
  }
  const subs = state.tareas.filter((s) => s.parent_id === task.id && s.estado !== "archivada");
  const listObj = state.listas.find((l) => l.id === task.lista_id) || null;
  const currentEmo = state.marco.estado === "Todos" ? "Estable" : state.marco.estado;
  const ev = evaluateTaskDecision(task, {
    estado: currentEmo,
    maxMin: state.marco.maxMin,
    presupuesto: state.decision.presupuesto
  }, subs, listObj);

  const emos = ESTADOS_EMOCIONALES.filter((e) => e !== "Todos");
  const showBudget = ["amigos_social", "habito_ocio"].includes(ev.category);

  body.innerHTML = `
    <div class="dec-task-head">
      <div class="dec-task-meta">
        <span class="pill-chip area-tag">${esc(ev.categoryLabel)}</span>
        <span class="pill-chip dur-tag">${ICONS.clock}<span>${esc(formatMinutes(ev.duracionMin))}</span></span>
        <span class="pill-chip">Carga: ${esc(ev.carga)}</span>
        ${ev.pendingSubCount ? `<span class="pill-chip">${ev.pendingSubCount} subtareas pend.</span>` : ""}
      </div>
      <div class="dec-task-title">${esc(task.titulo)}</div>
    </div>

    <div class="dec-section">
      <div class="field-lbl">Estado emocional actual (ajusta el veredicto en vivo)</div>
      <div class="dec-emo-row">
        ${emos.map((e) => `<button type="button" class="dec-chip ${currentEmo === e ? "active" : ""}" data-dec-emo="${esc(e)}">${esc(e)}</button>`).join("")}
      </div>
    </div>

    ${showBudget ? `
      <div class="dec-section">
        <div class="field-lbl">Presupuesto Cali</div>
        <div class="dec-emo-row">
          ${PRESUPUESTOS_CALI.map((b) => `<button type="button" class="dec-chip ${state.decision.presupuesto === b.id ? "active" : ""}" data-dec-budget="${esc(b.id)}">${esc(b.label)}</button>`).join("")}
        </div>
      </div>
    ` : ""}

    ${ev.regulation ? `
      <div class="dec-reg-box">
        <div class="dec-reg-badge">${esc(ev.regulation.badge)}</div>
        <div class="dec-reg-guide">${esc(ev.regulation.guide)}</div>
      </div>
    ` : ""}

    <div class="dec-verdict-box">
      <div class="dec-verdict-badge">${esc(ev.verdictBadge)}</div>
      <div class="dec-verdict-title">${esc(ev.verdictTitle)}</div>
      <div class="dec-verdict-desc">${esc(ev.verdictDesc)}</div>
      <div class="dec-tools">
        ${ev.tools.map((tool) => `<span class="pill-chip">${esc(tool)}</span>`).join("")}
      </div>
      <ol class="dec-steps">
        ${ev.steps.map((st) => `<li>${esc(st)}</li>`).join("")}
      </ol>
    </div>

    <div class="dec-timer-box">
      <div>
        <div class="field-lbl" style="margin:0">Temporizador sugerido</div>
        <div id="decTimerClock" class="dec-timer-clock">${esc(formatTimerClock(state.decision.timerSec))}</div>
      </div>
      <div class="dec-timer-actions">
        <button type="button" class="btn-secondary sm" id="btnDecTimerToggle">${state.decision.timerRunning ? "Pausar" : "Iniciar"}</button>
        <button type="button" class="btn-ghost sm" id="btnDecTimerReset">Reiniciar (${ev.timerMin}m)</button>
      </div>
    </div>

    <div class="dec-route-line">Ruta: ${esc(ev.routeChain.join(" → "))}</div>

    <div class="modal-foot dec-foot">
      <button type="button" class="btn-secondary" id="btnDecComplete">✓ Completar tarea</button>
      <a class="btn-primary dec-mando-btn" href="${esc(ev.centroMandoUrl)}" target="_blank" rel="noopener noreferrer">${ICONS.play}<span>Abrir en Centro de Mando</span></a>
    </div>
  `;

  body.querySelectorAll("[data-dec-emo]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.marco.estado = btn.dataset.decEmo;
      renderMarcoControls();
      const nextEv = evaluateTaskDecision(task, {
        estado: state.marco.estado,
        maxMin: state.marco.maxMin,
        presupuesto: state.decision.presupuesto
      }, subs, listObj);
      stopDecisionTimer();
      state.decision.timerTotalSec = nextEv.timerMin * 60;
      state.decision.timerSec = nextEv.timerMin * 60;
      renderDecisionModal();
      renderTasks();
    });
  });

  body.querySelectorAll("[data-dec-budget]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.decision.presupuesto = btn.dataset.decBudget;
      renderDecisionModal();
    });
  });

  $("btnDecTimerToggle")?.addEventListener("click", () => {
    if (state.decision.timerRunning) {
      stopDecisionTimer();
      renderDecisionModal();
      return;
    }
    if (state.decision.timerSec <= 0) {
      state.decision.timerSec = ev.timerMin * 60;
    }
    state.decision.timerRunning = true;
    state.decision.timerId = setInterval(() => {
      state.decision.timerSec -= 1;
      const clk = $("decTimerClock");
      if (clk) clk.textContent = formatTimerClock(state.decision.timerSec);
      if (state.decision.timerSec <= 0) {
        stopDecisionTimer();
        toast("Tiempo del bloque completado");
        renderDecisionModal();
      }
    }, 1000);
    renderDecisionModal();
  });

  $("btnDecTimerReset")?.addEventListener("click", () => {
    stopDecisionTimer();
    state.decision.timerTotalSec = ev.timerMin * 60;
    state.decision.timerSec = ev.timerMin * 60;
    renderDecisionModal();
  });

  $("btnDecComplete")?.addEventListener("click", async () => {
    try {
      const res = await toggleCompleteTask(task);
      if (res?.ignored) return;
      closeDecisionModal();
      if (res?.recurrente) {
        toast(`Completada · Se restablece ${res.proxima_fecha}${res.proxima_hora ? ` ${String(res.proxima_hora).slice(0, 5)}` : ""}`);
      } else {
        toast("Tarea completada");
      }
      await refreshData();
    } catch (err) {
      toast(err.message);
    }
  });
}

async function init() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(() => {});
  }

  window.addEventListener("online", async () => { updateNetworkPill(true); await refreshData(); });
  window.addEventListener("offline", () => updateNetworkPill(false));
  document.addEventListener("click", () => {
    document.querySelectorAll(".task-menu-pop").forEach((m) => m.remove());
    $("accountMenu")?.classList.remove("open");
    $("btnAccount")?.setAttribute("aria-expanded", "false");
  });

  $("btnAccount")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const menu = $("accountMenu");
    if (!menu) return;
    const nextOpen = !menu.classList.contains("open");
    document.querySelectorAll(".task-menu-pop").forEach((m) => m.remove());
    menu.classList.toggle("open", nextOpen);
    $("btnAccount")?.setAttribute("aria-expanded", nextOpen ? "true" : "false");
  });

  $("accountMenu")?.addEventListener("click", (e) => e.stopPropagation());

  $("btnOpenArchived")?.addEventListener("click", () => {
    $("accountMenu")?.classList.remove("open");
    $("btnAccount")?.setAttribute("aria-expanded", "false");
    state.activeTab = "archivados";
    renderApp();
  });

  // Sincronización profunda desde Marco de Decisión (?area=...&estado=...&tiempo=...&carga=...)
  const params = new URLSearchParams(window.location.search);
  const qArea = params.get("area");
  const qEstado = params.get("estado");
  const qTiempo = params.get("tiempo");
  const qCarga = params.get("carga");
  if (qArea || qEstado || qTiempo || qCarga) {
    state.marco.enabled = true;
    if (qArea && AREAS_MARCO.includes(qArea)) state.marco.area = qArea;
    if (qEstado && ESTADOS_EMOCIONALES.includes(qEstado)) state.marco.estado = qEstado;
    if (qTiempo) state.marco.maxMin = Number(qTiempo) || null;
    if (qCarga && ["Todas", "baja", "media", "alta"].includes(qCarga)) state.marco.carga = qCarga;
    $("marcoBar").classList.add("open");
    $("btnMarco").classList.add("active");
    if ($("mCarga")) $("mCarga").value = state.marco.carga;
  }

  // Primer pintado instantáneo desde caché offline mientras sincroniza la nube
  const cached = readOfflineCache();
  if (cached) {
    state.listas = cached.listas || [];
    state.tareas = cached.tareas || [];
    state.archived = cached.archived || [];
    renderApp();
  }

  $("btnMarco").addEventListener("click", () => {
    state.marco.enabled = !state.marco.enabled;
    $("marcoBar").classList.toggle("open", state.marco.enabled);
    $("btnMarco").classList.toggle("active", state.marco.enabled);
    renderTasks();
  });

  $("btnMarcoExec")?.addEventListener("click", () => {
    state.marco.enabled = true;
    if (state.activeTab === "archivados") state.activeTab = "hoy";
    renderApp();
    const firstRow = $("taskList").querySelector(".task-row:not(.done)");
    if (firstRow) {
      firstRow.scrollIntoView({ behavior: "smooth", block: "center" });
      firstRow.classList.add("sug-pulse");
      setTimeout(() => firstRow.classList.remove("sug-pulse"), 1800);
      const targetTask = state.tareas.find((t) => t.id === firstRow.dataset.id);
      if (targetTask) {
        openDecisionModal(targetTask);
      } else {
        const tTitle = firstRow.querySelector(".task-title")?.textContent?.trim() || "Tarea";
        toast(`Ejecutando filtro: ${tTitle}`);
      }
    } else {
      toast("Sin tareas pendientes para esa combinación");
    }
  });

  $("btnMarcoReset")?.addEventListener("click", () => {
    state.marco.area = "Todas";
    state.marco.estado = "Todos";
    state.marco.maxMin = null;
    state.marco.carga = "Todas";
    renderMarcoControls();
    $("mCarga").value = "Todas";
    renderTasks();
    toast("Filtros limpiados");
  });

  $("mArea").addEventListener("change", (e) => { state.marco.area = e.target.value; renderTasks(); });
  $("mEstado").addEventListener("change", (e) => { state.marco.estado = e.target.value; renderTasks(); });
  $("mTiempo").addEventListener("change", (e) => { state.marco.maxMin = e.target.value ? Number(e.target.value) : null; renderTasks(); });
  $("mCarga").addEventListener("change", (e) => { state.marco.carga = e.target.value; renderTasks(); });

  $("quickForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = $("quickInput").value.trim();
    if (!title) return;
    const isHoy = state.activeTab === "hoy";
    const listaId = isHoy
      ? (state.listas.find((l) => l.slug === "pendientes")?.id || state.listas[0]?.id)
      : state.activeTab;
    if (!listaId) return;
    try {
      await createTask(state.userId, {
        lista_id: listaId,
        titulo: title,
        es_destacada: isHoy,
        fecha_recordatorio: isHoy ? todayISO() : null
      });
      $("quickInput").value = "";
      await refreshData();
    } catch (err) { toast(err.message); }
  });

  $("fabNewTask").addEventListener("click", () => openTaskModal(null));
  $("btnCloseModal").addEventListener("click", () => $("taskModal").classList.remove("open"));
  $("taskModal").addEventListener("click", (e) => {
    if (e.target === $("taskModal")) $("taskModal").classList.remove("open");
  });
  $("btnCloseDecisionModal")?.addEventListener("click", closeDecisionModal);
  $("decisionModal")?.addEventListener("click", (e) => {
    if (e.target === $("decisionModal")) closeDecisionModal();
  });

  $("fRecTipo").addEventListener("change", syncCustomDaysVisibility);
  $("fDaysRow").querySelectorAll(".day-chip").forEach((btn) => {
    btn.addEventListener("click", () => btn.classList.toggle("on"));
  });

  $("modalSubInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      $("btnModalAddSub").click();
    }
  });

  $("btnModalAddSub").addEventListener("click", async () => {
    if (!state.editingTask) return;
    const title = $("modalSubInput").value.trim();
    if (!title) return;
    const existingSubs = state.tareas.filter((s) => s.parent_id === state.editingTask.id);
    try {
      const created = await createTask(state.userId, {
        lista_id: state.editingTask.lista_id,
        parent_id: state.editingTask.id,
        titulo: title,
        orden: (existingSubs.length + 1) * 100,
        area_marco: state.editingTask.area_marco
      });
      if (created && created.id) {
        state.tareas.push(created);
        recalcLocalParentProgress(state.tareas, state.editingTask.id);
        writeOfflineCache(state.listas, state.tareas, state.archived);
        await syncParentProgressRemote(state.editingTask.id);
      }
      $("modalSubInput").value = "";
      await refreshData();
      const refreshed = state.tareas.find((t) => t.id === state.editingTask.id);
      if (refreshed) renderModalSubtasks(refreshed);
    } catch (err) { toast(err.message); }
  });

  $("taskForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const recTipo = $("fRecTipo").value;
    const hora = $("fHoraRec").value || "07:00";
    let recurrencia = null;
    if (recTipo === "rutina_dif") {
      recurrencia = buildPresetRutinaDiferenciada($("fHoraMarVie").value || "06:20", $("fHoraSabLun").value || "08:10");
    } else if (recTipo === "semanal_custom") {
      const horarios = {};
      $("fDaysRow").querySelectorAll(".day-chip.on").forEach((b) => {
        horarios[b.dataset.day] = hora;
      });
      if (Object.keys(horarios).length) {
        recurrencia = { tipo: "semanal_horarios", zona_horaria: "America/Bogota", horarios };
      }
    } else if (recTipo === "diaria") {
      recurrencia = { tipo: "diaria", hora };
    } else if (recTipo === "cada_n_dias") {
      recurrencia = { tipo: "cada_n_dias", intervalo: 3, hora };
    }

    const payload = {
      lista_id: $("fLista").value,
      titulo: $("fTitulo").value.trim(),
      notas: $("fNotas").value.trim(),
      prioridad_manual: Number($("fPrio").value),
      es_destacada: $("fDestacada").checked,
      fecha_recordatorio: $("fFechaRec").value || null,
      hora_recordatorio: $("fHoraRec").value || null,
      fecha_limite: $("fFechaLim").value ? new Date($("fFechaLim").value).toISOString() : null,
      recurrencia,
      area_marco: $("fArea").value,
      carga_cognitiva: $("fCarga").value,
      duracion_est_min: Number($("fDuracion").value || 30)
    };

    try {
      if (state.editingTask) {
        if (state.editingTask.lista_id !== payload.lista_id) {
          await moveTaskToList(state.editingTask.id, payload.lista_id);
        }
        await updateTask(state.editingTask.id, payload);
        toast("Tarea actualizada");
      } else {
        await createTask(state.userId, payload);
        toast("Tarea creada");
      }
      $("taskModal").classList.remove("open");
      await refreshData();
    } catch (err) { toast(err.message); }
  });

  $("btnArchiveTask").addEventListener("click", async () => {
    if (!state.editingTask) return;
    try {
      await archiveTask(state.editingTask.id);
      $("taskModal").classList.remove("open");
      toast("Tarea archivada");
      await refreshData();
    } catch (err) { toast(err.message); }
  });

  initNotifications({ onToast: toast, getTasks: () => state.tareas });
  await refreshData();
}

init();

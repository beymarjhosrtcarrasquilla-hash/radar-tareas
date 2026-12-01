import { OWNER_USER_ID } from "./supabase-client.js";
import {
  fetchAllData, ensureInitialLists, createList, createTask,
  updateTask, toggleCompleteTask, moveTaskToList, archiveTask, restoreTask,
  readOfflineCache, writeOfflineCache, recalcLocalParentProgress
} from "./tasks-service.js";
import { describeRecurrence, buildPresetRutinaDiferenciada } from "./recurrence.js";
import { AREAS_MARCO, ESTADOS_EMOCIONALES, BLOQUES_TIEMPO, matchesDecisionFilter } from "./decision-filter.js";
import {
  BLOCK_DEFINITIONS, analyzeTimeAndRisks, sortTasksInBlock,
  buildSuggestion, computeRemainingMinutes
} from "./prediction-engine.js";
import { initNotifications, scheduleTodayReminders } from "./notifications.js";

const state = {
  userId: OWNER_USER_ID,
  listas: [],
  tareas: [],
  archived: [],
  activeTab: "hoy", // "hoy" | "archivados" | list.id
  addingSubFor: new Set(),
  collapsedParents: new Set(),
  showDone: false,
  marco: { enabled: false, area: "Todas", estado: "Todos", maxMin: null, carga: "Todas" },
  editingTask: null,
  editingSubId: null
};

const $ = (id) => document.getElementById(id);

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
  const d = new Date();
  const off = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - off).toISOString().slice(0, 10);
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

function isHoyOrDestacada(t) {
  if (t.parent_id) return false;
  if (t.es_destacada) return true;
  const hoy = todayISO();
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
  const hoyCount = state.tareas.filter((t) => !t.parent_id && t.estado !== "completada" && isHoyOrDestacada(t)).length;
  const listCounts = new Map();
  for (const t of state.tareas) {
    if (!t.parent_id && t.estado !== "completada") {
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
    <button type="button" class="tab ${state.activeTab === "archivados" ? "active" : ""}" data-tab="archivados" title="Tareas y subtareas archivadas">
      <span>Archivados</span>
      ${state.archived.length ? `<span class="tab-cnt">${state.archived.length}</span>` : ""}
    </button>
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

function renderTaskRow(task, subtasks, listById, analysis = null) {
  const isDone = task.estado === "completada";
  const hasSubs = subtasks.length > 0;
  const doneSubs = subtasks.filter((s) => s.estado === "completada").length;
  const pct = hasSubs ? Number(task.progreso_pct ?? Math.round((doneSubs * 100) / subtasks.length)) : (isDone ? 100 : 0);
  const isCollapsed = state.collapsedParents.has(task.id);
  const showSubBox = (hasSubs && !isCollapsed) || state.addingSubFor.has(task.id);
  const listObj = listById.get(task.lista_id);
  const recDesc = describeRecurrence(task.recurrencia);
  const remText = formatReminderPill(task.fecha_recordatorio, task.hora_recordatorio);
  const areaLbl = task.area_marco && task.area_marco !== "General" ? task.area_marco : "";
  const prioLbl = task.prioridad_manual && task.prioridad_manual <= 2 ? `P${task.prioridad_manual}` : "";
  const isAtRisk = !isDone && Boolean(analysis?.atRiskIds?.has(task.id));
  const riskReason = isAtRisk ? (analysis.riskReasons.get(task.id) || "Poco margen") : "";
  const remMin = !isDone ? computeRemainingMinutes(task) : 0;

  return `
    <div class="task-row ${isDone ? "done" : ""} ${isAtRisk ? "is-at-risk" : ""}" data-id="${task.id}">
      <div class="task-main-line">
        <input type="checkbox" class="circle-chk js-toggle" ${isDone ? "checked" : ""} aria-label="Completar ${esc(task.titulo)}">
        <div class="task-body js-edit">
          <div class="task-title">${prioLbl ? `<span class="prio-dot p${task.prioridad_manual}">${prioLbl}</span>` : ""}${esc(task.titulo)}</div>
          ${task.notas ? `<div class="task-notes">${esc(task.notas)}</div>` : ""}
          ${(isAtRisk || remText || recDesc || task.fecha_limite || areaLbl || (!isDone && remMin) || (state.activeTab === "hoy" && listObj)) ? `
            <div class="task-pills">
              ${isAtRisk ? `<span class="pill-chip due-over">⚠ ${esc(riskReason)}</span>` : ""}
              ${!isDone && remMin ? `<span class="pill-chip dur-tag">⏱ ${esc(formatMinutes(remMin))}</span>` : ""}
              ${remText ? `<span class="pill-chip time">${esc(remText)}</span>` : ""}
              ${recDesc ? `<span class="pill-chip">🔁 ${esc(recDesc)}</span>` : ""}
              ${deadlinePill(task.fecha_limite)}
              ${areaLbl ? `<span class="pill-chip area-tag">${esc(areaLbl)}</span>` : ""}
              ${state.activeTab === "hoy" && listObj ? `
                <span class="pill-chip list-tag">
                  <span class="list-dot" style="background:${esc(listObj.color || "#60A5FA")}"></span>
                  ${esc(listObj.nombre)}
                </span>
              ` : ""}
            </div>
          ` : ""}
          ${hasSubs ? `
            <div class="sub-progress">
              <button type="button" class="btn-sub-collapse js-sub-collapse" title="${isCollapsed ? "Expandir subtareas" : "Colapsar subtareas"}">${isCollapsed ? "▸" : "▾"}</button>
              <div class="sub-track"><div class="sub-fill" style="width:${pct}%"></div></div>
              <span class="sub-pct">${pct}% (${doneSubs}/${subtasks.length})</span>
            </div>
          ` : ""}
        </div>
        <div class="task-right">
          ${!isDone ? `<a class="btn-exec-map js-exec-map" href="https://beymarjhosrtcarrasquilla-hash.github.io/radar-centro-mando/?exec_area=${encodeURIComponent(task.area_marco || "General")}&exec_title=${encodeURIComponent(task.titulo)}&exec_task=${encodeURIComponent(task.id)}" target="_blank" rel="noopener noreferrer" title="Trazar ruta y ejecutar en Centro de Mando">▶ Ejecutar</a>` : ""}
          ${!isDone ? `<button type="button" class="btn-sub-inline js-add-sub" title="Agregar subtarea">+ Sub</button>` : ""}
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
          ${subtasks.map((s) => {
            const isSubEditing = state.editingSubId === s.id;
            const subPrio = s.prioridad_manual && s.prioridad_manual <= 2 ? `<span class="prio-dot p${s.prioridad_manual}">P${s.prioridad_manual}</span>` : "";
            const subRem = formatReminderPill(s.fecha_recordatorio, s.hora_recordatorio);
            return `
            <div class="sub-row ${s.estado === "completada" ? "done" : ""} ${isSubEditing ? "editing" : ""}" data-subid="${s.id}">
              <input type="checkbox" class="circle-chk sm js-sub-toggle" ${s.estado === "completada" ? "checked" : ""} aria-label="Completar subtarea ${esc(s.titulo)}">
              ${isSubEditing ? `
                <form class="sub-edit-form js-sub-edit-form">
                  <input type="text" class="sub-edit-input" value="${esc(s.titulo)}" maxlength="200" required aria-label="Editar título de subtarea">
                  <button type="submit" class="btn-sub-act ok" title="Guardar">✓</button>
                  <button type="button" class="btn-sub-act js-sub-edit-cancel" title="Cancelar">✕</button>
                </form>
              ` : `
                <span class="sub-title js-sub-edit" title="Tocar para editar">${subPrio}${esc(s.titulo)}${subRem ? ` <span class="sub-rem-tag">${esc(subRem)}</span>` : ""}</span>
                <div class="sub-actions">
                  <button type="button" class="btn-sub-act js-sub-star ${s.es_destacada ? "on" : ""}" title="${s.es_destacada ? "Quitar destacada" : "Destacar subtarea"}" aria-label="Destacar subtarea">${s.es_destacada ? "★" : "☆"}</button>
                  <button type="button" class="btn-sub-act js-sub-edit" title="Editar subtarea" aria-label="Editar subtarea">
                    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"></path></svg>
                  </button>
                  <button type="button" class="btn-sub-act danger js-sub-arch" title="Archivar subtarea" aria-label="Archivar subtarea">
                    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path></svg>
                  </button>
                </div>
              `}
            </div>`;
          }).join("")}
          ${state.addingSubFor.has(task.id) ? `
            <form class="sub-inline-form js-sub-form">
              <input type="text" placeholder="Nueva subtarea..." required maxlength="200" autofocus>
              <button type="submit">Agregar</button>
            </form>
          ` : ""}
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
      <button type="button" class="btn-sug js-sug-go" data-id="${t.id}">▶ Ir</button>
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
    $("activeListTitle").textContent = "🗄 Archivados";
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

  let roots = state.tareas.filter((t) => !t.parent_id);
  if (state.activeTab === "hoy") {
    roots = roots.filter(isHoyOrDestacada).sort(sortHoy);
    $("activeListTitle").textContent = "★ Destacadas";
  } else {
    const activeList = listById.get(state.activeTab);
    roots = roots.filter((t) => t.lista_id === state.activeTab);
    $("activeListTitle").textContent = activeList ? activeList.nombre : "Tareas";
  }

  roots = roots.filter((t) => matchesDecisionFilter(t, state.marco));

  const pending = roots.filter((t) => t.estado !== "completada");
  const completed = roots.filter((t) => t.estado === "completada");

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
      const blockMin = inBlock.reduce((acc, t) => acc + computeRemainingMinutes(t), 0);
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

  if (completed.length) {
    html += `
      <button type="button" class="done-accordion-btn" id="btnToggleDone">
        <span>${state.showDone ? "▾" : "▸"} Completadas (${completed.length})</span>
      </button>
    `;
    if (state.showDone) {
      html += completed.map((t) => renderTaskRow(t, subsByParent.get(t.id) || [], listById, analysis)).join("");
    }
  }

  $("taskList").innerHTML = html;
  bindTaskEvents();
}

async function syncSubtaskLocalAndRemote(parentId, subId, localUpdater, remoteCall, toastMsg = "") {
  const sub = state.tareas.find((s) => s.id === subId);
  if (!sub) return;
  localUpdater(sub);
  recalcLocalParentProgress(state.tareas, parentId);
  writeOfflineCache(state.listas, state.tareas, state.archived);
  try {
    await remoteCall();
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
        const res = await toggleCompleteTask(task);
        if (res?.recurrente) toast(`Reprogramada para ${res.proxima_fecha}${res.proxima_hora ? ` ${String(res.proxima_hora).slice(0, 5)}` : ""}`);
        await refreshData();
      } catch (e) { toast(e.message); }
    });

    row.querySelector(".js-exec-map")?.addEventListener("click", (e) => {
      e.stopPropagation();
    });

    row.querySelector(".js-star")?.addEventListener("click", async (e) => {
      e.stopPropagation();
      try {
        await updateTask(id, { es_destacada: !task.es_destacada });
        await refreshData();
      } catch (e2) { toast(e2.message); }
    });

    row.querySelector(".js-add-sub")?.addEventListener("click", (e) => {
      e.stopPropagation();
      if (state.addingSubFor.has(id)) state.addingSubFor.delete(id);
      else state.addingSubFor.add(id);
      state.collapsedParents.delete(id);
      renderTasks();
      const inp = $("taskList").querySelector(`.task-row[data-id="${id}"] .js-sub-form input`);
      inp?.focus();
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
        <button type="button" class="tm-item js-tm-edit">✎ Editar detalles</button>
        <div class="tm-sep"></div>
        <div class="tm-lbl">Prioridad</div>
        <div class="tm-prio-row">
          ${[1, 2, 3, 4].map((p) => `<button type="button" class="tm-prio ${task.prioridad_manual === p ? "on" : ""}" data-p="${p}">P${p}</button>`).join("")}
        </div>
        ${listOpts ? `<div class="tm-sep"></div><div class="tm-lbl">Mover a</div>${listOpts}` : ""}
        <div class="tm-sep"></div>
        <button type="button" class="tm-item danger js-tm-arch">🗑 Archivar</button>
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
          toast("🎉 Proyecto completado al 100%");
        }
      });
    });

    row.querySelectorAll(".js-sub-edit").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        const subId = el.closest(".sub-row").dataset.subid;
        state.editingSubId = subId;
        renderTasks();
        const inp = $("taskList").querySelector(`.sub-row[data-subid="${subId}"] .sub-edit-input`);
        if (inp) {
          inp.focus();
          inp.setSelectionRange(inp.value.length, inp.value.length);
        }
      });
    });

    row.querySelectorAll(".js-sub-edit-cancel").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        state.editingSubId = null;
        renderTasks();
      });
    });

    row.querySelectorAll(".js-sub-edit-form").forEach((form) => {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const subId = form.closest(".sub-row").dataset.subid;
        const nextTitle = form.querySelector(".sub-edit-input").value.trim();
        if (!nextTitle) return;
        state.editingSubId = null;
        await syncSubtaskLocalAndRemote(
          id,
          subId,
          (s) => { s.titulo = nextTitle; },
          () => updateTask(subId, { titulo: nextTitle }),
          "Subtarea actualizada"
        );
      });
      form.querySelector(".sub-edit-input")?.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          state.editingSubId = null;
          renderTasks();
        }
      });
    });

    row.querySelectorAll(".js-sub-star").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const subId = btn.closest(".sub-row").dataset.subid;
        const sub = state.tareas.find((s) => s.id === subId);
        if (!sub) return;
        const nextStar = !sub.es_destacada;
        await syncSubtaskLocalAndRemote(
          id,
          subId,
          (s) => { s.es_destacada = nextStar; },
          () => updateTask(subId, { es_destacada: nextStar })
        );
      });
    });

    row.querySelectorAll(".js-sub-arch").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const subId = btn.closest(".sub-row").dataset.subid;
        const subObj = state.tareas.find((t) => t.id === subId);
        await syncSubtaskLocalAndRemote(
          id,
          subId,
          (s) => { s.estado = "archivada"; },
          () => archiveTask(subId),
          "Subtarea archivada"
        );
        if (subObj) {
          state.tareas = state.tareas.filter((t) => t.id !== subId);
          if (!state.archived.some((a) => a.id === subId)) state.archived.unshift({ ...subObj, estado: "archivada" });
          writeOfflineCache(state.listas, state.tareas, state.archived);
        }
      });
    });

    row.querySelector(".js-sub-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = e.target.querySelector("input");
      const title = input.value.trim();
      if (!title) return;
      const existingSubs = state.tareas.filter((s) => s.parent_id === id);
      const nextOrder = (existingSubs.length + 1) * 100;
      try {
        await createTask(state.userId, {
          lista_id: task.lista_id,
          parent_id: id,
          titulo: title,
          orden: nextOrder,
          area_marco: task.area_marco
        });
        state.addingSubFor.delete(id);
        await refreshData();
      } catch (err) { toast(err.message); }
    });
  });
}

function syncCustomDaysVisibility() {
  const tipo = $("fRecTipo").value;
  $("customDaysWrap").style.display = tipo === "semanal_custom" ? "block" : "none";
  $("rutinaDifWrap").style.display = tipo === "rutina_dif" ? "block" : "none";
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
  const progEl = $("modalSubsProg");
  if (progEl) progEl.textContent = subs.length ? `${pct}% (${doneSubs}/${subs.length})` : "0%";

  const subsHtml = subs.length
    ? subs.map((s, idx) => `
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
              <span class="sub-meta-lbl">📅</span>
              <input type="date" class="sub-meta-input js-modal-sub-date" value="${esc(s.fecha_recordatorio || "")}">
            </label>
            <label class="sub-meta-field" title="Hora recordatorio">
              <span class="sub-meta-lbl">⏰</span>
              <input type="time" class="sub-meta-input js-modal-sub-time" value="${esc(s.hora_recordatorio ? String(s.hora_recordatorio).slice(0, 5) : "")}">
            </label>
            <label class="sub-meta-field" title="Duración estimada (min)">
              <span class="sub-meta-lbl">⏱</span>
              <input type="number" min="5" step="5" class="sub-meta-input sub-dur js-modal-sub-dur" value="${Number(s.duracion_est_min || 30)}">
            </label>
            <select class="sub-meta-input js-modal-sub-carga" title="Carga cognitiva" aria-label="Carga cognitiva">
              <option value="baja" ${(s.carga_cognitiva || "media") === "baja" ? "selected" : ""}>Baja</option>
              <option value="media" ${(s.carga_cognitiva || "media") === "media" ? "selected" : ""}>Media</option>
              <option value="alta" ${(s.carga_cognitiva || "media") === "alta" ? "selected" : ""}>Alta</option>
            </select>
          </div>
        </div>
      `).join("")
    : `<div style="font-size:12px;color:var(--txt-dim)">Sin subtareas aún.</div>`;

  const archHtml = archSubs.length
    ? `<div class="modal-sub-arch-box">
        <div class="modal-sub-arch-head">🗄 Subtareas archivadas (${archSubs.length})</div>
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

  $("modalSubsList").querySelectorAll(".js-modal-sub-carga").forEach((sel) => {
    sel.addEventListener("change", async () => {
      const subId = sel.closest(".modal-sub-item").dataset.subid;
      const val = sel.value || "media";
      await syncSubtaskLocalAndRemote(
        task.id,
        subId,
        (s) => { s.carga_cognitiva = val; },
        () => updateTask(subId, { carga_cognitiva: val })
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
    writeOfflineCache(state.listas, state.tareas);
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
      await syncSubtaskLocalAndRemote(
        task.id,
        subId,
        (s) => { s.estado = "archivada"; },
        () => archiveTask(subId),
        "Subtarea archivada"
      );
      if (subObj) {
        state.tareas = state.tareas.filter((t) => t.id !== subId);
        if (!state.archived.some((a) => a.id === subId)) state.archived.unshift({ ...subObj, estado: "archivada" });
        writeOfflineCache(state.listas, state.tareas, state.archived);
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
  $("fFechaLim").value = task?.fecha_limite ? new Date(task.fecha_limite).toISOString().slice(0, 16) : "";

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

function renderApp() {
  updateNetworkPill(false);
  renderTabs();
  renderMarcoControls();
  renderTasks();
  scheduleTodayReminders(state.tareas);
}

async function init() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(() => {});
  }

  window.addEventListener("online", async () => { updateNetworkPill(true); await refreshData(); });
  window.addEventListener("offline", () => updateNetworkPill(false));
  document.addEventListener("click", () => {
    document.querySelectorAll(".task-menu-pop").forEach((m) => m.remove());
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
      const tTitle = firstRow.querySelector(".task-title")?.textContent?.trim() || "Tarea";
      toast(`▶ Ejecutando filtro: ${tTitle}`);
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

  $("btnNewTask").addEventListener("click", () => openTaskModal(null));
  $("btnCloseModal").addEventListener("click", () => $("taskModal").classList.remove("open"));
  $("taskModal").addEventListener("click", (e) => {
    if (e.target === $("taskModal")) $("taskModal").classList.remove("open");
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
      await createTask(state.userId, {
        lista_id: state.editingTask.lista_id,
        parent_id: state.editingTask.id,
        titulo: title,
        orden: (existingSubs.length + 1) * 100,
        area_marco: state.editingTask.area_marco
      });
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

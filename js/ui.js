import { getSessionUser, signInWithPassword, signOut, supabase } from "./supabase-client.js";
import {
  fetchAllData, ensureInitialLists, createList, createTask,
  updateTask, toggleCompleteTask, moveTaskToList, archiveTask, readOfflineCache
} from "./tasks-service.js";
import { describeRecurrence, buildPresetRutinaDiferenciada } from "./recurrence.js";
import { AREAS_MARCO, ESTADOS_EMOCIONALES, BLOQUES_TIEMPO, matchesDecisionFilter } from "./decision-filter.js";

const state = {
  user: null,
  listas: [],
  tareas: [],
  activeTab: "hoy", // "hoy" | list.id
  expandedParents: new Set(),
  showDone: false,
  marco: { enabled: false, area: "Todas", estado: "Todos", maxMin: null, carga: "Todas" },
  editingTask: null
};

const $ = (id) => document.getElementById(id);

function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.style.display = "block";
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.style.display = "none"; }, 2600);
}

function todayISO() {
  const d = new Date();
  const off = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - off).toISOString().slice(0, 10);
}

function deadlineBadge(fechaLimite) {
  if (!fechaLimite) return "";
  const due = new Date(fechaLimite);
  const diffHours = (due.getTime() - Date.now()) / 3600000;
  const label = due.toLocaleDateString("es-CO", { day: "2-digit", month: "short" });
  if (diffHours < 0) return `<span class="badge due-over">⏰ Vencida (${label})</span>`;
  if (diffHours <= 48) return `<span class="badge due-soon">⏰ Límite pronto (${label})</span>`;
  return `<span class="badge due-ok">⏰ Límite ${label}</span>`;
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

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
}

function updateNetworkPill() {
  const p = $("netPill");
  if (!p) return;
  if (navigator.onLine) {
    p.className = "pill ok";
    p.textContent = "● Online · Sync";
  } else {
    p.className = "pill off";
    p.textContent = "● Offline (Cola local)";
  }
}

async function refreshData() {
  try {
    const { listas, tareas } = await fetchAllData();
    if (!listas.length && state.user) {
      await ensureInitialLists();
      const again = await fetchAllData();
      state.listas = again.listas;
      state.tareas = again.tareas;
    } else {
      state.listas = listas;
      state.tareas = tareas;
    }
  } catch (err) {
    const cached = readOfflineCache();
    if (cached) {
      state.listas = cached.listas || [];
      state.tareas = cached.tareas || [];
      toast("Modo offline: mostrando caché local");
    } else {
      toast(`Error cargando datos: ${err.message}`);
    }
  }
  renderApp();
}

function renderTabs() {
  const hoyCount = state.tareas.filter((t) => t.estado !== "completada" && isHoyOrDestacada(t)).length;
  const listMap = new Map();
  for (const t of state.tareas) {
    if (!t.parent_id && t.estado !== "completada") {
      listMap.set(t.lista_id, (listMap.get(t.lista_id) || 0) + 1);
    }
  }

  let html = `
    <button class="tab hoy ${state.activeTab === "hoy" ? "active" : ""}" data-tab="hoy">
      ★ Destacadas / Hoy <span class="tab-cnt">${hoyCount}</span>
    </button>
  `;
  for (const l of state.listas) {
    const cnt = listMap.get(l.id) || 0;
    html += `
      <button class="tab ${state.activeTab === l.id ? "active" : ""}" data-tab="${l.id}">
        <span class="tab-dot" style="background:${esc(l.color)}"></span>
        ${esc(l.nombre)}
        <span class="tab-cnt">${cnt}</span>
      </button>
    `;
  }
  $("tabsWrap").innerHTML = html;
  $("tabsWrap").querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.dataset.tab;
      renderApp();
    });
  });
}

function renderSummary() {
  const roots = state.tareas.filter((t) => !t.parent_id);
  const active = roots.filter((t) => t.estado !== "completada");
  const hoyPend = active.filter(isHoyOrDestacada).length;
  const dest = active.filter((t) => t.es_destacada).length;
  const vencidas = active.filter((t) => t.fecha_limite && new Date(t.fecha_limite).getTime() < Date.now()).length;
  const proyectos = active.filter((t) => state.tareas.some((s) => s.parent_id === t.id)).length;

  $("summaryStrip").innerHTML = `
    <div class="stat-box"><div class="stat-val" style="color:var(--amb)">${hoyPend}</div><div class="stat-lbl">Hoy / Destacadas</div></div>
    <div class="stat-box"><div class="stat-val" style="color:var(--cy)">${dest}</div><div class="stat-lbl">★ Fijadas</div></div>
    <div class="stat-box"><div class="stat-val" style="color:var(--grn)">${proyectos}</div><div class="stat-lbl">Proyectos activos</div></div>
    <div class="stat-box"><div class="stat-val" style="color:${vencidas ? "var(--red)" : "var(--dim)"}">${vencidas}</div><div class="stat-lbl">Vencidas</div></div>
  `;
}

function renderTaskCard(task, subtasks, listById) {
  const isDone = task.estado === "completada";
  const hasSubs = subtasks.length > 0;
  const doneSubs = subtasks.filter((s) => s.estado === "completada").length;
  const pct = hasSubs ? Number(task.progreso_pct || 0) : (isDone ? 100 : 0);
  const expanded = state.expandedParents.has(task.id);
  const listObj = listById.get(task.lista_id);
  const recDesc = describeRecurrence(task.recurrencia);

  const prioLabel = task.prioridad_manual === 1 ? "P1 Crítica" : task.prioridad_manual === 2 ? "P2 Alta" : "";
  const remText = task.fecha_recordatorio
    ? `📅 ${task.fecha_recordatorio === todayISO() ? "Hoy" : task.fecha_recordatorio}${task.hora_recordatorio ? ` ${String(task.hora_recordatorio).slice(0, 5)}` : ""}`
    : "";

  return `
    <article class="task-card ${isDone ? "done" : ""} prio-${task.prioridad_manual || 3}" data-id="${task.id}">
      <div class="task-top">
        <input type="checkbox" class="chk js-toggle" ${isDone ? "checked" : ""} aria-label="Completar tarea">
        <div class="task-main">
          <div class="task-title-row">
            <span class="task-title">${esc(task.titulo)}</span>
            ${prioLabel ? `<span class="badge prio prio-${task.prioridad_manual}">${prioLabel}</span>` : ""}
            ${state.activeTab === "hoy" && listObj ? `<span class="badge"><span class="tab-dot" style="background:${esc(listObj.color)}"></span>${esc(listObj.nombre)}</span>` : ""}
          </div>
          ${task.notas ? `<div style="font-size:12px;color:var(--dim);margin-top:4px">${esc(task.notas)}</div>` : ""}
          <div class="task-meta">
            ${remText ? `<span class="badge rem">${esc(remText)}</span>` : ""}
            ${recDesc ? `<span class="badge rem">🔁 ${esc(recDesc)}</span>` : ""}
            ${deadlineBadge(task.fecha_limite)}
            <span class="badge marco">${esc(task.area_marco || "General")} · ${esc(task.carga_cognitiva || "media")} · ${task.duracion_est_min || 30}m</span>
          </div>
          ${hasSubs ? `
            <div class="progress-wrap">
              <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
              <span class="progress-txt">${doneSubs}/${subtasks.length} (${pct}%)</span>
            </div>
          ` : ""}
          <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
            <button type="button" class="sub-toggle js-expand">
              ${expanded ? "▾" : "▸"} ${hasSubs ? `Subtareas (${doneSubs}/${subtasks.length})` : "+ Añadir subtareas"}
            </button>
          </div>
          ${expanded ? `
            <div class="sub-list">
              ${subtasks.map((s) => `
                <label class="sub-item ${s.estado === "completada" ? "done" : ""}" data-subid="${s.id}">
                  <input type="checkbox" class="chk js-sub-toggle" ${s.estado === "completada" ? "checked" : ""}>
                  <span>${esc(s.titulo)}</span>
                </label>
              `).join("")}
              <form class="sub-add js-sub-form">
                <input type="text" placeholder="Nueva subtarea..." required maxlength="200">
                <button type="submit" class="btn sm">+ Añadir</button>
              </form>
            </div>
          ` : ""}
        </div>
        <div class="task-actions">
          <button type="button" class="icon-btn star ${task.es_destacada ? "on" : ""} js-star" title="Destacar">${task.es_destacada ? "★" : "☆"}</button>
          <button type="button" class="icon-btn js-edit" title="Editar">✎</button>
        </div>
      </div>
    </article>
  `;
}

function renderTasks() {
  const listById = new Map(state.listas.map((l) => [l.id, l]));
  const subsByParent = new Map();
  for (const t of state.tareas) {
    if (t.parent_id) {
      if (!subsByParent.has(t.parent_id)) subsByParent.set(t.parent_id, []);
      subsByParent.get(t.parent_id).push(t);
    }
  }

  let roots = state.tareas.filter((t) => !t.parent_id);
  if (state.activeTab === "hoy") {
    roots = roots.filter(isHoyOrDestacada).sort(sortHoy);
  } else {
    roots = roots.filter((t) => t.lista_id === state.activeTab);
  }

  roots = roots.filter((t) => matchesDecisionFilter(t, state.marco));

  const pending = roots.filter((t) => t.estado !== "completada");
  const completed = roots.filter((t) => t.estado === "completada");

  let html = "";
  if (!pending.length) {
    html += `<div class="empty-box">No hay tareas pendientes en esta vista con los filtros actuales.</div>`;
  } else {
    html += pending.map((t) => renderTaskCard(t, subsByParent.get(t.id) || [], listById)).join("");
  }

  if (completed.length) {
    html += `
      <div class="section-hdr">
        <span>Completadas (${completed.length})</span>
        <button type="button" class="btn sm" id="btnToggleDone">${state.showDone ? "Ocultar" : "Mostrar"}</button>
      </div>
    `;
    if (state.showDone) {
      html += completed.map((t) => renderTaskCard(t, subsByParent.get(t.id) || [], listById)).join("");
    }
  }

  $("taskList").innerHTML = html;
  bindTaskEvents();
}

function bindTaskEvents() {
  const toggleBtn = $("btnToggleDone");
  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      state.showDone = !state.showDone;
      renderTasks();
    });
  }

  $("taskList").querySelectorAll(".task-card").forEach((card) => {
    const id = card.dataset.id;
    const task = state.tareas.find((t) => t.id === id);
    if (!task) return;

    card.querySelector(".js-toggle")?.addEventListener("change", async () => {
      try {
        const res = await toggleCompleteTask(task);
        if (res?.recurrente) toast(`Reprogramada para ${res.proxima_fecha} ${res.proxima_hora || ""}`);
        await refreshData();
      } catch (e) { toast(e.message); }
    });

    card.querySelector(".js-star")?.addEventListener("click", async () => {
      try {
        await updateTask(id, { es_destacada: !task.es_destacada });
        await refreshData();
      } catch (e) { toast(e.message); }
    });

    card.querySelector(".js-expand")?.addEventListener("click", () => {
      if (state.expandedParents.has(id)) state.expandedParents.delete(id);
      else state.expandedParents.add(id);
      renderTasks();
    });

    card.querySelector(".js-edit")?.addEventListener("click", () => openTaskModal(task));

    card.querySelectorAll(".js-sub-toggle").forEach((chk) => {
      chk.addEventListener("change", async () => {
        const subId = chk.closest(".sub-item").dataset.subid;
        const sub = state.tareas.find((s) => s.id === subId);
        if (!sub) return;
        try {
          await toggleCompleteTask(sub);
          await refreshData();
        } catch (e) { toast(e.message); }
      });
    });

    card.querySelector(".js-sub-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = e.target.querySelector("input");
      const title = input.value.trim();
      if (!title || !state.user) return;
      const existingSubs = state.tareas.filter((s) => s.parent_id === id);
      const nextOrder = (existingSubs.length + 1) * 100;
      try {
        await createTask(state.user.id, {
          lista_id: task.lista_id,
          parent_id: id,
          titulo: title,
          orden: nextOrder,
          area_marco: task.area_marco
        });
        state.expandedParents.add(id);
        await refreshData();
      } catch (err) { toast(err.message); }
    });
  });
}

function openTaskModal(task = null) {
  state.editingTask = task;
  const isNew = !task;
  $("modalTitle").textContent = isNew ? "Nueva Tarea / Proyecto" : "Editar Tarea";
  $("fTitulo").value = task?.titulo || "";
  $("fNotas").value = task?.notas || "";

  const defaultLista = state.activeTab !== "hoy"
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
  if (!rec) $("fRecTipo").value = "none";
  else if (rec.tipo === "semanal_horarios") $("fRecTipo").value = "rutina_dif";
  else $("fRecTipo").value = rec.tipo;

  $("fArea").innerHTML = AREAS_MARCO.filter((a) => a !== "Todas").map((a) => `<option value="${a}">${a}</option>`).join("");
  $("fArea").value = task?.area_marco || "General";
  $("fCarga").value = task?.carga_cognitiva || "media";
  $("fDuracion").value = task?.duracion_est_min || 30;

  $("btnArchiveTask").style.display = isNew ? "none" : "inline-flex";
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
  const signedIn = Boolean(state.user);
  $("authView").style.display = signedIn ? "none" : "block";
  $("mainView").style.display = signedIn ? "block" : "none";
  if (!signedIn) return;

  updateNetworkPill();
  renderSummary();
  renderTabs();
  renderMarcoControls();
  renderTasks();
}

async function init() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(() => {});
  }

  window.addEventListener("online", async () => { updateNetworkPill(); await refreshData(); });
  window.addEventListener("offline", updateNetworkPill);

  $("authForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("authErr").textContent = "";
    try {
      state.user = await signInWithPassword($("authEmail").value.trim(), $("authPass").value);
      await refreshData();
    } catch (err) {
      $("authErr").textContent = err.message;
    }
  });

  $("btnSignOut").addEventListener("click", async () => {
    await signOut();
    state.user = null;
    renderApp();
  });

  $("btnMarco").addEventListener("click", () => {
    state.marco.enabled = !state.marco.enabled;
    $("marcoBar").classList.toggle("open", state.marco.enabled);
    $("btnMarco").classList.toggle("marco-on", state.marco.enabled);
    renderTasks();
  });

  $("mArea").addEventListener("change", (e) => { state.marco.area = e.target.value; renderTasks(); });
  $("mEstado").addEventListener("change", (e) => { state.marco.estado = e.target.value; renderTasks(); });
  $("mTiempo").addEventListener("change", (e) => { state.marco.maxMin = e.target.value ? Number(e.target.value) : null; renderTasks(); });
  $("mCarga").addEventListener("change", (e) => { state.marco.carga = e.target.value; renderTasks(); });

  $("quickForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = $("quickInput").value.trim();
    if (!title || !state.user) return;
    const isHoy = state.activeTab === "hoy";
    const listaId = isHoy
      ? (state.listas.find((l) => l.slug === "pendientes")?.id || state.listas[0]?.id)
      : state.activeTab;
    try {
      await createTask(state.user.id, {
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
  $("btnNewList").addEventListener("click", async () => {
    const nombre = prompt("Nombre de la nueva pestaña / lista:");
    if (!nombre || !nombre.trim() || !state.user) return;
    try {
      const l = await createList(state.user.id, { nombre });
      state.activeTab = l.id;
      await refreshData();
      toast(`Pestaña "${l.nombre}" creada`);
    } catch (err) { toast(err.message); }
  });

  $("btnCloseModal").addEventListener("click", () => $("taskModal").classList.remove("open"));
  $("taskForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.user) return;
    const recTipo = $("fRecTipo").value;
    let recurrencia = null;
    if (recTipo === "rutina_dif") recurrencia = buildPresetRutinaDiferenciada();
    else if (recTipo === "diaria") recurrencia = { tipo: "diaria", hora: $("fHoraRec").value || "07:00" };
    else if (recTipo === "cada_n_dias") recurrencia = { tipo: "cada_n_dias", intervalo: 3, hora: $("fHoraRec").value || "19:00" };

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
        await createTask(state.user.id, payload);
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

  try {
    state.user = await getSessionUser();
  } catch {
    state.user = null;
  }

  supabase.auth.onAuthStateChange((_event, session) => {
    state.user = session?.user || null;
  });

  if (state.user) await refreshData();
  else renderApp();
}

init();

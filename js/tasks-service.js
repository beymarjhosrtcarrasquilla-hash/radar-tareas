import { supabase } from "./supabase-client.js";
import { getLocalTodayISO, isRecurringTask, isTaskScheduledForFutureCycle } from "./recurrence.js";

const CACHE_KEY = "radar_tareas_offline_cache_v1";
const QUEUE_KEY = "radar_tareas_offline_queue_v1";
const CYCLE_DONE_KEY = "radar_tareas_cycle_done_v1";

export function readCycleDoneMap() {
  try {
    const raw = localStorage.getItem(CYCLE_DONE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeCycleDoneMap(map) {
  try {
    localStorage.setItem(CYCLE_DONE_KEY, JSON.stringify(map || {}));
  } catch {
    // ignore
  }
}

export function markCycleDoneLocal(taskId, nextDate = null, nextTime = null) {
  if (!taskId) return;
  const map = readCycleDoneMap();
  map[taskId] = {
    completedAt: new Date().toISOString(),
    completedDate: getLocalTodayISO(),
    nextDate,
    nextTime
  };
  writeCycleDoneMap(map);
}

export function clearCycleDoneLocal(taskId) {
  if (!taskId) return;
  const map = readCycleDoneMap();
  if (map[taskId]) {
    delete map[taskId];
    writeCycleDoneMap(map);
  }
}

export function readOfflineCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function writeOfflineCache(listas, tareas, archived = []) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      updatedAt: new Date().toISOString(),
      listas,
      tareas,
      archived
    }));
  } catch {
    // ignore storage quota errors
  }
}

function enqueueOfflineOp(op) {
  try {
    const q = JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]");
    q.push({ ...op, ts: Date.now() });
    localStorage.setItem(QUEUE_KEY, JSON.stringify(q));
  } catch {
    // ignore
  }
}

export async function flushOfflineQueue() {
  let q = [];
  try {
    q = JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]");
  } catch {
    return 0;
  }
  if (!q.length || !navigator.onLine) return 0;

  const remaining = [];
  let applied = 0;
  for (const op of q) {
    try {
      if (op.type === "update_tarea") {
        const { error } = await supabase.from("tareas").update(op.patch).eq("id", op.id);
        if (error) throw error;
        applied++;
      } else if (op.type === "completar_rpc") {
        const { error } = await supabase.rpc("rpc_completar_tarea", { p_tarea_id: op.id });
        if (error) throw error;
        applied++;
      }
    } catch {
      remaining.push(op);
    }
  }
  localStorage.setItem(QUEUE_KEY, JSON.stringify(remaining));
  return applied;
}

export async function fetchAllData() {
  await flushOfflineQueue();

  const [resListas, resTareas] = await Promise.all([
    supabase
      .from("listas")
      .select("*")
      .eq("archivada", false)
      .order("orden", { ascending: true }),
    supabase
      .from("tareas")
      .select("*")
      .order("orden", { ascending: true })
      .order("created_at", { ascending: true })
  ]);

  if (resListas.error) throw resListas.error;
  if (resTareas.error) throw resTareas.error;

  const listas = resListas.data || [];
  const allTareas = resTareas.data || [];
  const tareas = allTareas.filter((t) => t.estado !== "archivada");
  const archived = allTareas.filter((t) => t.estado === "archivada");
  writeOfflineCache(listas, tareas, archived);
  return { listas, tareas, archived };
}

export async function ensureInitialLists() {
  const { error } = await supabase.rpc("rpc_inicializar_listas_usuario");
  if (error) throw error;
}

export async function createList(userId, { nombre, color = "#3B82F6", icono = "folder" }) {
  const slug = nombre
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "") || `lista-${Date.now()}`;

  const { data, error } = await supabase
    .from("listas")
    .insert({ user_id: userId, nombre: nombre.trim(), slug, color, icono, orden: 700 })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function createTask(userId, payload) {
  const row = {
    user_id: userId,
    lista_id: payload.lista_id,
    parent_id: payload.parent_id || null,
    titulo: payload.titulo.trim(),
    notas: payload.notas || "",
    es_destacada: Boolean(payload.es_destacada),
    prioridad_manual: Number(payload.prioridad_manual || 3),
    orden: Number(payload.orden || 100),
    fecha_recordatorio: payload.fecha_recordatorio || null,
    hora_recordatorio: payload.hora_recordatorio || null,
    fecha_limite: payload.fecha_limite || null,
    recurrencia: payload.recurrencia || null,
    auto_completar_padre: payload.auto_completar_padre !== false,
    area_marco: payload.area_marco || "General",
    carga_cognitiva: payload.carga_cognitiva || "media",
    estados_compatibles: payload.estados_compatibles || ["Estable"],
    duracion_est_min: payload.duracion_est_min ? Number(payload.duracion_est_min) : 30,
    origen: "pwa"
  };

  const { data, error } = await supabase
    .from("tareas")
    .insert(row)
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function updateTask(id, patch) {
  if (!navigator.onLine) {
    enqueueOfflineOp({ type: "update_tarea", id, patch });
    return { offline: true };
  }
  const { data, error } = await supabase
    .from("tareas")
    .update(patch)
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function toggleCompleteTask(task) {
  const todayStr = getLocalTodayISO();
  const isFutureCycle = isTaskScheduledForFutureCycle(task, todayStr);
  const isCompleted = task.estado === "completada" || isFutureCycle;

  if (!isCompleted) {
    if (!navigator.onLine) {
      enqueueOfflineOp({ type: "completar_rpc", id: task.id });
      if (isRecurringTask(task)) {
        markCycleDoneLocal(task.id, null, task.hora_recordatorio || null);
      }
      return { offline: true };
    }
    const { data, error } = await supabase.rpc("rpc_completar_tarea", { p_tarea_id: task.id });
    if (error) throw error;
    if (data?.recurrente) {
      markCycleDoneLocal(task.id, data.proxima_fecha || null, data.proxima_hora || null);
    }
    return data;
  }

  clearCycleDoneLocal(task.id);
  const patch = { estado: "pendiente", completada_at: null };
  if (isFutureCycle) {
    patch.fecha_recordatorio = todayStr;
  }
  return updateTask(task.id, patch);
}

export async function moveTaskToList(tareaId, nuevaListaId) {
  const { error } = await supabase.rpc("rpc_mover_tarea_lista", {
    p_tarea_id: tareaId,
    p_nueva_lista_id: nuevaListaId
  });
  if (error) throw error;
}

export async function archiveTask(id) {
  return updateTask(id, { estado: "archivada" });
}

export async function restoreTask(id) {
  return updateTask(id, { estado: "pendiente", completada_at: null });
}

export function recalcLocalParentProgress(tareas, parentId) {
  if (!parentId || !Array.isArray(tareas)) return;
  const parent = tareas.find((t) => t.id === parentId);
  if (!parent) return;
  const subs = tareas.filter((s) => s.parent_id === parentId && s.estado !== "archivada");
  const total = subs.length;
  const done = subs.filter((s) => s.estado === "completada").length;
  const pct = total ? Math.round((done * 100) / total) : 0;
  parent.progreso_pct = pct;
  if (parent.auto_completar_padre !== false && total > 0 && done === total) {
    parent.estado = "completada";
    parent.completada_at = parent.completada_at || new Date().toISOString();
  } else if (parent.estado === "completada" && done < total) {
    parent.estado = "en_progreso";
    parent.completada_at = null;
  } else if (parent.estado === "pendiente" && done > 0 && done < total) {
    parent.estado = "en_progreso";
  }
}

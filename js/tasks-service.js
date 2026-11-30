import { supabase } from "./supabase-client.js";

const CACHE_KEY = "radar_tareas_offline_cache_v1";
const QUEUE_KEY = "radar_tareas_offline_queue_v1";

export function readOfflineCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function writeOfflineCache(listas, tareas) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      updatedAt: new Date().toISOString(),
      listas,
      tareas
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
      .neq("estado", "archivada")
      .order("orden", { ascending: true })
      .order("created_at", { ascending: true })
  ]);

  if (resListas.error) throw resListas.error;
  if (resTareas.error) throw resTareas.error;

  const listas = resListas.data || [];
  const tareas = resTareas.data || [];
  writeOfflineCache(listas, tareas);
  return { listas, tareas };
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
  const { data, error } = await supabase
    .from("tareas")
    .insert({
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
    })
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
  const isCompleted = task.estado === "completada";
  if (!isCompleted) {
    if (!navigator.onLine) {
      enqueueOfflineOp({ type: "completar_rpc", id: task.id });
      return { offline: true };
    }
    const { data, error } = await supabase.rpc("rpc_completar_tarea", { p_tarea_id: task.id });
    if (error) throw error;
    return data;
  }
  return updateTask(task.id, { estado: "pendiente", completada_at: null });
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

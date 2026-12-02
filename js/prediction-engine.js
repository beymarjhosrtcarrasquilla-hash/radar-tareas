import { isTaskScheduledForFutureCycle } from "./recurrence.js";

/**
 * Motor de Prioridades Reales, Predicción de Tiempo y Sugerencia Activa (v6.5).
 * Jerarquía oficial CEO:
 *   1. Rutina de Inicio & Cuidado Vital
 *   2. Estudio en la Mañana (Clases + Flashcards)
 *   3. Ejercicio Físico (L-M-J-V base, comodín Mié/Sáb, Dom calle)
 *   4. Trabajo por Rentabilidad (1.º Prog/Apps, 2.º ON RAD4R [dinámico], 3.º Domicilios)
 *   5. Hábitos & Ocio Versátil (Leer/Escribir, Hobbies)
 */

export const BLOCK_DEFINITIONS = [
  {
    id: "bloque_1_rutina",
    order: 1,
    label: "Bloque 1 · Rutina e Inicio",
    shortLabel: "Rutina",
    hint: "Mar–Vie 06:20 · Sáb–Lun 08:10"
  },
  {
    id: "bloque_2_estudio",
    order: 2,
    label: "Bloque 2 · Estudio y Flashcards",
    shortLabel: "Estudio",
    hint: "Máxima prioridad en la mañana"
  },
  {
    id: "bloque_3_ejercicio",
    order: 3,
    label: "Bloque 3 · Ejercicio Físico",
    shortLabel: "Ejercicio",
    hint: "L-M-J-V base · Comodín Mié/Sáb · Dom calle"
  },
  {
    id: "bloque_4_trabajo",
    order: 4,
    label: "Bloque 4 · Trabajo por Rentabilidad",
    shortLabel: "Trabajo",
    hint: "1.º Apps · 2.º ON RAD4R · 3.º Extra"
  },
  {
    id: "bloque_5_ocio",
    order: 5,
    label: "Bloque 5 · Hábitos y Ocio Versátil",
    shortLabel: "Hábitos & Ocio",
    hint: "Leer, Bitácora y hobbies al cierre"
  }
];

const BLOCK_ORDER_MAP = Object.fromEntries(BLOCK_DEFINITIONS.map((b) => [b.id, b.order]));

const DAILY_CAP_MIN = 450; // 7.5 h de capacidad útil diaria enfocada
const DAY_END_MIN = 22 * 60 + 30; // 22:30 cierre útil del día

function getLocalParts(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const hh = now.getHours();
  const mm = now.getMinutes();
  return {
    iso: `${y}-${m}-${d}`,
    dow: now.getDay(), // 0=dom, 1=lun, 2=mar, 3=mie, 4=jue, 5=vie, 6=sab
    minutesNow: hh * 60 + mm
  };
}

function normalizeText(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

export function isVitalCareTask(task) {
  if (!task) return false;
  if (task.es_cuidado_vital === true) return true;
  const t = normalizeText(task.titulo);
  return (
    t.includes("cuidado vital") ||
    t.includes("almuerzo") ||
    t.includes("almorzar") ||
    t.includes("buenas noches") ||
    t.includes("cierre de dia") ||
    t.includes("dormir")
  );
}

export function isClientOrderOnRad4r(task) {
  const t = normalizeText(`${task.titulo} ${task.notas || ""}`);
  const isRad4r = task.area_marco === "ON RAD4R" || t.includes("rad4r") || t.includes("dtf") || t.includes("ropa");
  if (!isRad4r) return false;
  return (
    t.includes("pedido") ||
    t.includes("cliente") ||
    t.includes("urgente") ||
    t.includes("dtf") ||
    Number(task.prioridad_manual) === 1
  );
}

export function classifyTaskBlock(task, listById) {
  if (task.tipo_bloque && BLOCK_ORDER_MAP[task.tipo_bloque]) {
    return task.tipo_bloque;
  }

  const listSlug = listById?.get(task.lista_id)?.slug || "";
  const area = task.area_marco || "General";
  const text = normalizeText(`${task.titulo} ${task.notas || ""}`);

  if (
    text.includes("inicio del dia") ||
    text.includes("cuidado vital") ||
    text.includes("almuerzo") ||
    text.includes("buenas noches") ||
    text.includes("cierre de dia")
  ) {
    return "bloque_1_rutina";
  }

  if (
    text.includes("leer y escribir") ||
    text.includes("bitacora") ||
    text.includes("hobby") ||
    text.includes("hobbies") ||
    area === "Música" ||
    area === "Amigos" ||
    area === "Tiempo Libre"
  ) {
    return "bloque_5_ocio";
  }

  if (
    area === "Estudio" ||
    listSlug === "estudio" ||
    listSlug === "autoaprendizaje" ||
    text.includes("flashcard") ||
    text.includes("clase") ||
    text.includes("estudiar") ||
    text.includes("repaso")
  ) {
    return "bloque_2_estudio";
  }

  if (
    area === "Deporte" ||
    text.includes("ejercicio") ||
    text.includes("entrenar") ||
    text.includes("gym") ||
    text.includes("fit") ||
    text.includes("correr") ||
    text.includes("calistenia")
  ) {
    return "bloque_3_ejercicio";
  }

  if (
    area === "ON RAD4R" ||
    area === "Trabajo / GN 125" ||
    listSlug === "trabajo-vibe-coding" ||
    listSlug === "on-rad4r" ||
    text.includes("programacion") ||
    text.includes("app") ||
    text.includes("codigo") ||
    text.includes("domicilio") ||
    text.includes("gn 125") ||
    text.includes("rad4r")
  ) {
    return "bloque_4_trabajo";
  }

  if (listSlug === "rutina") {
    return "bloque_1_rutina";
  }

  return "bloque_4_trabajo";
}

function getWorkSubTier(task, listById) {
  const text = normalizeText(`${task.titulo} ${task.notas || ""}`);
  const listSlug = listById?.get(task.lista_id)?.slug || "";
  const area = task.area_marco || "General";

  if (isClientOrderOnRad4r(task)) return 0; // Sube a prioridad máxima
  if (
    listSlug === "trabajo-vibe-coding" ||
    text.includes("programacion") ||
    text.includes("app") ||
    text.includes("vibe") ||
    text.includes("codigo") ||
    text.includes("deploy")
  ) {
    return 1; // 1.º Programación / Apps
  }
  if (area === "ON RAD4R" || listSlug === "on-rad4r" || text.includes("rad4r")) {
    return 2; // 2.º ON RAD4R normal
  }
  if (text.includes("domicilio") || text.includes("gn 125") || text.includes("extra")) {
    return 4; // 3.º Domicilios / dinero extra
  }
  return 3; // Pendientes generales de trabajo
}

export function getExerciseDayContext(now = new Date()) {
  const { dow } = getLocalParts(now);
  // 0=dom, 1=lun, 2=mar, 3=mie, 4=jue, 5=vie, 6=sab
  if ([1, 2, 4, 5].includes(dow)) {
    return { mode: "base", label: "Día base de entrenamiento (L-M-J-V)" };
  }
  if (dow === 3) {
    return { mode: "rest_or_wildcard", label: "Descanso programado (comodín si faltaste ayer)" };
  }
  if (dow === 6) {
    return { mode: "wildcard", label: "Comodín de recuperación (no faltar 2 días seguidos)" };
  }
  return { mode: "street", label: "Domingo recreativo / deporte en la calle con amigos" };
}

export const COMPLEXITY_PRESETS = {
  baja: { label: "Baja (~15m)", carga: "baja", minutes: 15 },
  media: { label: "Media (~30m)", carga: "media", minutes: 30 },
  alta: { label: "Alta (~60m)", carga: "alta", minutes: 60 },
  critica: { label: "Compleja (~90m)", carga: "alta", minutes: 90 }
};

export function getTaskEstimatedMinutes(task) {
  if (!task) return 30;
  if (task.duracion_est_min != null && Number(task.duracion_est_min) > 0) {
    return Math.max(5, Number(task.duracion_est_min));
  }
  if (task.carga_cognitiva === "baja") return 15;
  if (task.carga_cognitiva === "alta") return 60;
  return 30;
}

export function computeRemainingMinutes(task, subtasks = null) {
  if (!task || task.estado === "completada" || task.estado === "archivada") return 0;
  if (Array.isArray(subtasks)) {
    const activeSubs = subtasks.filter((s) => s.estado !== "archivada");
    if (activeSubs.length > 0) {
      const pendingSubs = activeSubs.filter((s) => s.estado !== "completada");
      if (pendingSubs.length === 0) return 0;
      return pendingSubs.reduce((acc, s) => acc + getTaskEstimatedMinutes(s), 0);
    }
  }
  const est = getTaskEstimatedMinutes(task);
  const pct = Math.min(100, Math.max(0, Number(task.progreso_pct || 0)));
  return Math.max(5, Math.round(est * (1 - pct / 100)));
}

export function analyzeTimeAndRisks(tareas, listById, now = new Date()) {
  const { iso: todayStr, minutesNow } = getLocalParts(now);
  const remainingTodayWindow = Math.max(0, DAY_END_MIN - minutesNow);
  const usableTodayMin = Math.min(DAILY_CAP_MIN, Math.round(remainingTodayWindow * 0.78));

  const subsByParent = new Map();
  for (const t of (tareas || [])) {
    if (t.parent_id && t.estado !== "archivada") {
      if (!subsByParent.has(t.parent_id)) subsByParent.set(t.parent_id, []);
      subsByParent.get(t.parent_id).push(t);
    }
  }

  const pendingRoots = (tareas || []).filter((t) =>
    !t.parent_id &&
    t.estado !== "completada" &&
    t.estado !== "archivada" &&
    !isTaskScheduledForFutureCycle(t, todayStr)
  );
  const isRootToday = (t) => {
    if (t.es_destacada) return true;
    if (t.fecha_recordatorio && t.fecha_recordatorio <= todayStr) return true;
    if (t.fecha_limite && new Date(t.fecha_limite).getTime() <= now.getTime() + 48 * 3600 * 1000) return true;
    return false;
  };
  const todayRootIds = new Set(pendingRoots.filter(isRootToday).map((t) => t.id));
  const todayTasks = pendingRoots.filter((t) => todayRootIds.has(t.id));

  let plannedTodayMin = todayTasks.reduce(
    (acc, t) => acc + computeRemainingMinutes(t, subsByParent.get(t.id) || []),
    0
  );
  // Sumar subtareas programadas para hoy cuyo padre no está en la vista de hoy
  for (const t of pendingRoots) {
    if (todayRootIds.has(t.id)) continue;
    const subs = subsByParent.get(t.id) || [];
    for (const s of subs) {
      if (s.estado !== "completada" && s.fecha_recordatorio && s.fecha_recordatorio <= todayStr) {
        plannedTodayMin += computeRemainingMinutes(s);
      }
    }
  }
  const marginTodayMin = usableTodayMin - plannedTodayMin;

  // Mapa de carga por próximos 7 días
  const dayLoads = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(now);
    d.setDate(now.getDate() + i);
    const dIso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const cap = i === 0 ? usableTodayMin : DAILY_CAP_MIN;
    let load = 0;
    for (const t of pendingRoots) {
      const recDay = t.fecha_recordatorio;
      const dueDay = t.fecha_limite ? new Date(t.fecha_limite).toISOString().slice(0, 10) : null;
      const rootInDay = (i === 0 && (t.es_destacada || (recDay && recDay <= todayStr))) || recDay === dIso || (!recDay && dueDay === dIso);
      const subs = subsByParent.get(t.id) || [];
      if (rootInDay) {
        load += computeRemainingMinutes(t, subs);
      } else {
        for (const s of subs) {
          if (s.estado === "completada") continue;
          const subRec = s.fecha_recordatorio;
          if ((i === 0 && subRec && subRec <= todayStr) || subRec === dIso) {
            load += computeRemainingMinutes(s);
          }
        }
      }
    }
    dayLoads.push({
      fecha: dIso,
      capacidadMin: cap,
      cargaMin: load,
      margenMin: cap - load,
      estado: cap - load < 0 ? "saturado" : load >= cap * 0.75 ? "ocupado" : "libre"
    });
  }

  // Detectar tareas en riesgo de tiempo (is-at-risk) sin desordenarlas de su bloque
  const atRiskIds = new Set();
  const riskReasons = new Map();

  for (const t of pendingRoots) {
    if (!t.fecha_limite) continue;
    const dueMs = new Date(t.fecha_limite).getTime();
    const diffHours = (dueMs - now.getTime()) / 3600000;
    const reqMin = computeRemainingMinutes(t, subsByParent.get(t.id) || []);

    if (diffHours < 0) {
      atRiskIds.add(t.id);
      riskReasons.set(t.id, "Plazo vencido");
      continue;
    }

    // Días disponibles hasta la fecha límite (incluyendo hoy)
    const daysLeft = Math.max(0, Math.floor(diffHours / 24));
    let freeBeforeDue = Math.max(0, usableTodayMin - Math.max(0, plannedTodayMin - reqMin));
    for (let i = 1; i <= Math.min(daysLeft, 6); i++) {
      freeBeforeDue += Math.max(0, dayLoads[i]?.margenMin ?? DAILY_CAP_MIN);
    }

    const sameDayUrgent = diffHours <= 24 && reqMin > Math.max(0, usableTodayMin - Math.round((plannedTodayMin - reqMin) * 0.6));
    if (reqMin > freeBeforeDue || sameDayUrgent || (diffHours <= 12 && reqMin >= 45)) {
      atRiskIds.add(t.id);
      riskReasons.set(t.id, diffHours <= 24 ? "Poco margen hoy" : "Acumulación antes del límite");
    }
  }

  // Enriquecer prioridad efectiva respetando jerarquía
  const enriched = new Map();
  for (const t of pendingRoots) {
    const blockId = classifyTaskBlock(t, listById);
    const blockOrder = BLOCK_ORDER_MAP[blockId] || 4;
    const workTier = blockId === "bloque_4_trabajo" ? getWorkSubTier(t, listById) : 0;
    enriched.set(t.id, {
      blockId,
      blockOrder,
      workTier,
      isAtRisk: atRiskIds.has(t.id),
      riskReason: riskReasons.get(t.id) || "",
      remMin: computeRemainingMinutes(t, subsByParent.get(t.id) || []),
      isVital: isVitalCareTask(t),
      isClientOrder: isClientOrderOnRad4r(t)
    });
  }

  return {
    todayStr,
    usableTodayMin,
    plannedTodayMin,
    marginTodayMin,
    dayLoads,
    atRiskIds,
    riskReasons,
    enriched
  };
}

export function sortTasksInBlock(tasks, blockId, analysis, listById) {
  return [...tasks].sort((a, b) => {
    const ma = analysis.enriched.get(a.id) || {};
    const mb = analysis.enriched.get(b.id) || {};

    if (blockId === "bloque_1_rutina") {
      const ha = a.hora_recordatorio || "99:99";
      const hb = b.hora_recordatorio || "99:99";
      if (ha !== hb) return ha.localeCompare(hb);
    }

    if (blockId === "bloque_4_trabajo") {
      if ((ma.workTier ?? 3) !== (mb.workTier ?? 3)) {
        return (ma.workTier ?? 3) - (mb.workTier ?? 3);
      }
    }

    if (Boolean(ma.isAtRisk) !== Boolean(mb.isAtRisk)) {
      return ma.isAtRisk ? -1 : 1;
    }

    if ((a.prioridad_manual || 3) !== (b.prioridad_manual || 3)) {
      return (a.prioridad_manual || 3) - (b.prioridad_manual || 3);
    }

    return (a.orden || 100) - (b.orden || 100);
  });
}

export function buildSuggestion(tareas, listById, analysis, now = new Date()) {
  const { iso: todayStr, minutesNow, dow } = getLocalParts(now);
  const pendingRoots = (tareas || []).filter((t) =>
    !t.parent_id &&
    t.estado !== "completada" &&
    t.estado !== "archivada" &&
    !isTaskScheduledForFutureCycle(t, todayStr)
  );
  const isWeekday = dow >= 1 && dow <= 5;

  // 1. Alerta temprana en rojo: tareas en riesgo o vencidas
  const atRiskTasks = pendingRoots.filter((t) => analysis.atRiskIds.has(t.id));
  if (atRiskTasks.length) {
    atRiskTasks.sort((a, b) => {
      const da = a.fecha_limite ? new Date(a.fecha_limite).getTime() : Infinity;
      const db = b.fecha_limite ? new Date(b.fecha_limite).getTime() : Infinity;
      return da - db;
    });
    const top = atRiskTasks[0];
    const reason = analysis.riskReasons.get(top.id) || "Margen ajustado";
    return {
      level: "danger",
      badge: "Alerta de plazo",
      title: top.titulo,
      detail: `${reason} · ${analysis.enriched.get(top.id)?.remMin || 30} min pendientes.`,
      task: top,
      actionType: "focus"
    };
  }

  // 2. Cuidado vital obligatorio por franja horaria
  // Almuerzo: 12:00 (720) a 14:30 (870)
  if (minutesNow >= 12 * 60 && minutesNow <= 14 * 60 + 30) {
    const lunch = pendingRoots.find((t) => normalizeText(t.titulo).includes("almuerz"));
    if (lunch) {
      return {
        level: "vital",
        badge: "Cuidado vital · Mediodía",
        title: "Hora de almorzar",
        detail: "Haz una pausa real antes de seguir estudiando o trabajando.",
        task: lunch,
        actionType: "complete"
      };
    }
  }

  // Cierre de día / Buenas noches: 21:30 (1290) en adelante (sin urgencias P1)
  const hasCriticalP1 = pendingRoots.some((t) => Number(t.prioridad_manual) === 1 && !isVitalCareTask(t) && t.es_destacada);
  if ((minutesNow >= 21 * 60 + 30 || minutesNow < 4 * 60) && !hasCriticalP1) {
    const sleepTask = pendingRoots.find((t) => {
      const n = normalizeText(t.titulo);
      return n.includes("buenas noches") || n.includes("cierre de dia") || n.includes("dormir");
    });
    if (sleepTask) {
      return {
        level: "vital",
        badge: "Cuidado vital · Noche",
        title: "Cierra el día y descansa",
        detail: "Activa tu rutina de buenas noches: Leer, Yoga, Cama, Cepillarte y Agua.",
        task: sleepTask,
        actionType: "focus"
      };
    }
  }

  // 3. Siguiente paso lógico según jerarquía de 5 bloques
  const hoyPending = pendingRoots.filter((t) => {
    if (t.es_destacada) return true;
    if (t.fecha_recordatorio && t.fecha_recordatorio <= analysis.todayStr) return true;
    return false;
  });

  // 3a. Pedido de cliente ON RAD4R (sube al nivel máximo)
  const clientOrder = hoyPending.find((t) => analysis.enriched.get(t.id)?.isClientOrder);

  for (const b of BLOCK_DEFINITIONS) {
    const inBlock = sortTasksInBlock(
      hoyPending.filter((t) => analysis.enriched.get(t.id)?.blockId === b.id),
      b.id,
      analysis,
      listById
    );
    if (!inBlock.length) continue;

    // Si hay pedido de cliente ON RAD4R y estamos en bloque 2 o superior, priorizarlo
    if (clientOrder && b.order >= 2) {
      return {
        level: "urgent",
        badge: "ON RAD4R · Pedido Cliente",
        title: clientOrder.titulo,
        detail: "Prioridad máxima activada por entrega/cliente.",
        task: clientOrder,
        actionType: "focus"
      };
    }

    const candidate = inBlock[0];
    // Si es bloque 1 en la tarde y es "Almuerzo" o "Buenas noches" fuera de franja, saltar a bloques productivos si hay
    if (b.id === "bloque_1_rutina" && isVitalCareTask(candidate) && minutesNow > 10 * 60 && minutesNow < 21 * 60 + 30) {
      const nonVitalInB1 = inBlock.find((t) => !isVitalCareTask(t));
      if (!nonVitalInB1 && hoyPending.some((t) => analysis.enriched.get(t.id)?.blockOrder > 1)) {
        continue;
      }
    }

    // Domicilios nocturnos: sugerir solo en noches entre semana (>= 18:00) si bloques previos están despejados
    if (b.id === "bloque_4_trabajo" && analysis.enriched.get(candidate.id)?.workTier === 4) {
      if (!isWeekday || minutesNow < 18 * 60) {
        continue;
      }
    }

    let detail = b.hint;
    if (b.id === "bloque_3_ejercicio") {
      detail = getExerciseDayContext(now).label;
    } else if (b.id === "bloque_5_ocio") {
      detail = "Bloques clave despejados · Momento de hábito o recarga.";
    }

    return {
      level: "normal",
      badge: `Siguiente · ${b.shortLabel}`,
      title: candidate.titulo,
      detail,
      task: candidate,
      actionType: "focus"
    };
  }

  return {
    level: "clear",
    badge: "Día despejado",
    title: "Bloques clave completados",
    detail: "Puedes leer, escribir en tu bitácora o descansar sin pendientes críticos.",
    task: null,
    actionType: "none"
  };
}

/**
 * Filtro inteligente alineado al Marco de Decisión (7 áreas + 6 estados emocionales + tiempo).
 */
export const AREAS_MARCO = [
  "Todas",
  "Rutina",
  "Estudio",
  "ON RAD4R",
  "Trabajo / GN 125",
  "Música",
  "Amigos",
  "Deporte",
  "Tiempo Libre",
  "General"
];

export const ESTADOS_EMOCIONALES = [
  "Todos",
  "Estable",
  "Ansioso",
  "Triste",
  "Enojado",
  "Bloqueado",
  "Cansado"
];

export const BLOQUES_TIEMPO = [
  { id: "all", label: "Cualquier tiempo", maxMin: null },
  { id: "30", label: "< 30 min", maxMin: 30 },
  { id: "60", label: "30–60 min", maxMin: 60 },
  { id: "120", label: "1–2 h", maxMin: 120 }
];

export function matchesDecisionFilter(task, filter) {
  if (!filter || !filter.enabled) return true;

  if (filter.area && filter.area !== "Todas" && task.area_marco !== filter.area) {
    return false;
  }

  if (filter.estado && filter.estado !== "Todos") {
    const compat = Array.isArray(task.estados_compatibles) ? task.estados_compatibles : ["Estable"];
    const lowLoadFallback = (filter.estado === "Cansado" || filter.estado === "Bloqueado") && task.carga_cognitiva === "baja";
    if (!compat.includes(filter.estado) && !lowLoadFallback) {
      return false;
    }
    if (filter.estado === "Cansado" && task.carga_cognitiva === "alta") {
      return false;
    }
  }

  if (filter.maxMin) {
    const dur = Number(task.duracion_est_min || 30);
    if (dur > filter.maxMin) return false;
  }

  if (filter.carga && filter.carga !== "Todas" && task.carga_cognitiva !== filter.carga) {
    return false;
  }

  return true;
}

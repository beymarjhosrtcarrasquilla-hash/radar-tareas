/**
 * Filtro inteligente + Evaluador Ejecutivo del Marco de Decisión (v6.5).
 * Alineado a marco_decision_v3_completo.html (6 estados emocionales, áreas,
 * contexto de Cali/presupuesto, regulación/temporizador y veredicto accionable).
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

export const PRESUPUESTOS_CALI = [
  { id: "0", label: "$0 · Casa / Río Cali / Parque" },
  { id: "20k", label: "$10k–20k · Km 18 / Café / Pan" },
  { id: "50k", label: "$30k–50k · Salchipapa / Cine" }
];

const EMOTION_PROTOCOLS = {
  Ansioso: {
    badge: "Regulación · Ansiedad",
    title: "Descarga mental en Bitácora (15 min sin pantallas)",
    desc: "Cuando la cabeza va a mil, forzar productividad empeora el ruido. Saca el exceso de la memoria RAM antes de ejecutar.",
    guide: "Temporizador 15 min: anota qué te preocupa y separa lo que controlas hoy.",
    timerMin: 15,
    tools: ["Google Docs (Bitácora)", "Cuaderno físico", "Modo No Molestar"],
    steps: [
      "Inicia el temporizador de 15 minutos aquí abajo.",
      "Escribe sin filtrar qué te tiene ansioso y qué sí depende de ti hoy.",
      "Al terminar, ejecuta solo el primer micro-paso de 15–20 min de la tarea."
    ]
  },
  Triste: {
    badge: "Regulación · Estado bajo",
    title: "Catarsis musical o rodar suave en la GN 125",
    desc: "No te exijas rendimiento pesado en este estado. Regula primero con música libre o aire fresco.",
    guide: "15 min de teclado/bajo sin metrónomo o vuelta corta en moto con calma.",
    timerMin: 15,
    tools: ["Yamaha PSR-275", "Bajo 5 cuerdas", "Suzuki GN 125", "Daylio"],
    steps: [
      "Toca progresiones libres 15 minutos o sal a rodar suave sin afán.",
      "Evita tareas de alta carga cognitiva hasta recuperar piso emocional.",
      "Si la tarea es ligera o de rutina básica, haz solo un paso corto."
    ]
  },
  Enojado: {
    badge: "Regulación · Descarga física",
    title: "Calistenia explosiva hasta bajar pulsaciones",
    desc: "La ira es energía acumulada. Quémala físicamente 10 minutos antes de decidir o responder mensajes.",
    guide: "4 series controladas de dominadas/flexiones con descansos de 90 s.",
    timerMin: 10,
    tools: ["Barra de dominadas", "Temporizador 10 min", "Agua fría"],
    steps: [
      "Activa el temporizador de 10 minutos y haz series explosivas.",
      "Toma agua fría y respira profundo antes de volver a la pantalla.",
      "Retoma la tarea con cabeza fría."
    ]
  },
  Bloqueado: {
    badge: "Regulación · Desbloqueo",
    title: "Cambio de contexto: 15 min de lectura o micro-paso",
    desc: "Seguir mirando el mismo bloqueo quema energía. Cambia de estímulo 15 minutos y vuelve con un paso mínimo.",
    guide: "Lee 5 páginas sin celular o divide la tarea en un paso de 10 min.",
    timerMin: 15,
    tools: ["Lectura corta (Ficciones / Cialdini)", "Bitácora", "Temporizador 15 min"],
    steps: [
      "Aléjate del PC durante 15 minutos leyendo en papel o caminando.",
      "Define un único micro-entregable de máximo 10 minutos.",
      "Ejecuta solo ese primer paso sin buscar perfección."
    ]
  },
  Cansado: {
    badge: "Regulación · Recuperación real",
    title: "Descanso sin culpa (20 min) o cierre del día",
    desc: "Trabajar agotado genera errores que mañana toca rehacer. Recupera energía real.",
    guide: "20 min de descanso sin scroll en redes, o activa cierre de noche.",
    timerMin: 20,
    tools: ["Alarma 20 min", "Hidratación", "Descanso / Cierre"],
    steps: [
      "Toma un vaso de agua y descansa 20 minutos lejos de pantallas.",
      "Si ya es de noche, prioriza Buenas noches y deja la carga alta para mañana.",
      "Si es cuidado vital (Almuerzo/Dormir), cúmplelo de inmediato."
    ]
  }
};

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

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

export function inferTaskCategory(task, listObj = null) {
  const text = norm(`${task?.titulo || ""} ${task?.notas || ""}`);
  const area = task?.area_marco || "General";
  const slug = listObj?.slug || "";

  if (
    task?.es_cuidado_vital ||
    area === "Rutina" ||
    slug === "rutina" ||
    text.includes("inicio del dia") ||
    text.includes("cuidado vital") ||
    text.includes("almuerz") ||
    text.includes("buenas noches") ||
    text.includes("cierre de dia") ||
    text.includes("dormir")
  ) {
    return "rutina_vital";
  }

  if (
    area === "ON RAD4R" ||
    slug === "on-rad4r" ||
    text.includes("rad4r") ||
    text.includes("dtf") ||
    text.includes("camiseta") ||
    text.includes("ropa") ||
    text.includes("mockup")
  ) {
    return "on_rad4r";
  }

  if (
    text.includes("domicilio") ||
    text.includes("gn 125") ||
    text.includes("moto") ||
    text.includes("reparto") ||
    text.includes("dinero extra")
  ) {
    return "domicilios";
  }

  if (
    area === "Trabajo / GN 125" ||
    slug === "trabajo-vibe-coding" ||
    text.includes("programacion") ||
    text.includes("vibe") ||
    text.includes("app") ||
    text.includes("deploy") ||
    text.includes("codigo") ||
    text.includes("github") ||
    text.includes("supabase") ||
    text.includes("radar")
  ) {
    return "programacion_apps";
  }

  if (
    area === "Estudio" ||
    slug === "estudio" ||
    slug === "autoaprendizaje" ||
    text.includes("flashcard") ||
    text.includes("anki") ||
    text.includes("clase") ||
    text.includes("estudi") ||
    text.includes("repaso") ||
    text.includes("calculo") ||
    text.includes("fisica") ||
    text.includes("seminario")
  ) {
    return "estudio";
  }

  if (
    area === "Deporte" ||
    text.includes("ejercicio") ||
    text.includes("entrenar") ||
    text.includes("calistenia") ||
    text.includes("natacion") ||
    text.includes("basquet") ||
    text.includes("fit") ||
    text.includes("gym")
  ) {
    return "deporte";
  }

  if (
    area === "Música" ||
    text.includes("musica") ||
    text.includes("piano") ||
    text.includes("teclado") ||
    text.includes("bajo") ||
    text.includes("fl studio") ||
    text.includes("beat")
  ) {
    return "musica";
  }

  if (
    area === "Amigos" ||
    text.includes("amigo") ||
    text.includes("parchar") ||
    text.includes("salida") ||
    text.includes("social")
  ) {
    return "amigos_social";
  }

  if (
    area === "Tiempo Libre" ||
    text.includes("leer") ||
    text.includes("bitacora") ||
    text.includes("hobby") ||
    text.includes("ocio")
  ) {
    return "habito_ocio";
  }

  return "general";
}

function buildSpecificDecision(category, task, pendingSubs, context) {
  const text = norm(`${task?.titulo || ""} ${task?.notas || ""}`);
  const dur = Math.max(5, Number(task?.duracion_est_min || 30));
  const budget = context.presupuesto || "0";
  const budgetLbl = PRESUPUESTOS_CALI.find((b) => b.id === budget)?.label || "$0";
  const subStepTitles = pendingSubs.slice(0, 3).map((s) => `Paso pendiente: ${s.titulo}`);

  if (category === "rutina_vital") {
    const isNight = text.includes("buenas noches") || text.includes("cierre") || text.includes("dormir");
    const isLunch = text.includes("almuerz");
    return {
      categoryLabel: "Rutina & Cuidado Vital",
      verdictBadge: isLunch ? "Cuidado vital · Mediodía" : isNight ? "Cuidado vital · Cierre" : "Bloque 1 · Arranque",
      verdictTitle: isLunch
        ? "Pausa real para almorzar sin pantallas"
        : isNight
          ? "Secuencia de cierre: desconexión y descanso"
          : "Secuencia de arranque ordenada (paso a paso)",
      verdictDesc: isLunch
        ? "Detén el frente actual 25–35 min para recargar energía física antes de continuar."
        : isNight
          ? "Cierra el día protegiendo sueño, hidratación y preparación para mañana."
          : "Completa los pasos básicos en orden para arrancar el día con foco limpio.",
      tools: isNight ? ["Lectura en papel", "Agua", "Alarma mañana"] : ["Lista de pasos", "Hidratación", "Prioridad del día"],
      steps: subStepTitles.length ? subStepTitles : [
        "Ejecuta el primer paso físico sin revisar redes sociales.",
        "Marca cada subtarea al completarla para cerrar el bloque.",
        "Al terminar, pasa directo a Estudio en la mañana."
      ],
      timerMin: Math.min(30, dur),
      routeChain: ["CEO", "Tareas", "Rutina Diaria"],
      mandoArea: "Rutina"
    };
  }

  if (category === "estudio") {
    const isFlash = text.includes("flashcard") || text.includes("anki") || text.includes("repaso");
    const isMath = text.includes("calculo") || text.includes("fisica") || text.includes("integral");
    const isCode = text.includes("prog") || text.includes("java") || text.includes("codigo");
    return {
      categoryLabel: "Estudio & Flashcards",
      verdictBadge: isFlash ? "Bloque 2 · Repaso espaciado" : "Bloque 2 · Estudio enfocado",
      verdictTitle: isFlash
        ? "Sesión de repaso activo en Anki / Flashka"
        : isMath
          ? "Resolución paso a paso (StarNote + GeoGebra)"
          : isCode
            ? "Bloque de código académico por módulos"
            : "Bloque de estudio profundo sin distracciones",
      verdictDesc: "Máxima prioridad cognitiva de la mañana. Trabaja en bloques cerrados y convierte dudas en tarjetas.",
      tools: isFlash
        ? ["Anki / AnkiDroid", "Flashka", "OneNote"]
        : isMath
          ? ["StarNote (A3)", "GeoGebra", "Anki"]
          : isCode
            ? ["NetBeans / Geany", "Terminal", "Git / GitHub"]
            : ["Google Docs", "Cuaderno / StarNote", "Anki"],
      steps: subStepTitles.length ? subStepTitles : [
        "Silencia notificaciones y fija el temporizador del bloque.",
        isFlash ? "Completa tarjetas vencidas usando Q?, c? y cl?." : "Resuelve el núcleo del tema y valida el resultado.",
        "Cierra anotando 2 flashcards o el siguiente punto de avance."
      ],
      timerMin: Math.min(45, Math.max(15, dur)),
      routeChain: ["CEO", "Tareas", "CIO (Estudio)"],
      mandoArea: "Estudio"
    };
  }

  if (category === "on_rad4r") {
    const isClient = text.includes("pedido") || text.includes("cliente") || text.includes("dtf") || Number(task?.prioridad_manual) === 1;
    return {
      categoryLabel: "ON RAD4R · Marca & Taller",
      verdictBadge: isClient ? "ON RAD4R · Entrega / Cliente" : "Bloque 4 · ON RAD4R",
      verdictTitle: isClient
        ? "Atención prioritaria: pedido / producción ON RAD4R"
        : "Avance operativo de marca, diseño o catálogo",
      verdictDesc: isClient
        ? "Pedido de cliente o DTF sube a prioridad máxima. Resuelve diseño, despacho y registro financiero hoy."
        : "Avanza identidad visual, mockups o automatización sin dispersarte.",
      tools: ["Photopea / Canva", "Pliego DTF 100x58", "Catálogo ON RAD4R", "Wallet"],
      steps: subStepTitles.length ? subStepTitles : [
        "Verifica especificaciones de talla, diseño o entrega del cliente.",
        "Prepara arte/despacho y confirma estado en WhatsApp o taller.",
        "Registra costo o ingreso en Wallet al cerrar."
      ],
      timerMin: Math.min(45, Math.max(20, dur)),
      routeChain: ["CEO", "Tareas", "CIO", "Radar", "Diseñador ON RAD4R"],
      mandoArea: "ON RAD4R"
    };
  }

  if (category === "programacion_apps") {
    return {
      categoryLabel: "Programación / Apps (Vibe Coding)",
      verdictBadge: "Bloque 4 · 1.º Rentabilidad Tech",
      verdictTitle: "Sprint técnico: lógica, prueba local y despliegue",
      verdictDesc: "Primer frente de rentabilidad. Define el cambio exacto, valida sintaxis y verifica producción.",
      tools: ["Editor / CLI", "Git / GitHub", "Supabase", "QA (node --check / HTTP 200)"],
      steps: subStepTitles.length ? subStepTitles : [
        "Delimita el alcance técnico exacto antes de editar.",
        "Implementa el cambio mínimo limpio y valida sintaxis local.",
        "Despliega, verifica en vivo y marca el avance."
      ],
      timerMin: Math.min(50, Math.max(25, dur)),
      routeChain: ["CEO", "Tareas", "CIO", "Dir. Ingeniería"],
      mandoArea: "Trabajo / Vibe Coding"
    };
  }

  if (category === "domicilios") {
    return {
      categoryLabel: "Domicilios / Suzuki GN 125",
      verdictBadge: "Bloque 4 · Ruta Cali GN 125",
      verdictTitle: "Turno eficiente en calle y registro en Wallet",
      verdictDesc: "Conviene en franja nocturna entre semana (>= 18:00) si Estudio y Apps/RAD4R están cubiertos.",
      tools: ["Suzuki GN 125", "Google Maps", "Wallet (Nequi/Efectivo)"],
      steps: subStepTitles.length ? subStepTitles : [
        "Revisa combustible, cadena, luces y casco antes de salir.",
        "Agrupa entregas por zonas cercanas en Cali para ahorrar gasolina.",
        "Registra ingreso neto y gasto en Wallet al volver."
      ],
      timerMin: 30,
      routeChain: ["CEO", "Tareas", "CIO", "Operación Cali"],
      mandoArea: "Trabajo / GN 125"
    };
  }

  if (category === "deporte") {
    const dow = new Date().getDay();
    const isRest = dow === 3;
    const isSunday = dow === 0;
    return {
      categoryLabel: "Ejercicio Físico",
      verdictBadge: isSunday ? "Bloque 3 · Domingo activo" : isRest ? "Bloque 3 · Comodín / Movilidad" : "Bloque 3 · Día base",
      verdictTitle: isSunday
        ? "Actividad física recreativa o deporte con amigos"
        : isRest
          ? "Movilidad suave o comodín (si faltaste ayer)"
          : "Sesión de fuerza / calistenia sin saltar técnica",
      verdictDesc: "Regla anti-racha negativa: nunca faltar dos días seguidos. Movilidad previa obligatoria.",
      tools: ["Barra / Colchoneta", "Cronómetro", "Hidratación", "Daylio"],
      steps: subStepTitles.length ? subStepTitles : [
        "Haz 8 minutos de movilidad articular antes de cargar.",
        "Completa las series principales con técnica limpia.",
        "Hidrata y registra el entrenamiento al finalizar."
      ],
      timerMin: Math.min(45, Math.max(20, dur)),
      routeChain: ["CEO", "Tareas", "Rutina Física"],
      mandoArea: "Deporte"
    };
  }

  if (category === "musica") {
    return {
      categoryLabel: "Música & Producción",
      verdictBadge: "Bloque 5 · Catarsis & Creación",
      verdictTitle: "Sesión musical: 10 min técnica + 15 min creación libre",
      verdictDesc: "Combina escala/tonalidad con un loop o idea real para sumar vocabulario a tus beats.",
      tools: ["Yamaha PSR-275", "Bajo 5 cuerdas", "FL Studio / BandLab"],
      steps: subStepTitles.length ? subStepTitles : [
        "Calienta 10 minutos con una escala o progresión limpia.",
        "Graba una idea de 8 compases sin juzgarla.",
        "Guarda la toma si tiene buen groove."
      ],
      timerMin: 25,
      routeChain: ["CEO", "Tareas", "Estudio Musical"],
      mandoArea: "Música"
    };
  }

  if (category === "amigos_social") {
    return {
      categoryLabel: "Social & Amigos (Cali)",
      verdictBadge: `Bloque 5 · Social (${budgetLbl})`,
      verdictTitle: "Conexión real sin fricción según tu presupuesto",
      verdictDesc: "Prioriza planes naturales en Cali acordes a tu caja actual sin descuadrar tus metas.",
      tools: ["WhatsApp / Llamada", "Suzuki GN 125", `Presupuesto: ${budgetLbl}`],
      steps: subStepTitles.length ? subStepTitles : [
        "Envía mensaje directo concreto con hora y lugar.",
        "Mantén el plan dentro del presupuesto elegido para hoy.",
        "Disfruta el espacio desconectado de pendientes."
      ],
      timerMin: 15,
      routeChain: ["CEO", "Tareas", "Social Cali"],
      mandoArea: "Amigos"
    };
  }

  if (category === "habito_ocio") {
    return {
      categoryLabel: "Hábitos Diarios & Ocio",
      verdictBadge: "Bloque 5 · Recarga & Hábito",
      verdictTitle: text.includes("bitacora") || text.includes("leer")
        ? "Hábito diario: 15–20 min de lectura y Bitácora"
        : `Ocio consciente en Cali (${budgetLbl})`,
      verdictDesc: "Cierre saludable cuando los frentes críticos están despejados. Cero scroll vacío.",
      tools: ["Libro actual", "Google Docs (Bitácora)", `Caja: ${budgetLbl}`],
      steps: subStepTitles.length ? subStepTitles : [
        "Activa el temporizador de 15–20 minutos sin celular.",
        "Lee 5–10 páginas o escribe 3 líneas clave en tu bitácora.",
        "Marca la tarea como completada para cerrar el día."
      ],
      timerMin: 20,
      routeChain: ["CEO", "Tareas", "Hábitos & Ocio"],
      mandoArea: "Tiempo Libre"
    };
  }

  return {
    categoryLabel: task?.area_marco || "General",
    verdictBadge: "Ejecución enfocada",
    verdictTitle: `Avanzar "${task?.titulo || "Tarea"}" en bloque cerrado`,
    verdictDesc: "Define un resultado verificable para esta sesión y evita multitarea.",
    tools: ["RADAR Tareas", "Temporizador de enfoque", "Centro de Mando"],
    steps: subStepTitles.length ? subStepTitles : [
      "Lee las notas y define el primer entregable verificable.",
      "Trabaja durante el temporizador sin cambiar de pestaña.",
      "Marca el progreso o completa la tarea al terminar."
    ],
    timerMin: Math.min(45, Math.max(15, dur)),
    routeChain: ["CEO", "Tareas", "CIO", "Agente Radar"],
    mandoArea: task?.area_marco || "General"
  };
}

export function evaluateTaskDecision(task, context = {}, subtasks = [], listObj = null) {
  const emo = context.estado && context.estado !== "Todos" ? context.estado : "Estable";
  const carga = task?.carga_cognitiva || "media";
  const dur = Math.max(5, Number(task?.duracion_est_min || 30));
  const pendingSubs = (subtasks || []).filter((s) => s.estado !== "completada" && s.estado !== "archivada");
  const category = inferTaskCategory(task, listObj);
  const specific = buildSpecificDecision(category, task, pendingSubs, context);
  const isVital = category === "rutina_vital";
  const timeCap = context.maxMin ? Number(context.maxMin) : null;
  const timeMismatch = timeCap && dur > timeCap;

  let verdictBadge = specific.verdictBadge;
  let verdictTitle = specific.verdictTitle;
  let verdictDesc = specific.verdictDesc;
  let tools = specific.tools;
  let steps = specific.steps;
  let timerMin = specific.timerMin;
  let regulation = null;

  if (emo !== "Estable") {
    const proto = EMOTION_PROTOCOLS[emo];
    if (proto) {
      regulation = {
        estado: emo,
        badge: proto.badge,
        title: proto.title,
        guide: proto.guide,
        timerMin: proto.timerMin
      };
      if (isVital) {
        verdictBadge = `${proto.badge} · Prioridad Vital`;
        verdictDesc = `Estás ${emo.toLowerCase()}, pero esta tarea es de cuidado vital: hazla primero de forma suave y luego aplica regulación (${proto.guide}).`;
        timerMin = Math.min(20, timerMin);
      } else if (carga === "alta" || emo === "Cansado" || emo === "Enojado" || emo === "Ansioso") {
        verdictBadge = proto.badge;
        verdictTitle = `${proto.title} → luego "${task?.titulo || "Tarea"}"`;
        verdictDesc = proto.desc;
        tools = proto.tools;
        steps = proto.steps;
        timerMin = proto.timerMin;
      } else {
        verdictBadge = `${proto.badge} · Paso ligero`;
        verdictDesc = `Estado ${emo}: regula ${proto.timerMin} min si lo necesitas o avanza solo 1 micro-paso ligero.`;
        timerMin = Math.min(15, timerMin);
      }
    }
  } else if (timeMismatch) {
    verdictDesc = `${specific.verdictDesc} (Nota: la tarea estima ${dur}m y elegiste ventana de ${timeCap}m; avanza solo el primer bloque de ${timeCap}m).`;
    timerMin = timeCap;
  }

  const centroMandoUrl = `https://beymarjhosrtcarrasquilla-hash.github.io/radar-centro-mando/?exec_area=${encodeURIComponent(specific.mandoArea)}&exec_title=${encodeURIComponent(task?.titulo || "")}&exec_task=${encodeURIComponent(task?.id || "")}&exec_emo=${encodeURIComponent(emo)}&exec_dur=${encodeURIComponent(String(dur))}`;

  return {
    category,
    categoryLabel: specific.categoryLabel,
    estado: emo,
    carga,
    duracionMin: dur,
    pendingSubCount: pendingSubs.length,
    timeMismatch: Boolean(timeMismatch),
    regulation,
    verdictBadge,
    verdictTitle,
    verdictDesc,
    tools,
    steps,
    timerMin,
    routeChain: specific.routeChain,
    centroMandoUrl
  };
}

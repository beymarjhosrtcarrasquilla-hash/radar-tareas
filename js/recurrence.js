/**
 * Motor de recurrencia en cliente (vista previa y cálculo local).
 * Soporta: semanal_horarios (Mar-Vie 06:20 vs Sáb-Lun 08:10), diaria, cada_n_dias, mensual.
 */
const DAY_KEYS = ["dom", "lun", "mar", "mie", "jue", "vie", "sab"];
const DAY_LABELS = {
  lun: "Lun", mar: "Mar", mie: "Mié", jue: "Jue", vie: "Vie", sab: "Sáb", dom: "Dom"
};

export function describeRecurrence(rec) {
  if (!rec || typeof rec !== "object" || !rec.tipo) return "";
  if (rec.tipo === "semanal_horarios" && rec.horarios) {
    const entries = Object.entries(rec.horarios).filter(([, v]) => Boolean(v));
    if (!entries.length) return "Semanal";
    const byHour = {};
    for (const [d, h] of entries) {
      byHour[h] = byHour[h] || [];
      byHour[h].push(DAY_LABELS[d] || d);
    }
    return Object.entries(byHour)
      .map(([h, ds]) => `${ds.join("/")} ${h}`)
      .join(" · ");
  }
  if (rec.tipo === "diaria") return `Diaria${rec.hora ? ` · ${rec.hora}` : ""}`;
  if (rec.tipo === "cada_n_dias") return `Cada ${rec.intervalo || 2} días${rec.hora ? ` · ${rec.hora}` : ""}`;
  if (rec.tipo === "mensual") return `Mensual (día ${rec.dia_mes || 1})${rec.hora ? ` · ${rec.hora}` : ""}`;
  return "Recurrente";
}

export function computeNextOccurrence(rec, fromDateStr) {
  if (!rec || !rec.tipo) return null;
  const base = fromDateStr ? new Date(`${fromDateStr}T12:00:00`) : new Date();
  const next = new Date(base);

  if (rec.tipo === "semanal_horarios" && rec.horarios) {
    for (let i = 1; i <= 7; i++) {
      const candidate = new Date(base);
      candidate.setDate(base.getDate() + i);
      const key = DAY_KEYS[candidate.getDay()];
      if (rec.horarios[key]) {
        return {
          fecha: candidate.toISOString().slice(0, 10),
          hora: rec.horarios[key]
        };
      }
    }
  }
  if (rec.tipo === "diaria") {
    next.setDate(base.getDate() + 1);
    return { fecha: next.toISOString().slice(0, 10), hora: rec.hora || null };
  }
  if (rec.tipo === "cada_n_dias") {
    next.setDate(base.getDate() + Math.max(1, Number(rec.intervalo || 2)));
    return { fecha: next.toISOString().slice(0, 10), hora: rec.hora || null };
  }
  if (rec.tipo === "mensual") {
    next.setMonth(base.getMonth() + 1);
    if (rec.dia_mes) next.setDate(Math.min(28, Math.max(1, Number(rec.dia_mes))));
    return { fecha: next.toISOString().slice(0, 10), hora: rec.hora || null };
  }
  return null;
}

export function getLocalTodayISO(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function isRecurringTask(task) {
  return Boolean(task && task.recurrencia && typeof task.recurrencia === "object" && task.recurrencia.tipo);
}

export function isTaskScheduledForFutureCycle(task, todayStr = getLocalTodayISO()) {
  if (!isRecurringTask(task)) return false;
  return Boolean(task.fecha_recordatorio && task.fecha_recordatorio > todayStr);
}

function formatTime12Short(hhmm) {
  if (!hhmm) return "";
  const [hStr, mStr] = String(hhmm).slice(0, 5).split(":");
  const h = Number(hStr);
  if (Number.isNaN(h)) return String(hhmm).slice(0, 5);
  const suffix = h >= 12 ? "p. m." : "a. m.";
  const h12 = h % 12 || 12;
  return `${h12}:${mStr} ${suffix}`;
}

function formatFutureDateLabel(dateStr, todayStr) {
  if (!dateStr) return "";
  const today = new Date(`${todayStr}T12:00:00`);
  const target = new Date(`${dateStr}T12:00:00`);
  const diffDays = Math.round((target.getTime() - today.getTime()) / 86400000);
  if (diffDays === 1) return "mañana";
  if (diffDays === 0) return "hoy";
  return target.toLocaleDateString("es-CO", { weekday: "short", day: "numeric", month: "short" });
}

export function formatResetHint(task, parentTask = null, todayStr = getLocalTodayISO()) {
  if (!task) return "";
  const rec = task.recurrencia;
  if (rec && typeof rec === "object" && rec.tipo) {
    const nextDate = task.fecha_recordatorio && task.fecha_recordatorio > todayStr
      ? task.fecha_recordatorio
      : (computeNextOccurrence(rec, todayStr)?.fecha || "");
    const nextTime = task.hora_recordatorio || rec.hora || "";
    const dateLbl = formatFutureDateLabel(nextDate, todayStr);
    const timeLbl = nextTime ? ` · ${formatTime12Short(nextTime)}` : "";
    if (rec.tipo === "cada_n_dias") {
      return `Se restablece ${dateLbl || `en ${rec.intervalo || 2} días`}${timeLbl} (cada ${rec.intervalo || 2} días)`;
    }
    if (rec.tipo === "mensual") {
      return `Se restablece ${dateLbl || `día ${rec.dia_mes || 1}`}${timeLbl} (mensual)`;
    }
    if (rec.tipo === "semanal_horarios") {
      return `Se restablece ${dateLbl || "en su próximo día"}${timeLbl} (rutina)`;
    }
    return `Se restablece ${dateLbl || "mañana"}${timeLbl} (diaria)`;
  }

  if (parentTask && isRecurringTask(parentTask)) {
    const pDate = parentTask.fecha_recordatorio && parentTask.fecha_recordatorio > todayStr
      ? formatFutureDateLabel(parentTask.fecha_recordatorio, todayStr)
      : "al siguiente ciclo";
    const pTime = parentTask.hora_recordatorio ? ` · ${formatTime12Short(parentTask.hora_recordatorio)}` : "";
    return `Se restablece con "${parentTask.titulo}" (${pDate}${pTime})`;
  }

  return "Sin ciclo · Se restablece solo al desmarcar o reprogramar";
}

export function buildPresetRutinaDiferenciada(marVie = "06:20", sabLun = "08:10") {
  return {
    tipo: "semanal_horarios",
    zona_horaria: "America/Bogota",
    horarios: {
      lun: sabLun,
      mar: marVie,
      mie: marVie,
      jue: marVie,
      vie: marVie,
      sab: sabLun,
      dom: sabLun
    }
  };
}

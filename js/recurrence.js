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

const STORAGE_KEY = "radar_tareas_notifs_enabled";
const FIRED_KEY = "radar_tareas_notifs_fired_v1";

let activeTimers = [];
let toastFn = () => {};

function isEnabled() {
  return localStorage.getItem(STORAGE_KEY) !== "0";
}

function setEnabled(val) {
  localStorage.setItem(STORAGE_KEY, val ? "1" : "0");
}

function getTodayBogotaISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function readFired() {
  try {
    return JSON.parse(sessionStorage.getItem(FIRED_KEY) || "{}");
  } catch {
    return {};
  }
}

function markFired(key) {
  try {
    const map = readFired();
    map[key] = Date.now();
    sessionStorage.setItem(FIRED_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

async function showLocalNotification(task) {
  const title = `⏰ ${task.titulo}`;
  const area = task.area_marco && task.area_marco !== "General" ? ` · ${task.area_marco}` : "";
  const body = `Recordatorio programado (${String(task.hora_recordatorio || "").slice(0, 5)})${area}`;
  const mapUrl = `https://beymarjhosrtcarrasquilla-hash.github.io/radar-centro-mando/?exec_area=${encodeURIComponent(task.area_marco || "General")}&exec_title=${encodeURIComponent(task.titulo)}&exec_task=${encodeURIComponent(task.id)}`;

  try {
    if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.ready;
      if (reg && typeof reg.showNotification === "function") {
        await reg.showNotification(title, {
          body,
          icon: "icon-192.png",
          badge: "icon-192.png",
          tag: `radar-task-${task.id}`,
          data: { url: "./", mapUrl }
        });
        return;
      }
    }
    if ("Notification" in window && Notification.permission === "granted") {
      new Notification(title, { body, icon: "icon-192.png", tag: `radar-task-${task.id}` });
    }
  } catch {
    // ignore notification errors
  }
}

export function updateNotifButton() {
  const btn = document.getElementById("btnNotifs");
  if (!btn) return;
  const span = btn.querySelector("span") || btn;

  if (!("Notification" in window)) {
    btn.classList.remove("notif-on");
    span.textContent = "🔕 Sin soporte";
    btn.title = "Este navegador no soporta Notification API";
    return;
  }

  const perm = Notification.permission;
  if (perm === "granted" && isEnabled()) {
    btn.classList.add("notif-on");
    span.textContent = "🔔 Avisos ON";
    btn.title = "Notificaciones locales activas (clic para pausar)";
  } else if (perm === "denied") {
    btn.classList.remove("notif-on");
    span.textContent = "🔕 Bloqueado";
    btn.title = "Permiso denegado en el navegador";
  } else {
    btn.classList.remove("notif-on");
    span.textContent = "🔔 Avisos";
    btn.title = "Activar avisos locales de recordatorios";
  }
}

export function scheduleTodayReminders(tareas) {
  activeTimers.forEach((id) => clearTimeout(id));
  activeTimers = [];

  if (!("Notification" in window) || Notification.permission !== "granted" || !isEnabled()) {
    return 0;
  }

  const hoy = getTodayBogotaISO();
  const nowMs = Date.now();
  const fired = readFired();
  let scheduledCount = 0;

  for (const t of tareas || []) {
    if (t.parent_id || t.estado === "completada" || t.estado === "archivada") continue;
    if (t.fecha_recordatorio !== hoy || !t.hora_recordatorio) continue;

    const hhmm = String(t.hora_recordatorio).slice(0, 5);
    const [hh, mm] = hhmm.split(":").map(Number);
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) continue;

    const target = new Date();
    target.setHours(hh, mm, 0, 0);
    const delayMs = target.getTime() - nowMs;
    const fireKey = `${t.id}_${hoy}_${hhmm}`;

    if (delayMs >= -60000 && delayMs <= 86400000 && !fired[fireKey]) {
      const wait = Math.max(500, delayMs);
      const timerId = setTimeout(() => {
        markFired(fireKey);
        showLocalNotification(t);
      }, wait);
      activeTimers.push(timerId);
      scheduledCount++;
    }
  }
  return scheduledCount;
}

export function initNotifications({ onToast, getTasks }) {
  if (typeof onToast === "function") toastFn = onToast;
  updateNotifButton();

  const btn = document.getElementById("btnNotifs");
  if (!btn) return;

  btn.addEventListener("click", async () => {
    if (!("Notification" in window)) {
      toastFn("Tu navegador no soporta notificaciones locales");
      return;
    }

    if (Notification.permission === "denied") {
      toastFn("Notificaciones bloqueadas en ajustes del navegador");
      updateNotifButton();
      return;
    }

    if (Notification.permission === "default") {
      const res = await Notification.requestPermission();
      if (res === "granted") {
        setEnabled(true);
        const cnt = scheduleTodayReminders(typeof getTasks === "function" ? getTasks() : []);
        toastFn(`Avisos activados (${cnt} programado${cnt === 1 ? "" : "s"} hoy)`);
      } else {
        toastFn("Permiso de notificaciones no concedido");
      }
      updateNotifButton();
      return;
    }

    const nextState = !isEnabled();
    setEnabled(nextState);
    updateNotifButton();
    if (nextState) {
      const cnt = scheduleTodayReminders(typeof getTasks === "function" ? getTasks() : []);
      toastFn(`Avisos reanudados (${cnt} para hoy)`);
    } else {
      scheduleTodayReminders([]);
      toastFn("Avisos pausados en este dispositivo");
    }
  });
}

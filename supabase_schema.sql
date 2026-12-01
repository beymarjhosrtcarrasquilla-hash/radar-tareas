-- ============================================================================
-- APP PROPIA DE TAREAS Y PROYECTOS (radar-tareas) — ESQUEMA SUPABASE v1
-- Proyecto: tubvnxcuwtnyfckkqtpk (Sin conflicto con tablas barberia/*)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. TABLA: listas (Pestañas / Categorías dinámicas)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.listas (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    nombre      TEXT NOT NULL CHECK (char_length(trim(nombre)) BETWEEN 1 AND 60),
    slug        TEXT NOT NULL CHECK (char_length(trim(slug)) BETWEEN 1 AND 60),
    icono       TEXT NOT NULL DEFAULT 'list',
    color       TEXT NOT NULL DEFAULT '#3B82F6',
    orden       INTEGER NOT NULL DEFAULT 100,
    es_sistema  BOOLEAN NOT NULL DEFAULT false,
    archivada   BOOLEAN NOT NULL DEFAULT false,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_listas_user_orden
    ON public.listas (user_id, archivada, orden);

-- ----------------------------------------------------------------------------
-- 2. TABLA: tareas (Tareas raíz y Subtareas auto-referenciadas)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tareas (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id               UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    lista_id              UUID NOT NULL REFERENCES public.listas(id) ON DELETE RESTRICT,
    parent_id             UUID REFERENCES public.tareas(id) ON DELETE CASCADE,

    titulo                TEXT NOT NULL CHECK (char_length(trim(titulo)) BETWEEN 1 AND 240),
    notas                 TEXT DEFAULT '',
    estado                TEXT NOT NULL DEFAULT 'pendiente'
                          CHECK (estado IN ('pendiente', 'en_progreso', 'completada', 'archivada')),

    -- Prioridad y Foco
    es_destacada          BOOLEAN NOT NULL DEFAULT false,
    prioridad_manual      SMALLINT NOT NULL DEFAULT 3 CHECK (prioridad_manual BETWEEN 1 AND 4),
    orden                 INTEGER NOT NULL DEFAULT 100,

    -- Motor de Tiempo (Sin ambigüedad)
    fecha_recordatorio    DATE,
    hora_recordatorio     TIME,
    fecha_limite          TIMESTAMPTZ,
    recurrencia           JSONB,

    -- Progreso jerárquico
    progreso_pct          SMALLINT NOT NULL DEFAULT 0 CHECK (progreso_pct BETWEEN 0 AND 100),
    auto_completar_padre  BOOLEAN NOT NULL DEFAULT true,

    -- Marco de Decisión
    area_marco            TEXT NOT NULL DEFAULT 'General'
                          CHECK (area_marco IN (
                              'Estudio', 'ON RAD4R', 'Trabajo / GN 125',
                              'Música', 'Amigos', 'Deporte', 'Tiempo Libre', 'General'
                          )),
    carga_cognitiva       TEXT NOT NULL DEFAULT 'media'
                          CHECK (carga_cognitiva IN ('baja', 'media', 'alta')),
    estados_compatibles   TEXT[] NOT NULL DEFAULT ARRAY['Estable'],
    duracion_est_min      INTEGER DEFAULT 30 CHECK (duracion_est_min IS NULL OR duracion_est_min > 0),
    tipo_bloque           TEXT DEFAULT 'tarea',
    es_cuidado_vital      BOOLEAN NOT NULL DEFAULT false,
    franja_sugerida       TEXT,

    -- Trazabilidad
    origen                TEXT NOT NULL DEFAULT 'pwa'
                          CHECK (origen IN ('pwa', 'radar', 'gemini', 'migracion')),
    completada_at         TIMESTAMPTZ,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_no_self_parent CHECK (parent_id IS DISTINCT FROM id)
);

CREATE INDEX IF NOT EXISTS idx_tareas_vista_hoy
    ON public.tareas (user_id, estado, es_destacada, fecha_recordatorio, fecha_limite)
    WHERE estado <> 'archivada';

CREATE INDEX IF NOT EXISTS idx_tareas_lista_parent_orden
    ON public.tareas (user_id, lista_id, parent_id, orden)
    WHERE estado <> 'archivada';

CREATE INDEX IF NOT EXISTS idx_tareas_parent_id
    ON public.tareas (parent_id)
    WHERE parent_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tareas_marco_filtro
    ON public.tareas (user_id, area_marco, carga_cognitiva, duracion_est_min)
    WHERE estado IN ('pendiente', 'en_progreso');

CREATE INDEX IF NOT EXISTS idx_tareas_estados_compatibles_gin
    ON public.tareas USING GIN (estados_compatibles);

-- ----------------------------------------------------------------------------
-- 3. TABLA: historial_eventos (Auditoría y trazabilidad IA)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.historial_eventos (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id           UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    tarea_id          UUID REFERENCES public.tareas(id) ON DELETE SET NULL,
    tipo_evento       TEXT NOT NULL CHECK (tipo_evento IN (
                          'creada', 'actualizada', 'completada', 'reabierta',
                          'movida_lista', 'archivada', 'recurrencia_programada'
                      )),
    actor             TEXT NOT NULL DEFAULT 'ceo_pwa'
                      CHECK (actor IN ('ceo_pwa', 'radar_bot', 'gemini_cio', 'sistema_trigger')),
    payload_anterior  JSONB,
    payload_nuevo     JSONB,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_historial_user_fecha
    ON public.historial_eventos (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_historial_tarea
    ON public.historial_eventos (tarea_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 4. TRIGGERS Y FUNCIONES AUTOMÁTICAS
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_listas_updated_at ON public.listas;
CREATE TRIGGER trg_listas_updated_at
    BEFORE UPDATE ON public.listas
    FOR EACH ROW EXECUTE FUNCTION public.fn_set_updated_at();

DROP TRIGGER IF EXISTS trg_tareas_updated_at ON public.tareas;
CREATE TRIGGER trg_tareas_updated_at
    BEFORE UPDATE ON public.tareas
    FOR EACH ROW EXECUTE FUNCTION public.fn_set_updated_at();

CREATE OR REPLACE FUNCTION public.fn_recalcular_progreso_padre()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_parent_id UUID;
    v_total INTEGER;
    v_completadas INTEGER;
    v_pct SMALLINT;
    v_auto BOOLEAN;
    v_estado_actual TEXT;
BEGIN
    v_parent_id := COALESCE(NEW.parent_id, OLD.parent_id);
    IF v_parent_id IS NULL THEN
        RETURN NULL;
    END IF;

    SELECT auto_completar_padre, estado
    INTO v_auto, v_estado_actual
    FROM public.tareas
    WHERE id = v_parent_id;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    SELECT
        COUNT(*) FILTER (WHERE estado <> 'archivada'),
        COUNT(*) FILTER (WHERE estado = 'completada')
    INTO v_total, v_completadas
    FROM public.tareas
    WHERE parent_id = v_parent_id;

    IF v_total = 0 THEN
        v_pct := 0;
    ELSE
        v_pct := ROUND((v_completadas * 100.0) / v_total)::SMALLINT;
    END IF;

    UPDATE public.tareas
    SET
        progreso_pct = v_pct,
        estado = CASE
            WHEN v_auto AND v_total > 0 AND v_completadas = v_total THEN 'completada'
            WHEN v_estado_actual = 'completada' AND v_completadas < v_total THEN 'en_progreso'
            WHEN v_estado_actual = 'pendiente' AND v_completadas > 0 AND v_completadas < v_total THEN 'en_progreso'
            ELSE v_estado_actual
        END,
        completada_at = CASE
            WHEN v_auto AND v_total > 0 AND v_completadas = v_total THEN COALESCE(completada_at, NOW())
            WHEN v_estado_actual = 'completada' AND v_completadas < v_total THEN NULL
            ELSE completada_at
        END
    WHERE id = v_parent_id;

    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_tareas_recalcular_progreso ON public.tareas;
CREATE TRIGGER trg_tareas_recalcular_progreso
    AFTER INSERT OR UPDATE OF estado, parent_id OR DELETE ON public.tareas
    FOR EACH ROW EXECUTE FUNCTION public.fn_recalcular_progreso_padre();

CREATE OR REPLACE FUNCTION public.fn_auditar_tarea()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_tipo TEXT;
    v_actor TEXT;
BEGIN
    v_actor := COALESCE(NULLIF(current_setting('app.current_actor', true), ''), 'ceo_pwa');
    IF v_actor NOT IN ('ceo_pwa', 'radar_bot', 'gemini_cio', 'sistema_trigger') THEN
        v_actor := 'ceo_pwa';
    END IF;

    IF TG_OP = 'INSERT' THEN
        v_tipo := 'creada';
        INSERT INTO public.historial_eventos (user_id, tarea_id, tipo_evento, actor, payload_nuevo)
        VALUES (NEW.user_id, NEW.id, v_tipo, v_actor, to_jsonb(NEW));
        RETURN NEW;
    ELSIF TG_OP = 'UPDATE' THEN
        IF OLD.lista_id IS DISTINCT FROM NEW.lista_id THEN
            v_tipo := 'movida_lista';
        ELSIF OLD.estado <> 'completada' AND NEW.estado = 'completada' THEN
            v_tipo := 'completada';
        ELSIF OLD.estado = 'completada' AND NEW.estado <> 'completada' THEN
            v_tipo := 'reabierta';
        ELSIF OLD.estado <> 'archivada' AND NEW.estado = 'archivada' THEN
            v_tipo := 'archivada';
        ELSE
            v_tipo := 'actualizada';
        END IF;

        IF OLD.titulo IS DISTINCT FROM NEW.titulo
           OR OLD.estado IS DISTINCT FROM NEW.estado
           OR OLD.lista_id IS DISTINCT FROM NEW.lista_id
           OR OLD.es_destacada IS DISTINCT FROM NEW.es_destacada
           OR OLD.fecha_recordatorio IS DISTINCT FROM NEW.fecha_recordatorio
           OR OLD.fecha_limite IS DISTINCT FROM NEW.fecha_limite THEN
            INSERT INTO public.historial_eventos (
                user_id, tarea_id, tipo_evento, actor, payload_anterior, payload_nuevo
            )
            VALUES (
                NEW.user_id, NEW.id, v_tipo, v_actor,
                jsonb_build_object('estado', OLD.estado, 'lista_id', OLD.lista_id, 'progreso_pct', OLD.progreso_pct),
                jsonb_build_object('estado', NEW.estado, 'lista_id', NEW.lista_id, 'progreso_pct', NEW.progreso_pct)
            );
        END IF;
        RETURN NEW;
    END IF;

    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_tareas_auditoria ON public.tareas;
CREATE TRIGGER trg_tareas_auditoria
    AFTER INSERT OR UPDATE ON public.tareas
    FOR EACH ROW EXECUTE FUNCTION public.fn_auditar_tarea();

-- ----------------------------------------------------------------------------
-- 5. ROW LEVEL SECURITY (RLS) — BLINDAJE PERSONAL SIN LOGIN MANUAL
-- ----------------------------------------------------------------------------
ALTER TABLE public.listas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tareas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.historial_eventos ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "listas_select_own" ON public.listas;
CREATE POLICY "listas_select_own" ON public.listas
    FOR SELECT USING (user_id = 'ecefb681-a02f-4619-a33c-548da88c27f8'::uuid OR auth.uid() = user_id);
DROP POLICY IF EXISTS "listas_insert_own" ON public.listas;
CREATE POLICY "listas_insert_own" ON public.listas
    FOR INSERT WITH CHECK (user_id = 'ecefb681-a02f-4619-a33c-548da88c27f8'::uuid OR auth.uid() = user_id);
DROP POLICY IF EXISTS "listas_update_own" ON public.listas;
CREATE POLICY "listas_update_own" ON public.listas
    FOR UPDATE
    USING (user_id = 'ecefb681-a02f-4619-a33c-548da88c27f8'::uuid OR auth.uid() = user_id)
    WITH CHECK (user_id = 'ecefb681-a02f-4619-a33c-548da88c27f8'::uuid OR auth.uid() = user_id);
DROP POLICY IF EXISTS "listas_delete_own" ON public.listas;

DROP POLICY IF EXISTS "tareas_select_own" ON public.tareas;
CREATE POLICY "tareas_select_own" ON public.tareas
    FOR SELECT USING (user_id = 'ecefb681-a02f-4619-a33c-548da88c27f8'::uuid OR auth.uid() = user_id);
DROP POLICY IF EXISTS "tareas_insert_own" ON public.tareas;
CREATE POLICY "tareas_insert_own" ON public.tareas
    FOR INSERT WITH CHECK (user_id = 'ecefb681-a02f-4619-a33c-548da88c27f8'::uuid OR auth.uid() = user_id);
DROP POLICY IF EXISTS "tareas_update_own" ON public.tareas;
CREATE POLICY "tareas_update_own" ON public.tareas
    FOR UPDATE
    USING (user_id = 'ecefb681-a02f-4619-a33c-548da88c27f8'::uuid OR auth.uid() = user_id)
    WITH CHECK (user_id = 'ecefb681-a02f-4619-a33c-548da88c27f8'::uuid OR auth.uid() = user_id);

DROP POLICY IF EXISTS "historial_select_own" ON public.historial_eventos;
CREATE POLICY "historial_select_own" ON public.historial_eventos
    FOR SELECT USING (user_id = 'ecefb681-a02f-4619-a33c-548da88c27f8'::uuid OR auth.uid() = user_id);
DROP POLICY IF EXISTS "historial_insert_own" ON public.historial_eventos;
CREATE POLICY "historial_insert_own" ON public.historial_eventos
    FOR INSERT WITH CHECK (user_id = 'ecefb681-a02f-4619-a33c-548da88c27f8'::uuid OR auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 6. RPCs SEGUROS PARA OPERACIONES COMPUESTAS
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_inicializar_listas_usuario()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := COALESCE(auth.uid(), 'ecefb681-a02f-4619-a33c-548da88c27f8'::uuid);
BEGIN

    INSERT INTO public.listas (user_id, nombre, slug, icono, color, orden, es_sistema)
    VALUES
        (v_uid, 'Rutina', 'rutina', 'repeat', '#10B981', 100, true),
        (v_uid, 'Estudio', 'estudio', 'book-open', '#3B82F6', 200, true),
        (v_uid, 'Trabajo / Vibe Coding', 'trabajo-vibe-coding', 'code-2', '#8B5CF6', 300, true),
        (v_uid, 'ON RAD4R', 'on-rad4r', 'flame', '#EF4444', 400, true),
        (v_uid, 'Pendientes', 'pendientes', 'inbox', '#F59E0B', 500, true),
        (v_uid, 'Autoaprendizaje', 'autoaprendizaje', 'sparkles', '#06B6D4', 600, true)
    ON CONFLICT (user_id, slug) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_mover_tarea_lista(
    p_tarea_id UUID,
    p_nueva_lista_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := COALESCE(auth.uid(), 'ecefb681-a02f-4619-a33c-548da88c27f8'::uuid);
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.listas WHERE id = p_nueva_lista_id AND user_id = v_uid) THEN
        RAISE EXCEPTION 'Lista destino no válida o sin permisos';
    END IF;
    UPDATE public.tareas
    SET lista_id = p_nueva_lista_id
    WHERE (id = p_tarea_id OR parent_id = p_tarea_id)
      AND user_id = v_uid;
END;
$$;

-- 6.3 Completar tarea (con soporte de recurrencia semanal_horarios, diaria, cada_n_dias, mensual)
CREATE OR REPLACE FUNCTION public.rpc_completar_tarea(
    p_tarea_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := COALESCE(auth.uid(), 'ecefb681-a02f-4619-a33c-548da88c27f8'::uuid);
    v_t RECORD;
    v_rec JSONB;
    v_tipo TEXT;
    v_base_date DATE;
    v_next_date DATE;
    v_next_time TIME;
    v_horarios JSONB;
    v_dow INTEGER;
    v_day_key TEXT;
    v_keys TEXT[] := ARRAY['dom', 'lun', 'mar', 'mie', 'jue', 'vie', 'sab'];
    v_i INTEGER;
    v_intervalo INTEGER;
    v_dia_mes INTEGER;
BEGIN
    SELECT * INTO v_t FROM public.tareas WHERE id = p_tarea_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Tarea no encontrada';
    END IF;
    IF v_t.user_id <> v_uid THEN
        RAISE EXCEPTION 'Sin permisos';
    END IF;

    v_rec := v_t.recurrencia;
    IF v_rec IS NULL OR jsonb_typeof(v_rec) <> 'object' OR NOT (v_rec ? 'tipo') THEN
        UPDATE public.tareas
        SET estado = 'completada',
            completada_at = NOW(),
            progreso_pct = CASE WHEN progreso_pct = 0 THEN 100 ELSE progreso_pct END
        WHERE id = p_tarea_id;
        RETURN jsonb_build_object('ok', true, 'recurrente', false, 'estado', 'completada');
    END IF;

    v_tipo := v_rec->>'tipo';
    v_base_date := GREATEST(COALESCE(v_t.fecha_recordatorio, CURRENT_DATE), CURRENT_DATE);
    v_next_date := v_base_date + 1;
    v_next_time := v_t.hora_recordatorio;

    IF v_tipo = 'semanal_horarios' THEN
        v_horarios := COALESCE(v_rec->'horarios', '{}'::jsonb);
        FOR v_i IN 1..7 LOOP
            v_next_date := v_base_date + v_i;
            v_dow := EXTRACT(DOW FROM v_next_date)::INTEGER; -- 0=dom..6=sab
            v_day_key := v_keys[v_dow + 1];
            IF v_horarios ? v_day_key AND COALESCE(v_horarios->>v_day_key, '') <> '' THEN
                v_next_time := (v_horarios->>v_day_key)::TIME;
                EXIT;
            END IF;
        END LOOP;
    ELSIF v_tipo = 'diaria' THEN
        v_next_date := v_base_date + 1;
        IF COALESCE(v_rec->>'hora', '') <> '' THEN
            v_next_time := (v_rec->>'hora')::TIME;
        END IF;
    ELSIF v_tipo = 'cada_n_dias' THEN
        v_intervalo := GREATEST(COALESCE((v_rec->>'intervalo')::INTEGER, 2), 1);
        v_next_date := v_base_date + v_intervalo;
        IF COALESCE(v_rec->>'hora', '') <> '' THEN
            v_next_time := (v_rec->>'hora')::TIME;
        END IF;
    ELSIF v_tipo = 'mensual' THEN
        v_dia_mes := LEAST(GREATEST(COALESCE((v_rec->>'dia_mes')::INTEGER, EXTRACT(DAY FROM v_base_date)::INTEGER), 1), 28);
        v_next_date := (date_trunc('month', v_base_date) + INTERVAL '1 month')::DATE + (v_dia_mes - 1);
        IF COALESCE(v_rec->>'hora', '') <> '' THEN
            v_next_time := (v_rec->>'hora')::TIME;
        END IF;
    END IF;

    UPDATE public.tareas
    SET estado = 'pendiente',
        fecha_recordatorio = v_next_date,
        hora_recordatorio = v_next_time,
        completada_at = NULL
    WHERE id = p_tarea_id;

    INSERT INTO public.historial_eventos (user_id, tarea_id, tipo_evento, actor, payload_anterior, payload_nuevo)
    VALUES (
        v_t.user_id,
        p_tarea_id,
        'recurrencia_programada',
        'sistema_trigger',
        jsonb_build_object('fecha_recordatorio', v_t.fecha_recordatorio, 'hora_recordatorio', v_t.hora_recordatorio),
        jsonb_build_object('fecha_recordatorio', v_next_date, 'hora_recordatorio', v_next_time)
    );

    RETURN jsonb_build_object(
        'ok', true,
        'recurrente', true,
        'proxima_fecha', v_next_date,
        'proxima_hora', v_next_time
    );
END;
$$;

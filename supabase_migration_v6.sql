-- ============================================================================
-- MIGRACIÓN v6.0 — radar-tareas (Supabase tubvnxcuwtnyfckkqtpk)
-- Aditiva y segura: no altera ni elimina columnas ni datos existentes.
-- ============================================================================

ALTER TABLE public.tareas
    ADD COLUMN IF NOT EXISTS duracion_est_min INTEGER DEFAULT 30,
    ADD COLUMN IF NOT EXISTS tipo_bloque TEXT DEFAULT 'tarea',
    ADD COLUMN IF NOT EXISTS es_cuidado_vital BOOLEAN DEFAULT false,
    ADD COLUMN IF NOT EXISTS franja_sugerida TEXT;

CREATE INDEX IF NOT EXISTS idx_tareas_tipo_bloque
    ON public.tareas (user_id, tipo_bloque, es_cuidado_vital)
    WHERE estado <> 'archivada';

import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

// Claves PUBLICAS únicamente (anon_key + RLS acotado al user_id fijo personal).
// Prohibido incluir service_role en frontend.
export const SUPABASE_URL = "https://tubvnxcuwtnyfckkqtpk.supabase.co";
export const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InR1YnZueGN1d3RueWZja2txdHBrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU3NjkzOTAsImV4cCI6MjExMTM0NTM5MH0.7iReGiJ1mBTrVJ3Fo5SgxpwZLybB3jmXbQgXO5ZJujo";
export const OWNER_USER_ID = "ecefb681-a02f-4619-a33c-548da88c27f8";

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false
  }
});

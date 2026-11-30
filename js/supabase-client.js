import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

// Claves PUBLICAS únicamente (anon_key + RLS estricto por auth.uid()).
// Prohibido incluir service_role en frontend.
export const SUPABASE_URL = "https://tubvnxcuwtnyfckkqtpk.supabase.co";
export const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InR1YnZueGN1d3RueWZja2txdHBrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU3NjkzOTAsImV4cCI6MjExMTM0NTM5MH0.7iReGiJ1mBTrVJ3Fo5SgxpwZLybB3jmXbQgXO5ZJujo";

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true
  }
});

export async function getSessionUser() {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data?.session?.user || null;
}

export async function signInWithPassword(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data.user;
}

export async function signOut() {
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}

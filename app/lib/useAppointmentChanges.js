"use client";

import { useEffect, useRef } from "react";
import { createClient } from "../../utils/supabase/client";

/* Calls onChange (debounced) whenever an appointment is added, changed or removed, for example when a session time
   is moved automatically after a late arrival, so open calendars show the new times without a page reload.
   Realtime is published for public.appointments (migration 20261216120000); RLS decides which rows each user hears
   about. As a fallback the calendars also refresh when the tab becomes visible again. */
export default function useAppointmentChanges(onChange, enabled = true) {
  const callback = useRef(onChange);
  useEffect(() => {
    callback.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!enabled) return undefined;
    let timer = null;
    const fire = () => {
      clearTimeout(timer);
      timer = setTimeout(() => callback.current?.(), 800);
    };
    const supabase = createClient();
    const channel = supabase
      .channel(`appointments-${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "appointments" }, fire)
      .subscribe();
    const onVisible = () => {
      if (document.visibilityState === "visible") fire();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      supabase.removeChannel(channel);
    };
  }, [enabled]);
}

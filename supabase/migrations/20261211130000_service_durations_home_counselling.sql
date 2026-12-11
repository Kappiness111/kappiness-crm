-- Session types and durations (clinic request, 11 Dec 2026):
--   Career guidance 60 min, Child & adolescent 60 min, Family and Couples counselling 120 min,
--   new Home counselling 120 min, Workshop / group session no longer offered (kept inactive for past bookings).
-- Data only, idempotent. Existing appointments keep their own times; new bookings use the new lengths.
UPDATE public.services SET duration_minutes = 60, updated_at = now() WHERE name = 'Career guidance';
UPDATE public.services SET duration_minutes = 60, updated_at = now() WHERE name = 'Child & adolescent';
UPDATE public.services SET duration_minutes = 120, updated_at = now() WHERE name IN ('Family counselling', 'Couples counselling');
UPDATE public.services SET is_active = false, updated_at = now() WHERE name = 'Workshop / group session';
INSERT INTO public.services (name, duration_minutes, buffer_minutes, is_active)
SELECT 'Home counselling', 120, 10, true
WHERE NOT EXISTS (SELECT 1 FROM public.services WHERE name = 'Home counselling');
UPDATE public.services SET duration_minutes = 120, is_active = true, updated_at = now() WHERE name = 'Home counselling';

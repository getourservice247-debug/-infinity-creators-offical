DROP TRIGGER IF EXISTS ai_knowledge_search_vector_update ON ai_knowledge_documents;
DROP FUNCTION IF EXISTS refresh_ai_knowledge_search_vector();
DROP INDEX IF EXISTS idx_ai_knowledge_search_vector;
ALTER TABLE ai_knowledge_documents DROP COLUMN IF EXISTS search_vector;

DROP TRIGGER IF EXISTS appointment_schedules_prevent_overlap_insert ON appointment_schedules;
DROP TRIGGER IF EXISTS appointment_schedules_prevent_overlap_update ON appointment_schedules;
DROP TRIGGER IF EXISTS appointment_slots_prevent_overlap_insert ON appointment_slots;
DROP TRIGGER IF EXISTS appointment_slots_prevent_overlap_update ON appointment_slots;
DROP TRIGGER IF EXISTS appointment_booking_history_insert ON appointment_bookings;
DROP TRIGGER IF EXISTS appointment_booking_history_update ON appointment_bookings;
DROP FUNCTION IF EXISTS prevent_appointment_schedule_overlap();
DROP FUNCTION IF EXISTS prevent_appointment_slot_overlap();
DROP FUNCTION IF EXISTS record_appointment_booking_history();

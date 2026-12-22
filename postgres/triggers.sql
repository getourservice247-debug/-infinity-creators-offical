CREATE OR REPLACE FUNCTION prevent_appointment_schedule_overlap()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_active = 1 AND EXISTS (
    SELECT 1 FROM appointment_schedules current
    WHERE current.id IS DISTINCT FROM NEW.id
      AND current.staff_id = NEW.staff_id
      AND current.weekday = NEW.weekday
      AND current.is_active = 1
      AND NEW.effective_from <= COALESCE(current.effective_to, '9999-12-31')
      AND COALESCE(NEW.effective_to, '9999-12-31') >= current.effective_from
      AND NEW.local_start_time < current.local_end_time
      AND NEW.local_end_time > current.local_start_time
  ) THEN
    RAISE EXCEPTION 'appointment schedule overlaps an existing schedule';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS appointment_schedules_prevent_overlap_insert ON appointment_schedules;
CREATE TRIGGER appointment_schedules_prevent_overlap_insert
BEFORE INSERT ON appointment_schedules
FOR EACH ROW EXECUTE FUNCTION prevent_appointment_schedule_overlap();

DROP TRIGGER IF EXISTS appointment_schedules_prevent_overlap_update ON appointment_schedules;
CREATE TRIGGER appointment_schedules_prevent_overlap_update
BEFORE UPDATE ON appointment_schedules
FOR EACH ROW EXECUTE FUNCTION prevent_appointment_schedule_overlap();

CREATE OR REPLACE FUNCTION prevent_appointment_slot_overlap()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM appointment_slots current
    WHERE current.id IS DISTINCT FROM NEW.id
      AND current.staff_id = NEW.staff_id
      AND current.starts_at_utc < NEW.ends_at_utc
      AND current.ends_at_utc > NEW.starts_at_utc
  ) THEN
    RAISE EXCEPTION 'appointment slot overlaps an existing slot';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS appointment_slots_prevent_overlap_insert ON appointment_slots;
CREATE TRIGGER appointment_slots_prevent_overlap_insert
BEFORE INSERT ON appointment_slots
FOR EACH ROW EXECUTE FUNCTION prevent_appointment_slot_overlap();

DROP TRIGGER IF EXISTS appointment_slots_prevent_overlap_update ON appointment_slots;
CREATE TRIGGER appointment_slots_prevent_overlap_update
BEFORE UPDATE ON appointment_slots
FOR EACH ROW EXECUTE FUNCTION prevent_appointment_slot_overlap();

CREATE OR REPLACE FUNCTION record_appointment_booking_history()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO appointment_booking_status_history (
      booking_id, previous_status, new_status,
      changed_by_identity_id, changed_by_administrator_id, note
    ) VALUES (
      NEW.id, NULL, NEW.status,
      NEW.updated_by_identity_id, NEW.updated_by_administrator_id, 'Booking created'
    );
  ELSIF OLD.status IS DISTINCT FROM NEW.status THEN
    INSERT INTO appointment_booking_status_history (
      booking_id, previous_status, new_status,
      changed_by_identity_id, changed_by_administrator_id, note
    ) VALUES (
      NEW.id, OLD.status, NEW.status,
      NEW.updated_by_identity_id, NEW.updated_by_administrator_id, NEW.staff_note
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS appointment_booking_history_insert ON appointment_bookings;
CREATE TRIGGER appointment_booking_history_insert
AFTER INSERT ON appointment_bookings
FOR EACH ROW EXECUTE FUNCTION record_appointment_booking_history();

DROP TRIGGER IF EXISTS appointment_booking_history_update ON appointment_bookings;
CREATE TRIGGER appointment_booking_history_update
AFTER UPDATE OF status ON appointment_bookings
FOR EACH ROW EXECUTE FUNCTION record_appointment_booking_history();

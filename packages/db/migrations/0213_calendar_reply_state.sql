SET LOCAL lock_timeout = '2s';

-- Earlier bookings stay ineligible. A disabled root can retain its digest so
-- disabling writes never requires changing an organizer already issued.
ALTER TABLE bookings
  ADD COLUMN calendar_reply_eligible boolean NOT NULL DEFAULT false,
  ADD COLUMN calendar_reply_token_digest text,
  ADD CONSTRAINT bookings_calendar_reply_token_check CHECK (
    (NOT calendar_reply_eligible OR calendar_reply_token_digest IS NOT NULL)
    AND (calendar_reply_token_digest IS NULL OR (
      rescheduled_from_id IS NULL AND calendar_reply_token_digest ~ '^[0-9a-f]{64}$'
    ))
  ) NOT VALID;

-- Validation is explicit, but this file's transaction retains the locks taken by ADD.
ALTER TABLE bookings VALIDATE CONSTRAINT bookings_calendar_reply_token_check;

CREATE UNIQUE INDEX bookings_calendar_reply_token_digest
  ON bookings (calendar_reply_token_digest) WHERE calendar_reply_token_digest IS NOT NULL;

ALTER TABLE booking_attendees
  ADD CONSTRAINT booking_attendees_booking_id_id_key UNIQUE (booking_id, id);

CREATE TABLE booking_attendee_replies (
  organization_id uuid NOT NULL,
  booking_root_id uuid NOT NULL,
  booking_id uuid NOT NULL,
  attendee_id uuid NOT NULL,
  partstat text NOT NULL CHECK (partstat IN ('ACCEPTED', 'DECLINED', 'TENTATIVE')),
  sequence integer NOT NULL CHECK (sequence >= 0),
  dtstamp timestamptz NOT NULL CHECK (isfinite(dtstamp)),
  received_at timestamptz NOT NULL CHECK (isfinite(received_at)),
  -- The current privacy contract discards inbound iCalendar COMMENT and all other free text.
  comment text CHECK (comment IS NULL),
  PRIMARY KEY (organization_id, booking_id, attendee_id),
  CONSTRAINT booking_attendee_replies_root_fkey
    FOREIGN KEY (booking_root_id, organization_id) REFERENCES bookings (id, organization_id)
    ON DELETE CASCADE,
  CONSTRAINT booking_attendee_replies_booking_fkey
    FOREIGN KEY (booking_id, organization_id) REFERENCES bookings (id, organization_id)
    ON DELETE CASCADE,
  CONSTRAINT booking_attendee_replies_attendee_fkey
    FOREIGN KEY (booking_id, attendee_id) REFERENCES booking_attendees (booking_id, id)
    ON DELETE CASCADE
);

CREATE INDEX booking_attendee_replies_root ON booking_attendee_replies (booking_root_id, organization_id);
CREATE INDEX booking_attendee_replies_attendee ON booking_attendee_replies (booking_id, attendee_id);

-- Digest the exact signed SMTP envelope recipient separately from the raw-body
-- digest, so a replay for another recipient has its own key without storing an alias.
CREATE TABLE calendar_reply_dedupe (
  body_digest text CHECK (body_digest ~ '^[0-9a-f]{64}$'),
  envelope_recipient_digest text CHECK (envelope_recipient_digest ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  PRIMARY KEY (body_digest, envelope_recipient_digest)
);

CREATE INDEX calendar_reply_dedupe_expires_at ON calendar_reply_dedupe (expires_at);

-- Existing receipts stay unknown. The snapshot identifies one REQUEST and
-- attendee without making another copy of the alias in the organizer address.
-- The explicit SMTP marker distinguishes a saved snapshot from a successful handoff.
ALTER TABLE booking_notifications
  ADD COLUMN calendar_reply_organization_id uuid,
  ADD COLUMN calendar_reply_booking_root_id uuid,
  ADD COLUMN calendar_reply_attendee_id uuid,
  ADD COLUMN calendar_reply_organizer_digest text,
  ADD COLUMN calendar_reply_sequence integer,
  ADD COLUMN calendar_reply_address text,
  ADD COLUMN calendar_reply_issued_at timestamptz,
  ADD COLUMN calendar_reply_smtp_accepted_at timestamptz,
  ADD CONSTRAINT booking_notifications_calendar_reply_snapshot_check CHECK (
    num_nonnulls(
      calendar_reply_organization_id, calendar_reply_booking_root_id, calendar_reply_attendee_id,
      calendar_reply_organizer_digest, calendar_reply_sequence, calendar_reply_address,
      calendar_reply_issued_at, calendar_reply_smtp_accepted_at
    ) = 0
    OR (
      calendar_reply_organization_id IS NOT NULL
      AND calendar_reply_booking_root_id IS NOT NULL
      AND calendar_reply_attendee_id IS NOT NULL
      AND calendar_reply_organizer_digest IS NOT NULL
      AND calendar_reply_organizer_digest ~ '^[0-9a-f]{64}$'
      AND calendar_reply_sequence IS NOT NULL AND calendar_reply_sequence >= 0
      AND calendar_reply_address IS NOT NULL AND octet_length(calendar_reply_address) BETWEEN 3 AND 254
      AND calendar_reply_address !~ '[[:space:][:cntrl:]]'
      AND calendar_reply_issued_at IS NOT NULL AND isfinite(calendar_reply_issued_at)
      AND recipient = 'attendee:' || calendar_reply_attendee_id::text
      AND kind IN ('confirmed', 'rescheduled')
      AND (calendar_reply_smtp_accepted_at IS NULL OR (
        outcome = 'sent' AND isfinite(calendar_reply_smtp_accepted_at)
        AND calendar_reply_smtp_accepted_at >= calendar_reply_issued_at
      ))
    )
  ) NOT VALID,
  ADD CONSTRAINT booking_notifications_calendar_reply_booking_fkey
    FOREIGN KEY (booking_id, calendar_reply_organization_id)
    REFERENCES bookings (id, organization_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
    NOT VALID,
  ADD CONSTRAINT booking_notifications_calendar_reply_root_fkey
    FOREIGN KEY (calendar_reply_booking_root_id, calendar_reply_organization_id)
    REFERENCES bookings (id, organization_id) ON DELETE SET NULL (calendar_reply_booking_root_id)
    DEFERRABLE INITIALLY DEFERRED NOT VALID,
  ADD CONSTRAINT booking_notifications_calendar_reply_attendee_fkey
    FOREIGN KEY (booking_id, calendar_reply_attendee_id)
    REFERENCES booking_attendees (booking_id, id) ON DELETE SET NULL (calendar_reply_attendee_id)
    DEFERRABLE INITIALLY DEFERRED NOT VALID;

ALTER TABLE booking_notifications VALIDATE CONSTRAINT booking_notifications_calendar_reply_snapshot_check;
ALTER TABLE booking_notifications VALIDATE CONSTRAINT booking_notifications_calendar_reply_booking_fkey;
ALTER TABLE booking_notifications VALIDATE CONSTRAINT booking_notifications_calendar_reply_root_fkey;
ALTER TABLE booking_notifications VALIDATE CONSTRAINT booking_notifications_calendar_reply_attendee_fkey;

-- Deleting an attendee or root removes its private issuance evidence. Retain
-- the existing delivery receipt and its manage-link hash with the surviving booking.
CREATE FUNCTION clear_booking_notification_calendar_reply_snapshot() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  NEW.calendar_reply_organization_id := NULL;
  NEW.calendar_reply_booking_root_id := NULL;
  NEW.calendar_reply_attendee_id := NULL;
  NEW.calendar_reply_organizer_digest := NULL;
  NEW.calendar_reply_sequence := NULL;
  NEW.calendar_reply_address := NULL;
  NEW.calendar_reply_issued_at := NULL;
  NEW.calendar_reply_smtp_accepted_at := NULL;
  RETURN NEW;
END $$;

CREATE TRIGGER booking_notifications_clear_calendar_reply_snapshot
  BEFORE UPDATE OF calendar_reply_booking_root_id, calendar_reply_attendee_id ON booking_notifications
  FOR EACH ROW WHEN (
    (OLD.calendar_reply_booking_root_id IS NOT NULL AND NEW.calendar_reply_booking_root_id IS NULL)
    OR (OLD.calendar_reply_attendee_id IS NOT NULL AND NEW.calendar_reply_attendee_id IS NULL)
  )
  EXECUTE FUNCTION clear_booking_notification_calendar_reply_snapshot();

CREATE INDEX booking_notifications_calendar_reply_root
  ON booking_notifications (calendar_reply_booking_root_id, calendar_reply_organization_id)
  WHERE calendar_reply_booking_root_id IS NOT NULL;

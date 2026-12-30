SET LOCAL lock_timeout = '5s';

-- One shared switch for every web and worker replica. NULL is disabled.
CREATE TABLE calendar_reply_enablement (
  singleton boolean PRIMARY KEY CHECK (singleton),
  generation uuid
);
INSERT INTO calendar_reply_enablement (singleton) VALUES (true);

-- Legacy receipts have no evidence of continuous enablement. Preserve replay
-- history and let the worker discard their payloads without opening them.
ALTER TABLE calendar_reply_spool ADD COLUMN enablement_generation uuid;

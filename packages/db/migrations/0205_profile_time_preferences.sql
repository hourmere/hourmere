ALTER TABLE profiles
  ADD COLUMN clock text NOT NULL DEFAULT 'auto',
  ADD COLUMN week_start text NOT NULL DEFAULT 'auto',
  ADD CONSTRAINT profiles_clock_check CHECK (clock IN ('auto', '12h', '24h')),
  ADD CONSTRAINT profiles_week_start_check CHECK (week_start IN ('auto', 'monday', 'sunday', 'saturday'));

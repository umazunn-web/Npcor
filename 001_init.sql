-- NPCMS single-database schema (PostgreSQL). National, state and LGA data live together;
-- every state-owned record carries state_id and is protected by Row-Level Security.
CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY, description text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE state (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code char(2) NOT NULL UNIQUE, name text NOT NULL UNIQUE, slug text NOT NULL UNIQUE,
  is_fct boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE lga (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state_id uuid NOT NULL REFERENCES state(id), name text NOT NULL, code text,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (state_id, name)
);
CREATE TABLE ward (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lga_id uuid NOT NULL REFERENCES lga(id), name text NOT NULL, code text,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (lga_id, name)
);
CREATE TABLE enumeration_area (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ward_id uuid NOT NULL REFERENCES ward(id), code text NOT NULL UNIQUE, name text,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lga_state_idx ON lga(state_id);
CREATE INDEX ward_lga_idx ON ward(lga_id);
CREATE INDEX ea_ward_idx ON enumeration_area(ward_id);

CREATE TABLE app_user (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id text NOT NULL UNIQUE,            -- registration number, e.g. NPC/ENM/2026/000012
  full_name text NOT NULL, email text, phone text, position text, photo_data text,
  password_hash text NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED','LOCKED')),
  must_change_password boolean NOT NULL DEFAULT true,
  mfa_enabled boolean NOT NULL DEFAULT false, mfa_secret_enc text,
  failed_logins int NOT NULL DEFAULT 0, locked_until timestamptz, last_login_at timestamptz,
  token_version int NOT NULL DEFAULT 0, password_changed_at timestamptz,
  registered_by text, created_by_id uuid REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX app_user_email_uq ON app_user (lower(email)) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX app_user_phone_uq ON app_user (phone) WHERE phone IS NOT NULL;

CREATE TABLE user_assignment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app_user(id),
  role_code text NOT NULL CHECK (role_code IN ('SUPER_ADMIN','STATE_ADMIN','LGA_OFFICER','WARD_SUPERVISOR','ENUMERATOR')),
  state_id uuid REFERENCES state(id), lga_id uuid REFERENCES lga(id), ward_id uuid REFERENCES ward(id), enumeration_area_id uuid REFERENCES enumeration_area(id),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ENDED')),
  starts_at timestamptz NOT NULL DEFAULT now(), ends_at timestamptz,
  assigned_by_id uuid REFERENCES app_user(id), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ua_user_idx ON user_assignment(user_id, status);
CREATE INDEX ua_state_idx ON user_assignment(state_id);
CREATE INDEX ua_lga_idx ON user_assignment(lga_id);
CREATE INDEX ua_ward_idx ON user_assignment(ward_id);
CREATE INDEX ua_ea_idx ON user_assignment(enumeration_area_id);
-- The database itself guarantees: one active assignment per user, and one responsible person per area.
CREATE UNIQUE INDEX ua_one_active_per_user ON user_assignment(user_id) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX ua_one_lga_officer ON user_assignment(lga_id) WHERE status = 'ACTIVE' AND role_code = 'LGA_OFFICER';
CREATE UNIQUE INDEX ua_one_ward_supervisor ON user_assignment(ward_id) WHERE status = 'ACTIVE' AND role_code = 'WARD_SUPERVISOR';
CREATE UNIQUE INDEX ua_one_enumerator ON user_assignment(enumeration_area_id) WHERE status = 'ACTIVE' AND role_code = 'ENUMERATOR';

CREATE TABLE counter (name text PRIMARY KEY, value bigint NOT NULL DEFAULT 0);

CREATE TABLE audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid, action text NOT NULL, entity_type text NOT NULL, entity_id text, state_id uuid,
  ip_address text, metadata jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_actor_idx ON audit_log(actor_user_id);
CREATE INDEX audit_entity_idx ON audit_log(entity_type, entity_id);
CREATE INDEX audit_state_idx ON audit_log(state_id);
CREATE INDEX audit_created_idx ON audit_log(created_at);

CREATE TABLE household (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_code text NOT NULL UNIQUE,
  state_id uuid NOT NULL REFERENCES state(id), lga_id uuid NOT NULL REFERENCES lga(id), ward_id uuid NOT NULL REFERENCES ward(id),
  enumeration_area_id uuid NOT NULL REFERENCES enumeration_area(id),
  community text, street text, building_number text, household_type text, head_name text NOT NULL, expected_members int,
  registration_date date NOT NULL DEFAULT CURRENT_DATE,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','UNDER_REVIEW','CORRECTION_REQUIRED','VERIFIED','REJECTED')),
  version int NOT NULL DEFAULT 1, created_by_id uuid NOT NULL REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hh_state_status_idx ON household(state_id, status);
CREATE INDEX hh_lga_idx ON household(lga_id);
CREATE INDEX hh_ward_idx ON household(ward_id);
CREATE INDEX hh_ea_idx ON household(enumeration_area_id);
CREATE INDEX hh_creator_idx ON household(created_by_id);

CREATE TABLE housing_characteristic (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL UNIQUE REFERENCES household(id), state_id uuid NOT NULL REFERENCES state(id),
  dwelling_type text, occupancy text, rooms int, drinking_water text, toilet_facility text, electricity boolean, cooking_fuel text, tenure text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE person (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES household(id), state_id uuid NOT NULL REFERENCES state(id),
  full_name text NOT NULL, sex text NOT NULL CHECK (sex IN ('MALE','FEMALE')),
  date_of_birth date, estimated_age_years int, relationship_to_head text NOT NULL,
  marital_status text, residence_status text, migration_category text, literacy text, school_attendance text,
  education_level text, employment_status text, occupation text, industry text,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','UNDER_REVIEW','CORRECTION_REQUIRED','VERIFIED','REJECTED')),
  version int NOT NULL DEFAULT 1, created_by_id uuid NOT NULL REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX person_hh_idx ON person(household_id);
CREATE INDEX person_state_status_idx ON person(state_id, status);

CREATE TABLE registration_submission (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES household(id), state_id uuid NOT NULL REFERENCES state(id),
  submitted_by_id uuid NOT NULL REFERENCES app_user(id), record_version int NOT NULL,
  status text NOT NULL DEFAULT 'SUBMITTED', submitted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sub_hh_idx ON registration_submission(household_id);

CREATE TABLE verification_record (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), state_id uuid NOT NULL REFERENCES state(id),
  target_type text NOT NULL CHECK (target_type IN ('HOUSEHOLD','PERSON')), target_id uuid NOT NULL,
  reviewer_id uuid NOT NULL REFERENCES app_user(id), decision text NOT NULL CHECK (decision IN ('ACCEPT','RETURN','REJECT')),
  reason text, record_version int NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ver_target_idx ON verification_record(target_type, target_id);

-- Row-Level Security: a state's records are visible only inside a transaction scoped to that state.
-- Fail-closed: with no scope set, no rows are visible. "aggregate" scope is read-only and used by national totals.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['household','housing_characteristic','person','registration_submission','verification_record'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY state_scope ON %I USING (state_id = nullif(current_setting('app.state_id', true), '')::uuid)
                      WITH CHECK (state_id = nullif(current_setting('app.state_id', true), '')::uuid)$p$, t);
    EXECUTE format($p$CREATE POLICY aggregate_read ON %I FOR SELECT USING (current_setting('app.aggregate', true) = 'on')$p$, t);
  END LOOP;
END $$;

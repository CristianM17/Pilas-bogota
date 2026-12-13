-- PILAS BOGOTÁ — Esquema de producción PostgreSQL + PostGIS (Sección 38 y 44)
-- Compatible con el esquema SQLite WAL local de `services/almacen-incidentes.js`.
-- Ejecutar únicamente cuando se aprovisione PostgreSQL + PostGIS en producción 24/7.

CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE IF NOT EXISTS urban_incidents (
  incident_id             TEXT PRIMARY KEY,
  category                TEXT NOT NULL,
  ui_category             TEXT NOT NULL CHECK (ui_category IN ('agua', 'luz', 'danos')),
  subcategory             TEXT,
  layer                   TEXT NOT NULL DEFAULT 'incident' CHECK (layer IN ('incident', 'scheduled', 'persistent_damage', 'historical')),
  title                   TEXT NOT NULL,
  description             TEXT NOT NULL DEFAULT '',
  municipality            TEXT NOT NULL DEFAULT 'Bogotá',
  locality_code           TEXT,
  locality                TEXT,
  neighborhood            TEXT,
  address                 TEXT,
  geometry                GEOGRAPHY(Geometry, 4326),
  geometry_json           JSONB,
  latitude                DOUBLE PRECISION,
  longitude               DOUBLE PRECISION,
  geographic_precision    TEXT NOT NULL DEFAULT 'city' CHECK (geographic_precision IN ('exact', 'corridor', 'neighborhood', 'locality', 'city', 'municipality')),
  source_name             TEXT NOT NULL,
  source_url              TEXT,
  source_type             TEXT NOT NULL,
  source_official         BOOLEAN NOT NULL DEFAULT FALSE,
  source_event_id         TEXT,
  sources_json            JSONB NOT NULL DEFAULT '[]'::jsonb,
  event_started_at        TIMESTAMPTZ,
  published_at            TIMESTAMPTZ,
  first_detected_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_detected_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_verified_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expected_resolution_at  TIMESTAMPTZ,
  next_review_at          TIMESTAMPTZ,
  operational_status      TEXT NOT NULL DEFAULT 'unknown' CHECK (operational_status IN ('active', 'scheduled', 'stale', 'unknown', 'resolved', 'expired')),
  verification_status     TEXT NOT NULL,
  confidence              REAL NOT NULL DEFAULT 0.5 CHECK (confidence >= 0 AND confidence <= 1),
  contradiction_detected  BOOLEAN NOT NULL DEFAULT FALSE,
  is_test_data            BOOLEAN NOT NULL DEFAULT FALSE,
  confirmations_json      JSONB NOT NULL DEFAULT '{"sigue":0,"resuelto":0}'::jsonb,
  legacy_id               TEXT,
  has_photo               BOOLEAN NOT NULL DEFAULT FALSE,
  updated_seq             BIGSERIAL
);

CREATE INDEX IF NOT EXISTS idx_ui_geom ON urban_incidents USING GIST (geometry);
CREATE INDEX IF NOT EXISTS idx_ui_locality_cat ON urban_incidents (locality_code, category, operational_status) WHERE NOT is_test_data;
CREATE INDEX IF NOT EXISTS idx_ui_source_event ON urban_incidents (source_type, source_event_id) WHERE source_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ui_detected ON urban_incidents (last_detected_at DESC);
CREATE INDEX IF NOT EXISTS idx_ui_updated_seq ON urban_incidents (updated_seq DESC);

CREATE TABLE IF NOT EXISTS infrastructure_layer (
  segment_id              TEXT PRIMARY KEY,
  locality_code           TEXT,
  locality                TEXT,
  road_type               TEXT,
  surface_condition       TEXT NOT NULL,
  pci_index               REAL,
  length_km               REAL,
  geometry                GEOGRAPHY(Geometry, 4326),
  geometry_json           JSONB,
  source_name             TEXT NOT NULL,
  source_url              TEXT,
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_infra_geom ON infrastructure_layer USING GIST (geometry);
CREATE INDEX IF NOT EXISTS idx_infra_loc ON infrastructure_layer (locality_code, surface_condition);

CREATE TABLE IF NOT EXISTS source_health (
  source_id               TEXT PRIMARY KEY,
  name                    TEXT NOT NULL,
  source_type             TEXT NOT NULL,
  official                BOOLEAN NOT NULL DEFAULT FALSE,
  connected               BOOLEAN NOT NULL DEFAULT FALSE,
  last_success_at         TIMESTAMPTZ,
  last_attempt_at         TIMESTAMPTZ,
  last_incident_at        TIMESTAMPTZ,
  last_error              TEXT,
  latency_ms              INTEGER,
  records_acquired        INTEGER NOT NULL DEFAULT 0,
  records_rejected        INTEGER NOT NULL DEFAULT 0,
  consecutive_failures    INTEGER NOT NULL DEFAULT 0,
  next_run_at             TIMESTAMPTZ,
  interval_ms             INTEGER
);

CREATE TABLE IF NOT EXISTS scheduler_jobs (
  job_name                TEXT PRIMARY KEY,
  locked_by               TEXT,
  locked_until            TIMESTAMPTZ,
  last_run_at             TIMESTAMPTZ,
  next_run_at             TIMESTAMPTZ,
  last_status             TEXT,
  last_summary_json       JSONB,
  run_count               INTEGER NOT NULL DEFAULT 0,
  backoff_level           INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS rejected_records (
  id                      BIGSERIAL PRIMARY KEY,
  source_id               TEXT NOT NULL,
  title                   TEXT NOT NULL,
  reason                  TEXT NOT NULL,
  detected_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS collector_heartbeat (
  worker_id               TEXT PRIMARY KEY,
  pid                     INTEGER,
  mode                    TEXT,
  started_at              TIMESTAMPTZ NOT NULL,
  last_heartbeat_at       TIMESTAMPTZ NOT NULL,
  cycles_completed        INTEGER NOT NULL DEFAULT 0,
  last_backfill_at        TIMESTAMPTZ,
  status                  TEXT NOT NULL DEFAULT 'running'
);

ALTER TABLE garmin_activities ADD COLUMN details_json TEXT CHECK (details_json IS NULL OR json_valid(details_json));
ALTER TABLE garmin_activities ADD COLUMN fit_details_version INTEGER NOT NULL DEFAULT 0 CHECK (fit_details_version >= 0);

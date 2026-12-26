ALTER TABLE workouts
ADD COLUMN is_unplanned INTEGER NOT NULL DEFAULT 0 CHECK (is_unplanned IN (0,1));

-- Project-scoped list seek and ordering; reuse existing author/FK indexes.
CREATE INDEX IF NOT EXISTS decisions_project_created_idx
    ON decisions(project_id, created_at DESC, id DESC)
    WHERE is_deleted = false;

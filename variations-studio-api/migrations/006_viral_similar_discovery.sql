CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;

CREATE TABLE viral_source_dimension (
    source_id bigint NOT NULL,
    project_id bigint NOT NULL,
    dimension varchar(32) NOT NULL,
    embedding public.vector(768) NOT NULL,
    PRIMARY KEY (source_id, dimension),
    FOREIGN KEY (source_id, project_id) REFERENCES viral_source(id, project_id) ON DELETE CASCADE
);
CREATE INDEX viral_source_dimension_project_idx ON viral_source_dimension (project_id);

ALTER TABLE viral_similar_content ADD COLUMN match jsonb;

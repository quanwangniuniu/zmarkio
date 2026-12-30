ALTER TABLE ad_copy_variation_adcopyvariation
    ADD COLUMN validation_warning jsonb;

ALTER TABLE viral_content
    ADD COLUMN validation_warning jsonb;

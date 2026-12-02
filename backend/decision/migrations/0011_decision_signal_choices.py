from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [("decision", "0010_decision_slug")]

    operations = [
        migrations.RunSQL(
            sql="""
CREATE TABLE IF NOT EXISTS decision_signal_choices (
    field text NOT NULL,
    code text NOT NULL,
    label text NOT NULL,
    PRIMARY KEY (field, code)
);

INSERT INTO decision_signal_choices (field, code, label) VALUES
    ('metric', 'ROAS', 'ROAS'),
    ('metric', 'CPA', 'CPA'),
    ('metric', 'CONVERSION_RATE', 'Conversion rate'),
    ('metric', 'REVENUE', 'Revenue'),
    ('metric', 'PURCHASES', 'Purchases'),
    ('metric', 'CTR', 'CTR'),
    ('metric', 'CLICKS', 'Clicks'),
    ('metric', 'IMPRESSIONS', 'Impressions'),
    ('metric', 'CPC', 'CPC'),
    ('metric', 'CPM', 'CPM'),
    ('metric', 'AD_SPEND', 'Ad spend'),
    ('metric', 'AOV', 'AOV'),
    ('movement', 'SHARP_INCREASE', 'Sharp increase'),
    ('movement', 'MODERATE_INCREASE', 'Moderate increase'),
    ('movement', 'SLIGHT_INCREASE', 'Slight increase'),
    ('movement', 'NO_SIGNIFICANT_CHANGE', 'No significant change'),
    ('movement', 'SLIGHT_DECREASE', 'Slight decrease'),
    ('movement', 'MODERATE_DECREASE', 'Moderate decrease'),
    ('movement', 'SHARP_DECREASE', 'Sharp decrease'),
    ('movement', 'VOLATILE', 'Volatile'),
    ('movement', 'UNEXPECTED_SPIKE', 'Unexpected spike'),
    ('movement', 'UNEXPECTED_DROP', 'Unexpected drop'),
    ('period', 'LAST_24_HOURS', 'Last 24 hours'),
    ('period', 'LAST_3_DAYS', 'Last 3 days'),
    ('period', 'LAST_7_DAYS', 'Last 7 days'),
    ('period', 'LAST_14_DAYS', 'Last 14 days'),
    ('period', 'LAST_30_DAYS', 'Last 30 days'),
    ('comparison', 'NONE', ''),
    ('comparison', 'PREVIOUS_PERIOD', 'vs previous period'),
    ('comparison', 'SAME_PERIOD_LAST_WEEK', 'vs same period last week'),
    ('comparison', 'SINCE_LAUNCH', 'vs since launch')
ON CONFLICT (field, code) DO NOTHING;
""",
            reverse_sql="DROP TABLE decision_signal_choices;",
        )
    ]

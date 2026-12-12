from django.db import migrations, models


def change_index(schema_editor, *, drop=False):
    # Existing tenants are not migrated by the additive table/column repair command.
    # Each CREATE runs outside a transaction so normal writes can continue.
    with schema_editor.connection.cursor() as cursor:
        cursor.execute("""
            SELECT n.nspname
            FROM pg_catalog.pg_class c
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE c.relname = 'decisions' AND c.relkind = 'r'
              AND (n.nspname = 'public' OR left(n.nspname, 4) = 'org_')
            ORDER BY n.nspname
        """)
        schemas = [row[0] for row in cursor.fetchall()]
        quote = schema_editor.quote_name
        for schema in schemas:
            invalid = False
            if not drop:
                cursor.execute("""
                    SELECT NOT indisvalid FROM pg_catalog.pg_index
                    WHERE indexrelid = to_regclass(%s)
                """, [f'{quote(schema)}.{quote("decisions_project_created_idx")}'])
                row = cursor.fetchone()
                invalid = row is not None and row[0]
            if drop or invalid:
                cursor.execute(
                    f'DROP INDEX CONCURRENTLY IF EXISTS {quote(schema)}.'
                    f'{quote("decisions_project_created_idx")}'
                )
            if not drop:
                cursor.execute(
                    f'CREATE INDEX CONCURRENTLY IF NOT EXISTS '
                    f'{quote("decisions_project_created_idx")} ON {quote(schema)}.'
                    f'{quote("decisions")} (project_id, created_at DESC, id DESC) '
                    'WHERE is_deleted = false'
                )


def forwards(apps, schema_editor):
    change_index(schema_editor)


def backwards(apps, schema_editor):
    change_index(schema_editor, drop=True)


class Migration(migrations.Migration):
    atomic = False
    dependencies = [('decision', '0010_decision_slug')]
    operations = [
        migrations.SeparateDatabaseAndState(
            database_operations=[migrations.RunPython(forwards, backwards)],
            state_operations=[migrations.AddIndex(
                model_name='decision',
                index=models.Index(
                    fields=['project', '-created_at', '-id'],
                    condition=models.Q(is_deleted=False),
                    name='decisions_project_created_idx',
                ),
            )],
        ),
    ]

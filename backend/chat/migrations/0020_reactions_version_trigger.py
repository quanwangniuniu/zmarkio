from django.db import migrations


# Every change to a message's reactions bumps Message.reactions_version, whatever
# made the change: ReactionService, a cascade from deleting a user or message,
# the admin, or a raw query. Clients use the version to drop stale snapshots.
CREATE_TRIGGER = """
CREATE OR REPLACE FUNCTION chat_bump_reactions_version()
RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.message_id IS DISTINCT FROM OLD.message_id THEN
        UPDATE chat_message
           SET reactions_version = reactions_version + 1
         WHERE id = OLD.message_id;
    END IF;
    UPDATE chat_message
       SET reactions_version = reactions_version + 1
     WHERE id = COALESCE(NEW.message_id, OLD.message_id);
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS chat_messagereaction_bump_version ON chat_messagereaction;

CREATE TRIGGER chat_messagereaction_bump_version
AFTER INSERT OR DELETE OR UPDATE OF message_id, user_id, emoji ON chat_messagereaction
FOR EACH ROW EXECUTE FUNCTION chat_bump_reactions_version();
"""

DROP_TRIGGER = """
DROP TRIGGER IF EXISTS chat_messagereaction_bump_version ON chat_messagereaction;
DROP FUNCTION IF EXISTS chat_bump_reactions_version();
"""


class Migration(migrations.Migration):

    dependencies = [
        ('chat', '0019_alter_messagereaction_options'),
    ]

    operations = [
        migrations.RunSQL(sql=CREATE_TRIGGER, reverse_sql=DROP_TRIGGER),
    ]

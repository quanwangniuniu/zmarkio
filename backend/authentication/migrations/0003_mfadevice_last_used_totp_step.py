from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('authentication', '0002_mfadevice_recoverycode'),
    ]

    operations = [
        migrations.AddField(
            model_name='mfadevice',
            name='last_used_totp_step',
            field=models.BigIntegerField(blank=True, null=True),
        ),
    ]

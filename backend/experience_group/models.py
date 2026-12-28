from django.db import models
from django.contrib.auth import get_user_model
from django_fsm import FSMField, transition

from core.slug_mixins import SluggedResourceModelMixin
                                                                                                                                                                 
User = get_user_model()                                                                                                                                            
                                                                                                                                                                 
                                                                                                                                                                   
class ExperienceGroup(SluggedResourceModelMixin, models.Model):
    # Slug-only URLs (admin/CSM internal resources). Slug is derived from name.
    slug_source_field = 'name'

    class PublishStatus(models.TextChoices):
        DRAFT = 'DRAFT', 'Draft'        
        PUBLISHED = 'PUBLISHED', 'Published'

    # Project ids repeat across organisation schemas, so project_id alone
    # is ambiguous in this public table; queries must also filter by organization.
    organization = models.ForeignKey(
        'core.Organization',
        on_delete=models.CASCADE,
        related_name='experience_groups',
        null=True,
        blank=True,
    )

    project = models.ForeignKey(                                                                                                                                  
        'core.Project',
        on_delete=models.CASCADE,
        related_name='experience_groups',
        null=True,
        blank=True,
        # core.Project is tenant-scoped and this table is public.
        db_constraint=False,
    )
    name = models.CharField(max_length=100)
    description = models.TextField(blank=True, default='')                                                                                                         
                                                                                                                                                                 
    status = FSMField(                                                                                                                                             
        max_length=20,
        choices=PublishStatus.choices,                                                                                                                             
        default=PublishStatus.DRAFT,                                                                                                                             
        protected=True,
    )                                                                                                                                                              

                                                                                               
    draft_snapshot = models.JSONField(null=True, blank=True)
                                                                                                                                                                                                            
                                                                                                                                                                   
    created_by = models.ForeignKey(                                                                                                                                
        User,                                                                                                                                                      
        on_delete=models.SET_NULL,                                                                                                                                 
        null=True,                                                                                                                                                 
        related_name='created_experience_groups',                                                                                                                  
    )                                                                                                                                                              
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)                                                                                                               
    published_at = models.DateTimeField(null=True, blank=True)                                                                                                   
    class Meta:
        ordering = ['-created_at']
        constraints = [
            models.UniqueConstraint(
                fields=['organization', 'project', 'name'],
                name='experience_group_unique_name_per_org_project',
            ),
        ]      
                                                                                                                                                                   
    def __str__(self):                                                                                                                                             
        return f"ExperienceGroup '{self.name}' ({self.status})"
                                                                                                                                                                   
    # --- FSM Transitions ---

    @transition(field=status, source=PublishStatus.DRAFT, target=PublishStatus.PUBLISHED)
    def publish(self):
        """
        Publish: Applies the draft snapshot's content to the main field, then clears the snapshot.
        The snapshot merging logic is handled by the View layer before this method is called.
        """
        from django.utils import timezone
        self.published_at = timezone.now()
        self.draft_snapshot = None

    @transition(field=status, source=PublishStatus.PUBLISHED, target=PublishStatus.DRAFT)
    def revert_to_draft(self):
        """
        Called automatically when a published group is edited.
        Moves the group back to DRAFT so it must be re-published to go live.
        """
        pass
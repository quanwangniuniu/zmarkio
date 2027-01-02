export type ExperienceGroupStatus = 'DRAFT' | 'PUBLISHED';

export interface BrandingFooterLink {
  label: string;
  url: string;
}

export interface ExperienceGroupBranding {
  logo_url?: string;
  primary_color?: string;
  launcher_icon?: string;
  welcome_headline?: string;
  welcome_subtext?: string;
  footer_links?: BrandingFooterLink[];
}

export interface ExperienceGroup {
  id: number;
  slug: string;
  name: string;
  description: string;
  branding?: ExperienceGroupBranding;
  status: ExperienceGroupStatus;
  draft_snapshot: UpdateExperienceGroupData | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
  published_at: string | null;
  customer_count: number;
}

export interface ExperienceGroupListItem {
  id: number;
  slug: string;
  name: string;
  description: string;
  status: ExperienceGroupStatus;
  created_at: string;
  updated_at: string;
}

export interface CreateExperienceGroupData {
  name: string;
  description?: string;
}

export interface UpdateExperienceGroupData {
  name?: string;
  description?: string;
  branding?: ExperienceGroupBranding;
}

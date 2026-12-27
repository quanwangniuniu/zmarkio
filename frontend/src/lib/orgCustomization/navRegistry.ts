import {
  BarChart3, Bot, Calendar, CheckSquare, Clock, Facebook, GitBranch, History, LayoutDashboard, Mail, Megaphone,
  MessageSquare, Notebook, PiggyBank, Presentation, Shield, Sparkles, Table2, Target, UserCheck, UserCog, Users,
  Video, Workflow, type LucideIcon,
} from 'lucide-react';
import type { OptionTarget } from '@/lib/orgCustomization/optionConfig';

/** Groups 1-5 match backend NAVIGATION_GROUPS (MED-454 #890); administration is admin-only and not configurable. */
export type NavGroupKey = 'overview' | 'manage' | 'content' | 'collaborate' | 'tools' | 'administration';

/**
 * The 16 configurable keys come from MED-454 (#890) and must match backend NAVIGATION_GROUPS.
 * The rest (AI items, Ads/Email Draft children, administration) are frontend-only and never stored.
 */
export type NavKey =
  | 'overview' | 'ai_agent'
  | 'campaigns' | 'meta_ads' | 'tasks' | 'decisions' | 'budget_pools' | 'spreadsheets'
  | 'variations_studio' | 'ads_draft' | 'email_draft' | 'notion'
  | 'facebook_meta' | 'tiktok' | 'google_ads' | 'mailchimp' | 'klaviyo'
  | 'meetings' | 'calendar' | 'messages' | 'miro'
  | 'workflows' | 'timeline'
  | 'members' | 'roles' | 'permissions' | 'approvers' | 'override_audit_log';

export interface NavRegistryEntry {
  icon: LucideIcon;
  href: string;
  defaultLabel: string;
  defaultGroup: NavGroupKey;
  /** Position within the group, fixed items included; for children, position within the parent. */
  defaultOrder: number;
  children?: NavKey[];
}

export interface NavItem {
  key?: string;
  label: string;
  href: string;
  icon: LucideIcon;
  children?: NavItem[];
}

/** Opens Agent side panel — not a routable path (deprecated /agent full page). */
export const AGENT_PANEL_NAV_HREF = '#agent-panel';

const entry = (
  defaultGroup: NavGroupKey, defaultOrder: number, defaultLabel: string, href: string, icon: LucideIcon,
  children?: NavKey[],
): NavRegistryEntry => ({ icon, href, defaultLabel, defaultGroup, defaultOrder, ...(children ? { children } : {}) });

export const NAV_REGISTRY: Record<NavKey, NavRegistryEntry> = {
  overview: entry('overview', 0, 'Overview', '/overview', LayoutDashboard),
  ai_agent: entry('overview', 1, 'AI Agent', AGENT_PANEL_NAV_HREF, Bot),

  campaigns: entry('manage', 0, 'Campaigns', '/campaigns', Megaphone),
  meta_ads: entry('manage', 1, 'Meta Ads', '/meta-ads', BarChart3),
  tasks: entry('manage', 2, 'Tasks', '/tasks', CheckSquare),
  decisions: entry('manage', 3, 'Decisions', '/decisions', GitBranch),
  budget_pools: entry('manage', 4, 'Budget Pools', '/budget-pools', PiggyBank),
  spreadsheets: entry('manage', 5, 'Spreadsheets', '/spreadsheets', Table2),

  variations_studio: entry('content', 0, 'Variations Studio', '/variations-studio', Sparkles),
  ads_draft: entry('content', 1, 'Ads Draft', '#', Megaphone, ['facebook_meta', 'tiktok', 'google_ads']),
  email_draft: entry('content', 2, 'Email Draft', '#', Mail, ['mailchimp', 'klaviyo']),
  notion: entry('content', 3, 'Notion', '/notion', Notebook),
  facebook_meta: entry('content', 0, 'Facebook Meta', '/facebook-meta', Facebook),
  tiktok: entry('content', 1, 'TikTok', '/tiktok', Video),
  google_ads: entry('content', 2, 'Google Ads', '/google-ads', Target),
  mailchimp: entry('content', 0, 'Mailchimp', '/mailchimp', Mail),
  klaviyo: entry('content', 1, 'Klaviyo', '/klaviyo', Mail),

  meetings: entry('collaborate', 0, 'Meetings', '/meetings', Users),
  calendar: entry('collaborate', 1, 'Calendar', '/calendar', Calendar),
  messages: entry('collaborate', 2, 'Messages', '/messages', MessageSquare),
  miro: entry('collaborate', 3, 'Miro', '/miro', Presentation),

  workflows: entry('tools', 0, 'Workflows', '/workflows', Workflow),
  timeline: entry('tools', 1, 'Timeline', '/timeline', Clock),

  members: entry('administration', 0, 'Members', '/select-project', Users),
  roles: entry('administration', 1, 'Roles', '/admin/roles', UserCog),
  permissions: entry('administration', 2, 'Permissions', '/admin/permissions', Shield),
  approvers: entry('administration', 3, 'Approvers', '/admin/approvers', UserCheck),
  override_audit_log: entry('administration', 4, 'Override Audit Log', '/admin/override-audits', History),
};

const NAV_KEYS = Object.keys(NAV_REGISTRY) as NavKey[];
const CHILD_KEYS = new Set(NAV_KEYS.flatMap((key) => NAV_REGISTRY[key].children ?? []));

/**
 * Only keys in the group's config get `key`: configureNavItems keeps keyless items in place
 * and drops keyed items its config does not know.
 */
const toNavItem = (key: NavKey, config?: OptionTarget): NavItem => {
  const { defaultLabel, href, icon, children } = NAV_REGISTRY[key];
  return {
    ...(config && key in config.defaults ? { key } : {}),
    label: defaultLabel,
    href,
    icon,
    ...(children ? { children: children.map((child) => toNavItem(child)) } : {}),
  };
};

/** Top-level sidebar items of a group in default order, ready for configureNavItems. */
export const navItems = (group: NavGroupKey, config?: OptionTarget): NavItem[] => NAV_KEYS
  .filter((key) => NAV_REGISTRY[key].defaultGroup === group && !CHILD_KEYS.has(key))
  .sort((a, b) => NAV_REGISTRY[a].defaultOrder - NAV_REGISTRY[b].defaultOrder)
  .map((key) => toNavItem(key, config));

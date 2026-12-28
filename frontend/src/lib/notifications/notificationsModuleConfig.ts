import { useSelector } from 'react-redux';
import type { RootState } from '@/store';
import { selectSystemConfig } from '@/store/modules/orgCustomization';
import { notificationsApi } from '@/lib/api/notificationsApi';
import { buildUrl } from '@/lib/buildUrl';
import { buildNotificationFullPageTarget } from '@/lib/notificationRoutes';
import { useNotificationStore } from '@/lib/notificationStore';
import { applyOptionConfig, createOptionTarget, optionChoices } from '@/lib/orgCustomization/optionConfig';
import { useProjectStore } from '@/lib/projectStore';
import type { NotificationItem } from '@/types/notifications';
import type { OptionConfig } from '@/types/orgCustomization';

export const useNotificationsOptions = (): OptionConfig[] | undefined => {
  const projectId = useProjectStore((s) => s.activeProject?.id);
  return useSelector((state: RootState) =>
    projectId ? selectSystemConfig(state, projectId)?.notifications?.options : undefined
  );
};

export const visibleNotificationTabs = <T extends string>(tabs: { value: T; label: string }[], options: OptionConfig[] = []) => {
  const target = createOptionTarget(Object.fromEntries(tabs.map((tab) => [tab.value, tab.label])));
  applyOptionConfig(options, { tab: target });
  return optionChoices<T>(target);
};

export const isNotificationsPanelEnabled = (options: OptionConfig[] = [], panel: 'header_dropdown' | 'drawer') =>
  options.find((option) => option.field === 'panel' && option.value === panel)?.enabled ?? true;

export const openNotificationInNewWindow = (notification: NotificationItem): void => {
  const target = buildNotificationFullPageTarget(notification);
  if (target) window.open(buildUrl(target.href), '_blank', 'noopener,noreferrer');
  if (!notification.is_read) {
    void notificationsApi
      .markRead({ ids: [notification.id] })
      .then(() => useNotificationStore.getState().triggerRefresh())
      .catch(() => {});
  }
};

import type { OptionModuleConfig } from '@/types/orgCustomization';

export type SurfaceKey = `${string}.${string}`;
export type EffectiveConfig = Pick<OptionModuleConfig, 'options'>;

export interface SurfaceSpec {
  key: SurfaceKey;
  label: string;
  order: number;
}

export interface SurfaceConfig extends SurfaceSpec {
  visible: boolean;
}

export function resolveSurface(
  key: SurfaceKey,
  config: EffectiveConfig | null,
  fallback: SurfaceSpec,
): SurfaceConfig {
  const row = config?.options.find(({ field, value }) => `${field}.${value}` === key);
  return {
    key,
    label: row?.label || fallback.label,
    order: row?.order ?? fallback.order,
    visible: row?.enabled ?? true,
  };
}

export function resolveOrderedSurfaces(
  prefix: string,
  config: EffectiveConfig | null,
  fallbacks: SurfaceSpec[],
): SurfaceConfig[] {
  return fallbacks
    .filter(({ key }) => key.startsWith(`${prefix}.`))
    .map((fallback) => ({ fallback, surface: resolveSurface(fallback.key, config, fallback) }))
    .filter(({ surface }) => surface.visible)
    .sort((a, b) => a.surface.order - b.surface.order || a.fallback.order - b.fallback.order)
    .map(({ surface }) => surface);
}

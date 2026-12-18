// Next.js does not inherit layouts across route groups, so the org/project
// tree needs its own re-export to apply the same project selection cleanup.
export { default } from '@/app/(project)/messages/layout';
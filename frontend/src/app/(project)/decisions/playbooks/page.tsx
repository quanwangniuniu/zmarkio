'use client';

import { useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import DashboardLayout from '@/components/dashboard/DashboardLayout';
import { ProtectedRoute } from '@/components/auth/ProtectedRoute';
import PlaybooksPageCard from '@/components/decisions/playbooks/PlaybooksPageCard';
import { useProjectRole } from '@/components/decisions/detail/hooks/useProjectRole';
import { useActiveProjectForFlatRoute } from '@/lib/useActiveProjectForFlatRoute';
import { useBuildUrl } from '@/lib/buildUrl';

function DecisionPlaybooksContent() {
  const router = useRouter();
  const buildUrl = useBuildUrl();
  const { projectId } = useActiveProjectForFlatRoute();
  // Only approver-level roles may manage playbooks; the service enforces the same rule.
  const { canApproveOrReview } = useProjectRole(projectId);

  return (
    <DashboardLayout alerts={[]} upcomingMeetings={[]}>
      <div className="mx-auto w-full max-w-[1100px] px-3 py-3 sm:px-6 sm:py-4">
        <header className="mb-3 sm:mb-4">
          <button
            type="button"
            onClick={() => router.push(buildUrl('/decisions'))}
            className="mb-2 inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-800"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to decisions
          </button>
          <h1 className="text-xl font-semibold text-gray-900 sm:text-2xl">Decision playbooks</h1>
          <p className="mt-1 text-sm text-gray-500">
            Reusable templates with prefilled options and the signals a decision must include.
          </p>
        </header>
        <PlaybooksPageCard projectId={projectId} canManage={canApproveOrReview} />
      </div>
    </DashboardLayout>
  );
}

export default function DecisionPlaybooksPage() {
  return (
    <ProtectedRoute>
      <DecisionPlaybooksContent />
    </ProtectedRoute>
  );
}

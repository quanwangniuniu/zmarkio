'use client';

import { Suspense } from 'react';
import DashboardLayout from '@/components/dashboard/DashboardLayout';
import { ProtectedRoute } from '@/components/auth/ProtectedRoute';
import SalesforcePanel from '@/components/salesforce/SalesforcePanel';
import { Skeleton } from '@/components/ui/skeleton';

function SalesforceSkeleton() {
  return (
    <DashboardLayout>
      <div className="p-6">
        <div className="mx-auto max-w-5xl space-y-4">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-4 w-96" />
          <Skeleton className="h-64 w-full" />
        </div>
      </div>
    </DashboardLayout>
  );
}

export default function SalesforceIntegrationPage() {
  return (
    <ProtectedRoute loadingComponent={<SalesforceSkeleton />}>
      <Suspense fallback={<SalesforceSkeleton />}>
        <DashboardLayout>
          <div className="p-6">
            <div className="mx-auto max-w-5xl">
              <SalesforcePanel />
            </div>
          </div>
        </DashboardLayout>
      </Suspense>
    </ProtectedRoute>
  );
}

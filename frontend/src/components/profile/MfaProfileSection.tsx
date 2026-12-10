'use client';

import { endSession } from '@/lib/api';
import { useAuthStore } from '@/lib/authStore';

// "Security" tab of the profile page, shown to org admins.
export default function MfaProfileSection() {
  const user = useAuthStore((state) => state.user);

  return (
    <section className="space-y-4">
      <h2 className="text-sm font-semibold uppercase tracking-wider text-gray-500">Two-step verification</h2>

      {user?.mfa_enabled ? (
        <p className="text-sm text-gray-600">Two-step verification is on for this account.</p>
      ) : (
        <>
          <p className="text-sm text-gray-600">
            Sign in again to set up two-step verification.
          </p>
          <button
            type="button"
            onClick={endSession}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            Set up two-step verification
          </button>
        </>
      )}
    </section>
  );
}

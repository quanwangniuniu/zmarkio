'use client';

import React, { useState } from 'react';
import toast from 'react-hot-toast';
import MfaSetupWizard from '@/components/auth/MfaSetupWizard';
import { useAuthStore } from '@/lib/authStore';

// "Security" tab of the profile page, shown to org admins.
export default function MfaProfileSection() {
  const user = useAuthStore((state) => state.user);
  const completeLogin = useAuthStore((state) => state.completeLogin);
  const [settingUp, setSettingUp] = useState(false);

  return (
    <section className="space-y-4">
      <h2 className="text-sm font-semibold uppercase tracking-wider text-gray-500">Two-step verification</h2>

      {user?.mfa_enabled ? (
        <p className="text-sm text-gray-600">Two-step verification is on for this account.</p>
      ) : settingUp ? (
        <div className="max-w-md">
          <MfaSetupWizard
            onComplete={async (response) => {
              await completeLogin(response);
              toast.success('Two-step verification is on.');
            }}
          />
        </div>
      ) : (
        <>
          <p className="text-sm text-gray-600">
            Organization admins must use an authenticator app as a second step when signing in.
          </p>
          <button
            type="button"
            onClick={() => setSettingUp(true)}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            Set up two-step verification
          </button>
        </>
      )}
    </section>
  );
}

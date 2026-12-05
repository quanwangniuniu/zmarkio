'use client';

import React, { useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import AuthFields from './AuthFields';
import { FormButton } from '../form';
import { authAPI } from '@/lib/api';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '@/store';
import { completeLogin } from '@/store/modules/auth';
import { LoginResponse, MfaEnrollConfirmResponse } from '@/types/auth';

type MfaStepProps = {
  // First-time setup instead of entering a code.
  enroll: boolean;
  // From the login step; omit on the profile page and after Google sign-in (cookie).
  mfaToken?: string;
  onDone: () => void;
  onExpired?: () => void;
};

const RECOVERY_CODES_FILENAME = 'mediajira-recovery-codes.txt';

// Second sign-in step for org admins: set up an authenticator and save recovery codes, or enter a code.
export default function MfaStep({ enroll, mfaToken, onDone, onExpired }: MfaStepProps) {
  const dispatch = useDispatch<AppDispatch>();
  const [secret, setSecret] = useState<string | null>(null);
  const [enrolled, setEnrolled] = useState<MfaEnrollConfirmResponse | null>(null);
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);
  const [saved, setSaved] = useState(false);

  const handleError = (err: unknown) => {
    const response = isAxiosError(err) ? err.response : undefined;
    const status = response?.status;
    if (status === 401 && onExpired) {
      onExpired();
      return;
    }
    const wait = response?.data?.retry_after_seconds;
    setValue('');
    if (status === 429) {
      setError(`Too many incorrect attempts.${wait ? ` Try again in ${wait} seconds.` : ''}`);
    } else if (response?.data?.errorCode === 'MFA_INVALID_CODE') {
      setError(
        useRecoveryCode
          ? 'That recovery code is not valid or has already been used.'
          : 'That code is not correct. Check your authenticator app and try again.',
      );
    } else {
      setError('Something went wrong. Please try again.');
    }
  };

  const signIn = async (response: LoginResponse) => {
    await dispatch(completeLogin(response));
    onDone();
  };

  useEffect(() => {
    if (!enroll) return;
    // Reopening returns the same unconfirmed key, so an app already set up keeps working.
    authAPI
      .startMfaEnrollment(mfaToken)
      .then((setup) => setSecret(setup.secret))
      .catch(handleError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    setError(undefined);
    try {
      if (enroll) {
        setEnrolled(await authAPI.confirmMfaEnrollment(value, mfaToken));
      } else {
        const codes = useRecoveryCode ? { recovery_code: value } : { code: value };
        await signIn(await authAPI.verifyMfa(codes, mfaToken));
      }
    } catch (err) {
      handleError(err);
    } finally {
      setLoading(false);
    }
  };

  const toggleMode = () => {
    setUseRecoveryCode((prev) => !prev);
    setValue('');
    setError(undefined);
  };

  const downloadCodes = () => {
    if (!enrolled) return;
    const text = `MediaJira recovery codes\nEach code can be used once.\n\n${enrolled.recovery_codes.join('\n')}\n`;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = RECOVERY_CODES_FILENAME;
    link.click();
    URL.revokeObjectURL(url);
  };

  if (enrolled) {
    return (
      <div className="space-y-6">
        <div role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="font-medium">Save your recovery codes now.</p>
          <p className="mt-1 text-amber-800">
            If you lose your phone, each code lets you sign in once. They will not be shown again.
          </p>
        </div>

        <ul aria-label="Recovery codes" className="grid grid-cols-2 gap-2 rounded-md bg-gray-50 p-4 font-mono text-sm text-gray-800">
          {enrolled.recovery_codes.map((recoveryCode) => (
            <li key={recoveryCode}>{recoveryCode}</li>
          ))}
        </ul>

        <button
          type="button"
          onClick={downloadCodes}
          className="w-full rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
        >
          Download
        </button>

        <label className="flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} />
          I have saved these recovery codes
        </label>

        <button
          type="button"
          disabled={!saved}
          onClick={() => signIn(enrolled)}
          className="w-full rounded-md bg-blue-600 px-4 py-3 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Continue
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <p className="text-sm text-gray-600">
        {enroll
          ? 'Install an authenticator app such as Google Authenticator or Microsoft Authenticator on your phone, then add this key to it.'
          : useRecoveryCode
            ? 'Enter one of the recovery codes you saved when you set up two-step verification. Each code works once.'
            : 'Open your authenticator app and enter the 6-digit code for this account.'}
      </p>

      {enroll &&
        (secret ? (
          <code data-testid="mfa-secret" className="block break-all text-center font-mono text-sm text-gray-800">
            {secret}
          </code>
        ) : (
          !error && <p className="text-center text-sm text-gray-500">Loading…</p>
        ))}

      <AuthFields
        fields={[
          {
            label: useRecoveryCode ? 'Recovery code' : 'Verification code',
            type: 'text',
            name: useRecoveryCode ? 'recovery_code' : 'code',
            value,
            onChange: (event) => {
              setValue(event.target.value);
              setError(undefined);
            },
            error,
            required: true,
            placeholder: useRecoveryCode ? 'xxxxx-xxxxx-xxxxx-xxxxx' : '123456',
          },
        ]}
        footer={
          enroll ? undefined : (
            <button
              type="button"
              onClick={toggleMode}
              className="text-sm font-medium text-blue-600 hover:text-blue-500 transition-colors"
            >
              {useRecoveryCode ? 'Use your authenticator app instead' : 'Use a recovery code'}
            </button>
          )
        }
        footerAlign="end"
      />

      <FormButton type="submit" loading={loading} disabled={enroll && !secret}>
        {enroll ? 'Verify and turn on' : 'Verify'}
      </FormButton>
    </form>
  );
}

import TeamAPI from '@/lib/api/teamApi';
import { useAuthStore } from '@/lib/authStore';
import type { LoginResponse } from '@/types/auth';

// Finish a successful sign-in (password or MFA step): save the session in authStore,
// then load teams and the profile. A plain thunk, so the credentials never travel in
// a Redux action.
export const completeLogin = (session: LoginResponse) => async (): Promise<void> => {
  const { token, refresh, user, organization_access_token } = session;

  useAuthStore.setState({
    user,
    token,
    refreshToken: refresh,
    organizationAccessToken: organization_access_token || null,
    isAuthenticated: true,
  });

  let userTeams: number[] = [];
  let selectedTeamId: number | null = null;

  try {
    const teamsResponse = await TeamAPI.getUserTeams();
    userTeams = teamsResponse.team_ids || [];
    selectedTeamId = userTeams.length > 0 ? userTeams[0] : null;
  } catch (teamError) {
    console.warn('Failed to fetch user teams:', teamError);
  }

  useAuthStore.setState({
    userTeams,
    selectedTeamId,
    loading: false,
  });

  try {
    await useAuthStore.getState().getCurrentUser();
  } catch (error) {
    console.warn('Failed to refresh user data after login:', error);
  }
};

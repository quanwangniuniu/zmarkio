import TeamAPI from '@/lib/api/teamApi';
import { useAuthStore } from '@/lib/authStore';
import type { LoginResponse } from '@/types/auth';

// Finish a successful sign-in (password or MFA step): save the session in authStore,
// then load teams and the profile. A plain thunk, so the credentials never travel in
// a Redux action.
export const completeLogin = (session: LoginResponse) => async (): Promise<void> => {
  const { token, refresh, user, organization_access_token } = session;

  // Persist auth data immediately so downstream requests include the token
  useAuthStore.setState({
    user,
    token,
    refreshToken: refresh,
    organizationAccessToken: organization_access_token || null,
    isAuthenticated: true,
  });

  // Get user teams after successful login
  let userTeams: number[] = [];
  let selectedTeamId: number | null = null;

  try {
    const teamsResponse = await TeamAPI.getUserTeams();
    userTeams = teamsResponse.team_ids || [];
    // Select the first team by default, or null if no teams
    selectedTeamId = userTeams.length > 0 ? userTeams[0] : null;
  } catch (teamError) {
    console.warn('Failed to fetch user teams:', teamError);
    // Continue with login even if team fetch fails
  }

  useAuthStore.setState({
    userTeams,
    selectedTeamId,
    loading: false,
  });

  // Refresh user data to get latest avatar and profile info
  try {
    await useAuthStore.getState().getCurrentUser();
  } catch (error) {
    console.warn('Failed to refresh user data after login:', error);
    // Don't fail login if refresh fails
  }
};

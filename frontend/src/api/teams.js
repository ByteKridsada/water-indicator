import { apiClient } from './client.js';

export async function listTeams() {
  const { data } = await apiClient.get('/teams');
  return data.data;
}

export async function createTeam(teamName) {
  const { data } = await apiClient.post('/teams', { team_name: teamName });
  return data.data;
}

export async function renameTeam(id, teamName) {
  const { data } = await apiClient.patch(`/teams/${id}`, { team_name: teamName });
  return data.data;
}

// Admin only: change the name, the strip brand (null = default brand), or both in one request.
export async function updateTeam(id, changes) {
  const { data } = await apiClient.patch(`/teams/${id}`, changes);
  return data.data;
}

export async function deleteTeam(id) {
  await apiClient.delete(`/teams/${id}`);
}

// Admin only: pick the strip brand a team uses; null = back to the default brand.
export async function setTeamStripBrand(id, stripBrandId) {
  const { data } = await apiClient.patch(`/teams/${id}`, { strip_brand_id: stripBrandId });
  return data.data;
}

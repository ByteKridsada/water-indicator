import { apiClient } from './client.js';

// Every call sends the LIFF ID token in X-Line-Id-Token and skipAuth, so the web JWT is
// neither sent nor cleared. Thin wrappers only; the page owns the flow.
function lineConfig(idToken, extra = {}) {
  return { skipAuth: true, headers: { 'X-Line-Id-Token': idToken }, ...extra };
}

export async function fetchLineStatus(idToken) {
  const { data } = await apiClient.get('/line/status', lineConfig(idToken));
  return data.data;
}

export async function linkLine(idToken, { email, password }) {
  const { data } = await apiClient.post('/line/link', { email, password }, lineConfig(idToken));
  return data.data;
}

// Resolves to { locations: [{ id, location_name }], currentLocationId }
export async function listLineLocations(idToken, q = '') {
  const { data } = await apiClient.get('/line/locations', lineConfig(idToken, { params: { q } }));
  return { locations: data.data, currentLocationId: data.current_location_id ?? null };
}

export async function chooseLineLocation(idToken, locationId) {
  const { data } = await apiClient.put('/line/location', { location_id: locationId }, lineConfig(idToken));
  return data.data;
}

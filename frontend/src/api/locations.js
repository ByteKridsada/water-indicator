import { apiClient } from './client.js';

export async function listLocations({ teamId, metaData1, q, bbox, include, page = 1, limit = 100 } = {}) {
  const params = { page, limit };
  if (teamId) params.team_id = teamId;
  if (metaData1) params.meta_data_1 = metaData1;
  if (q) params.q = q;
  if (bbox) params.bbox = bbox;
  if (include) params.include = include;
  const { data } = await apiClient.get('/locations', { params });
  return data;
}

export async function fetchLocation(id) {
  const { data } = await apiClient.get(`/locations/${id}`);
  return data.data;
}

export async function createLocation(payload) {
  const { data } = await apiClient.post('/locations', payload);
  return data.data;
}

export async function updateLocation(id, payload) {
  const { data } = await apiClient.patch(`/locations/${id}`, payload);
  return data.data;
}

export async function deleteLocation(id) {
  await apiClient.delete(`/locations/${id}`);
}

export async function uploadLocationImage(id, file) {
  const form = new FormData();
  form.append('image', file);
  const { data } = await apiClient.post(`/locations/${id}/image`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data.data;
}

export async function deleteLocationImage(id) {
  await apiClient.delete(`/locations/${id}/image`);
}

// the image endpoint checks auth on the server, so <img src> alone won't carry the
// bearer token — fetch it as a blob through apiClient and hand back an object URL.
export async function fetchLocationImageUrl(id) {
  const response = await apiClient.get(`/locations/${id}/image`, { responseType: 'blob' });
  return URL.createObjectURL(response.data);
}

// Photos received through LINE for one location (editors only). Resolves to { data, meta }.
export async function listLocationImages(id, { page = 1, limit = 24 } = {}) {
  const { data } = await apiClient.get(`/locations/${id}/images`, { params: { page, limit } });
  return data;
}

// Same bearer-token problem as above; the server's file_url starts with "/api/v1", which
// apiClient already adds as its baseURL, so strip it before requesting.
export async function fetchLocationPhotoUrl(fileUrl) {
  const path = fileUrl.replace(/^\/api\/v1/, '');
  const response = await apiClient.get(path, { responseType: 'blob' });
  return URL.createObjectURL(response.data);
}

// Ask the server to queue a failed photo for AI interpretation again.
export async function retryImageInterpretation(imageId) {
  const { data } = await apiClient.post(`/images/${imageId}/retry`);
  return data.data;
}

// Admin only: removes the original photo file; the row and AI results stay.
export async function deleteLineImage(imageId) {
  const { data } = await apiClient.delete(`/images/${imageId}`);
  return data.data;
}

// Admin only: upload a photo on the web to be interpreted by AI, same as one sent through LINE.
export async function uploadInterpretationImage(locationId, file) {
  const form = new FormData();
  form.append('image', file);
  const { data } = await apiClient.post(`/locations/${locationId}/images`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data.data;
}

// Admin only: every AI attempt for a photo, including the provider's raw answer.
export async function listAiResponses(imageId) {
  const { data } = await apiClient.get(`/images/${imageId}/ai-responses`);
  return data.data;
}

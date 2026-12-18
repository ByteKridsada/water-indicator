import { apiClient } from './client.js';

// Admin only: test-strip brands, each with one colour-chart image.
export async function listStripBrands() {
  const { data } = await apiClient.get('/strip-brands');
  return data.data;
}

export async function createStripBrand({ name, description }) {
  const { data } = await apiClient.post('/strip-brands', { name, description });
  return data.data;
}

export async function updateStripBrand(id, payload) {
  const { data } = await apiClient.patch(`/strip-brands/${id}`, payload);
  return data.data;
}

// The default brand is what teams without their own choice use; setting one clears the old one.
export async function setDefaultStripBrand(id) {
  const { data } = await apiClient.put(`/strip-brands/${id}/default`);
  return data.data;
}

export async function deleteStripBrand(id) {
  await apiClient.delete(`/strip-brands/${id}`);
}

export async function uploadStripBrandChart(id, file) {
  const form = new FormData();
  form.append('image', file);
  const { data } = await apiClient.put(`/strip-brands/${id}/chart`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data.data;
}

// Same bearer-token problem as location photos: chart_image_url starts with "/api/v1",
// which apiClient already adds as its baseURL, so strip it and fetch a blob.
export async function fetchStripBrandChartUrl(chartImageUrl) {
  const path = chartImageUrl.replace(/^\/api\/v1/, '');
  const response = await apiClient.get(path, { responseType: 'blob' });
  return URL.createObjectURL(response.data);
}

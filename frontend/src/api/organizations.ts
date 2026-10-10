import { apiGet, apiPatch, apiPost } from './client';
import type { OrganizationResponse, UserResponse } from './types';

export function createOrganization(name: string): Promise<OrganizationResponse> {
  return apiPost('/organizations', { body: { name } });
}

export function getOrganization(id: string, signal?: AbortSignal): Promise<OrganizationResponse> {
  return apiGet(`/organizations/${encodeURIComponent(id)}`, { signal });
}

export function renameOrganization(id: string, name: string): Promise<OrganizationResponse> {
  return apiPatch(`/organizations/${encodeURIComponent(id)}`, { body: { name } });
}

export function assignOrganizer(organizationId: string, userId: string): Promise<void> {
  return apiPost(`/organizations/${encodeURIComponent(organizationId)}/organizers`, { body: { userId } });
}

export function grantCredits(userId: string, amount: number): Promise<UserResponse> {
  return apiPost(`/users/${encodeURIComponent(userId)}/credits`, { body: { amount } });
}

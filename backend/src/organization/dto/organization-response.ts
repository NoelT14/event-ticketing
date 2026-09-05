import { Role } from '../../users/role.js';
import { Organization } from '../organization.entity.js';

export interface OrganizationResponse {
    id: string;
    name: string;
}

export function toOrganizationResponse(organization: Organization): OrganizationResponse {
    return { id: organization.id, name: organization.name };
}

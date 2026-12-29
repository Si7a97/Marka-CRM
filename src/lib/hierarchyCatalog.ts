import type {
  AccountAdmin,
  ActiveActor,
  ActorRole,
  AuthenticatedContext,
  HierarchyRole,
  RoleName,
  TeamUser,
} from '../types.ts';

export function isValidLogoUrl(url?: string): boolean {
  if (!url) return true;
  const trimmed = url.trim();
  if (!trimmed) return true;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)) {
    return trimmed.length <= 2_500_000;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export const HIERARCHY_RANK: Record<HierarchyRole, number> = {
  root_owner: 4,
  owner_admin: 3,
  business_admin: 2,
  editor: 1,
};

export function resolveActorHierarchyRank(role: ActorRole | HierarchyRole): number {
  switch (role) {
    case 'owner':
    case 'root_owner':
      return HIERARCHY_RANK.root_owner;
    case 'owner_admin':
      return HIERARCHY_RANK.owner_admin;
    case 'business_admin':
      return HIERARCHY_RANK.business_admin;
    case 'business_user':
    case 'editor':
    default:
      return HIERARCHY_RANK.editor;
  }
}

export function getTeamUserDisplayRank(role: RoleName): number {
  if (role === 'Owner') return HIERARCHY_RANK.owner_admin;
  if (role === 'Admin') return HIERARCHY_RANK.business_admin;
  return HIERARCHY_RANK.editor;
}

export function canRemoveTeamUser(
  currentUser: Pick<AuthenticatedContext, 'email' | 'hierarchyRole' | 'permissions'> | null | undefined,
  target: Pick<TeamUser, 'email' | 'role'>,
  isTargetRootOwner = false
): boolean {
  if (!currentUser || isTargetRootOwner) return false;
  if (!currentUser.permissions.includes('users:manage')) return false;
  if (target.email.toLowerCase() === currentUser.email.toLowerCase()) return false;
  if (currentUser.hierarchyRole === 'root_owner' || currentUser.hierarchyRole === 'owner_admin') {
    return true;
  }
  return resolveActorHierarchyRank(currentUser.hierarchyRole) > getTeamUserDisplayRank(target.role);
}

export function canRemoveAccountAdmin(
  activeActor: Pick<ActiveActor, 'email' | 'role'>,
  target: Pick<AccountAdmin, 'email' | 'scopeType'>,
  isTargetRootOwner = false
): boolean {
  if (isTargetRootOwner) return false;
  if (target.email.toLowerCase() === activeActor.email.toLowerCase()) return false;
  if (activeActor.role === 'owner' || activeActor.role === 'owner_admin') {
    return true;
  }
  const actorRank = resolveActorHierarchyRank(activeActor.role);
  const targetRank =
    target.scopeType === 'owner'
      ? HIERARCHY_RANK.owner_admin
      : HIERARCHY_RANK.editor;
  return actorRank > targetRank;
}

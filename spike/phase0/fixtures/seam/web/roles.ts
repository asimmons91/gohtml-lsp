export const ROLES = ["admin", "user"] as const;

export function formatRole(role: string): string {
  return role.toUpperCase();
}

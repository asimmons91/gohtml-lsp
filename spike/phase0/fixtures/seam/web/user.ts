export interface User {
  name: string;
}

export function formatUser(user: unknown): string {
  return String(user);
}

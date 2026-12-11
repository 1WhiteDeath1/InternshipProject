import { hasPermission, type User } from '@/contexts/auth-context';
import type { PermRule } from './types';

export function canUse(user: User | null | undefined, rule: PermRule): boolean {
  return rule.every(group => group.some(p => {
    const [module, action] = p.split(':');
    return hasPermission(user, module, action);
  }));
}

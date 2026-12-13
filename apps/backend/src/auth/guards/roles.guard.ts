import { Injectable, CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../decorators/roles.decorator';

const leadership = ['MANAGER_1', 'MANAGER_2', 'CEO', 'ADMIN', 'MANAGER'];
const departmentAccess: Record<string, string[]> = {
  users: ['customer support', 'trust & safety', 'trust and safety', 'operations'],
  complaints: ['customer support', 'trust & safety', 'trust and safety', 'legal & compliance', 'legal and compliance'],
  kyc: ['kyc & verification', 'trust & safety', 'trust and safety', 'customer support', 'legal & compliance'],
  verifications: ['kyc & verification', 'trust & safety', 'trust and safety', 'customer support', 'legal & compliance'],
  marketplace: ['creator partnerships', 'sales & business development', 'sales and business development', 'operations'],
  payments: ['finance & accounting', 'finance and accounting'],
  vip: ['finance & accounting', 'finance and accounting'],
  ads: ['marketing', 'content & community', 'content and community', 'creator partnerships'],
  creators: ['creator partnerships', 'content & community', 'content and community', 'marketing'],
  'ai-tools': ['engineering & development', 'engineering and development', 'product & design', 'product and design'],
  analytics: ['data & analytics', 'data and analytics', 'marketing', 'finance & accounting'],
  security: ['security', 'engineering & development', 'engineering and development', 'trust & safety', 'trust and safety'],
  settings: ['administration', 'operations', 'human resources'],
  performance: ['human resources', 'administration', 'operations'],
  moderation: ['trust & safety', 'trust and safety', 'content & community', 'content and community'],
};

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(), context.getClass(),
    ]);
    if (!requiredRoles) return true;
    const request = context.switchToHttp().getRequest();
    const user = request.user;
    if (!requiredRoles.some((role) => user?.roles?.includes(role))) return false;

    const path = String(request.originalUrl || request.url || '').split('?')[0];
    if (!path.startsWith('/admin/') && !path.startsWith('/vip/admin/')) return true;
    if (user?.adminRole === 'SUPER_ADMIN') return true;

    const route = path.startsWith('/vip/admin/') ? 'vip' : path.replace(/^\/admin\//, '').split('/')[0];
    if (route === 'personnel') return false;
    if (route === 'dashboard' || route === 'my-messages' || route === 'messages') return true;
    if (leadership.includes(user?.adminRole)) return true;

    const department = String(user?.department || '').toLowerCase();
    const allowed = departmentAccess[route] || [];
    return allowed.some((value) => department.includes(value));
  }
}

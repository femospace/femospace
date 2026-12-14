import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { AuditService } from './audit.service';

@Injectable()
export class AdminActivityInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): any {
    const http = context.switchToHttp();
    const req = http.getRequest<any>();
    const res = http.getResponse<any>();
    const path = String(req.originalUrl || req.url || '').split('?')[0];
    const actor = req.user || {};
    if (!actor.adminRole || path.startsWith('/admin/tasks/activity')) return next.handle();

    const method = String(req.method || 'GET').toUpperCase();
    const startedAt = new Date();
    const queryKeys = Object.keys(req.query || {});
    const bodyKeys = Object.keys(req.body || {}).filter((key) => !/password|secret|token|code|otp|authorization/i.test(key));
    const params = req.params || {};
    const searchTerm = String(req.query?.q || req.query?.search || req.query?.query || req.query?.term || '').slice(0, 180);
    const searchPerformed = queryKeys.some((key) => ['q', 'search', 'query', 'term'].includes(key.toLowerCase()));

    const fieldLabels: Record<string, string> = {
      email: 'email address', username: 'username', femoMail: 'FemoMail', roles: 'roles',
      isEmailVerified: 'email verification', isPhoneVerified: 'phone verification', isVip: 'VIP status',
      vipExpiresAt: 'VIP expiry', isCreatorCertified: 'creator certification', profile: 'profile details',
      phone: 'phone number', preferences: 'preferences', status: 'account status', isActive: 'active status',
      firstName: 'first name', lastName: 'last name', department: 'department', jobTitle: 'job title',
      salary: 'salary', serviceNumber: 'service number', avatarUrl: 'profile image', notes: 'notes',
    };
    const isManagedUserUpdate = method === 'PATCH' && path.startsWith('/admin/users/') && path.split('/').length === 4;
    const explicitChanges = req.adminActivityDetails?.fieldChanges;
    const readableFields = isManagedUserUpdate && Array.isArray(explicitChanges)
      ? explicitChanges.map((change: any) => String(change.field))
      : bodyKeys.map((key) => fieldLabels[key] || key.replace(/([A-Z])/g, ' $1').toLowerCase());
    const safeValue = (value: any): string => {
      if (value === null || value === undefined || value === '') return '(empty)';
      if (typeof value === 'boolean') return value ? 'Yes' : 'No';
      if (Array.isArray(value)) return value.map((item) => typeof item === 'object' ? JSON.stringify(item) : String(item)).join(', ').slice(0, 240);
      if (typeof value === 'object') return Object.entries(value).map(([k, v]) => k + ': ' + safeValue(v)).join('; ').slice(0, 300);
      if (typeof value === 'string' && value.startsWith('data:image/')) return '[profile image uploaded]';
      return String(value).slice(0, 240);
    };
    const fieldChanges = isManagedUserUpdate && Array.isArray(explicitChanges) ? explicitChanges : Object.entries(req.body || {})
      .filter(([key]) => !/password|secret|token|code|otp|authorization|avatarurl/i.test(key))
      .map(([key, value]) => ({ field: fieldLabels[key] || key.replace(/([A-Z])/g, ' $1').toLowerCase(), newValue: safeValue(value) }));

    const route = path.toLowerCase();
    let activityDescription = '';
    if (method === 'GET' && route.includes('/users')) activityDescription = searchPerformed ? 'Searched the FemoSpace user directory' : 'Viewed the FemoSpace user directory';
    else if (method === 'GET' && route.includes('/personnel')) activityDescription = 'Viewed staff records';
    else if (method === 'GET') activityDescription = 'Viewed ' + route.replace('/admin/', '').replace(/[\\/_-]+/g, ' ').trim();
    else if (method === 'PATCH' && route.includes('/users/')) activityDescription = isManagedUserUpdate && req.adminActivityDetails?.activityDescription ? req.adminActivityDetails.activityDescription : 'Updated FemoSpace user account' + (readableFields.length ? ': ' + readableFields.join(', ') : '');
    else if (method === 'PATCH' && route.includes('/personnel/')) activityDescription = 'Updated employee profile' + (readableFields.length ? ': ' + readableFields.join(', ') : '');
    else if (method === 'DELETE' && route.includes('/users/')) activityDescription = 'Deleted a FemoSpace user account';
    else if (method === 'DELETE' && route.includes('/personnel/')) activityDescription = 'Deleted an employee record';
    else if (method === 'POST' && route.includes('/users')) activityDescription = 'Created a FemoSpace user account';
    else if (method === 'POST' && route.includes('/tasks')) activityDescription = 'Created or changed a staff task';
    else activityDescription = method + ' ' + path;

    const metadata = {
      actorAdminId: String(actor.adminId || actor.sub || ''),
      actorName: [actor.firstName, actor.lastName].filter(Boolean).join(' ') || 'Admin',
      actorRole: String(actor.adminRole || 'ADMIN'),
      department: String(actor.department || ''),
      method,
      endpoint: path,
      activityDescription,
      changeSummary: readableFields.join(', '),
      fieldChanges,
      changeMethod: method + ' ' + path,
      queryKeys,
      searchPerformed,
      searchTermLength: searchTerm.length,
      searchTerm,
      submittedFieldNames: bodyKeys,
      targetRecordId: String(params.id || params.userId || params.staffId || ''),
      taskSource: method === 'PATCH' && path.endsWith('/claim') ? 'SELF_SELECTED' : (req.body?.taskSource === 'EMERGENCY' || req.query?.emergency === 'true' ? 'EMERGENCY' : 'AUTO_TRACKED'),
      startedAt: startedAt.toISOString(),
    };
    const action = method === 'GET' ? (searchPerformed ? 'ADMIN_SEARCH' : 'ADMIN_VIEW') :
      method === 'DELETE' ? 'ADMIN_DELETE' : method === 'POST' ? 'ADMIN_CREATE_OR_ACTION' : 'ADMIN_UPDATE_OR_ACTION';

    res.once('finish', () => {
      void this.audit.log({
        action,
        category: 'ADMIN_ACTIVITY',
        metadata: { ...metadata, ...(req.adminActivityDetails || {}), completedAt: new Date().toISOString(), httpStatus: Number(res.statusCode || 200) },
        status: Number(res.statusCode || 200) >= 400 ? 'FAILURE' : 'SUCCESS',
        ipAddress: String(req.ip || ''),
        userAgent: String(req.headers?.['user-agent'] || ''),
      }).catch(() => undefined);
    });
    return next.handle();
  }
}

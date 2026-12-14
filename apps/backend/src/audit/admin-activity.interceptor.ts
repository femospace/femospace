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
    const metadata = {
      actorAdminId: String(actor.adminId || actor.sub || ''),
      actorName: [actor.firstName, actor.lastName].filter(Boolean).join(' ') || 'Admin',
      actorRole: String(actor.adminRole || 'ADMIN'),
      department: String(actor.department || ''),
      method,
      endpoint: path,
      queryKeys,
      searchPerformed: queryKeys.some((key) => ['q', 'search', 'query', 'term'].includes(key.toLowerCase())),
      searchTermLength: String(req.query?.q || req.query?.search || req.query?.query || '').length || 0,
      searchTerm: String(req.query?.q || req.query?.search || req.query?.query || '').slice(0, 180),
      submittedFieldNames: bodyKeys,
      targetRecordId: String(params.id || params.userId || params.staffId || ''),
      taskSource: method === 'PATCH' && path.endsWith('/claim') ? 'SELF_SELECTED' : (req.body?.taskSource === 'EMERGENCY' || req.query?.emergency === 'true' ? 'EMERGENCY' : 'AUTO_TRACKED'),
      activityDescription,\n      changeSummary: readableFields.length ? readableFields.join(', ') : '',\n      startedAt: startedAt.toISOString(),
    };
    const fieldLabels: Record<string, string> = {
      email: 'email address', username: 'username', femoMail: 'FemoMail', roles: 'roles',
      isEmailVerified: 'email verification', isPhoneVerified: 'phone verification', isVip: 'VIP status',
      vipExpiresAt: 'VIP expiry', isCreatorCertified: 'creator certification', profile: 'profile details',
      phone: 'phone number', preferences: 'preferences', status: 'account status', isActive: 'active status',
      firstName: 'first name', lastName: 'last name', department: 'department', jobTitle: 'job title',
      salary: 'salary', serviceNumber: 'service number', avatarUrl: 'profile image', notes: 'notes',
    };
    const readableFields = bodyKeys.map((key) => fieldLabels[key] || key.replace(/([A-Z])/g, ' $1').toLowerCase());
    const route = path.toLowerCase();
    let activityDescription = '';
    if (method === 'GET' && route.includes('/users')) activityDescription = metadata.searchPerformed ? 'Searched the FemoSpace user directory' : 'Viewed the FemoSpace user directory';
    else if (method === 'GET' && route.includes('/personnel')) activityDescription = 'Viewed staff records';
    else if (method === 'GET') activityDescription = 'Viewed ' + route.replace(/^\\/admin\\//, '').replace(/[\\/_-]+/g, ' ').trim();
    else if (method === 'PATCH' && route.includes('/users/')) activityDescription = 'Updated FemoSpace user account' + (readableFields.length ? ': ' + readableFields.join(', ') : '');
    else if (method === 'PATCH' && route.includes('/personnel/')) activityDescription = 'Updated employee profile' + (readableFields.length ? ': ' + readableFields.join(', ') : '');
    else if (method === 'DELETE' && route.includes('/users/')) activityDescription = 'Deleted a FemoSpace user account';
    else if (method === 'DELETE' && route.includes('/personnel/')) activityDescription = 'Deleted an employee record';
    else if (method === 'POST' && route.includes('/users')) activityDescription = 'Created a FemoSpace user account';
    else if (method === 'POST' && route.includes('/tasks')) activityDescription = 'Created or changed a staff task';
    else activityDescription = method + ' ' + path;
    const action = method === 'GET' ? (metadata.searchPerformed ? 'ADMIN_SEARCH' : 'ADMIN_VIEW') :
      method === 'DELETE' ? 'ADMIN_DELETE' : method === 'POST' ? 'ADMIN_CREATE_OR_ACTION' : 'ADMIN_UPDATE_OR_ACTION';

    res.once('finish', () => {
      void this.audit.log({
        action,
        category: 'ADMIN_ACTIVITY',
        metadata: { ...metadata, completedAt: new Date().toISOString(), httpStatus: Number(res.statusCode || 200) },
        status: Number(res.statusCode || 200) >= 400 ? 'FAILURE' : 'SUCCESS',
        ipAddress: String(req.ip || ''),
        userAgent: String(req.headers?.['user-agent'] || ''),
      }).catch(() => undefined);
    });
    return next.handle();
  }
}
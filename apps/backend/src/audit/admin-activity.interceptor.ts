import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { tap } from 'rxjs';
import { AuditService } from './audit.service';

@Injectable()
export class AdminActivityInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): any {
    const http = context.switchToHttp();
    const req = http.getRequest<any>();
    const res = http.getResponse<any>();
    const path = String(req.originalUrl || req.url || '').split('?')[0];
    if (!path.startsWith('/admin/') || path === '/admin/auth/login' || path.startsWith('/admin/tasks/activity')) {
      return next.handle();
    }

    const method = String(req.method || 'GET').toUpperCase();
    const actor = req.user || {};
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
      taskSource: method === 'PATCH' && /\\/claim$/.test(path) ? 'SELF_SELECTED' : (req.body?.taskSource === 'EMERGENCY' || req.query?.emergency === 'true' ? 'EMERGENCY' : 'AUTO_TRACKED'),
      startedAt: startedAt.toISOString(),
    };
    const action = method === 'GET' ? (metadata.searchPerformed ? 'ADMIN_SEARCH' : 'ADMIN_VIEW') :
      method === 'DELETE' ? 'ADMIN_DELETE' : method === 'POST' ? 'ADMIN_CREATE_OR_ACTION' : 'ADMIN_UPDATE_OR_ACTION';

    return (next.handle() as any).pipe(
      (tap({
        next: () => {
          void this.audit.log({
            action,
            category: 'ADMIN_ACTIVITY',
            metadata: { ...metadata, completedAt: new Date().toISOString(), httpStatus: Number(res.statusCode || 200) },
            status: Number(res.statusCode || 200) >= 400 ? 'FAILURE' : 'SUCCESS',
            ipAddress: String(req.ip || ''),
            userAgent: String(req.headers?.['user-agent'] || ''),
          }).catch(() => undefined);
        },
        error: (error) => {
          void this.audit.log({
            action,
            category: 'ADMIN_ACTIVITY',
            metadata: { ...metadata, completedAt: new Date().toISOString(), httpStatus: Number(error?.status || 500), error: String(error?.message || 'Request failed').slice(0, 240) },
            status: 'FAILURE',
            ipAddress: String(req.ip || ''),
            userAgent: String(req.headers?.['user-agent'] || ''),
          }).catch(() => undefined);
        },
      }) as any),
    ) as any;
  }
}
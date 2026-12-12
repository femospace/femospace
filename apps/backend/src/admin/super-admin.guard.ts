import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
@Injectable()
export class SuperAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    if (request.user?.adminRole !== 'SUPER_ADMIN') throw new ForbiddenException('Only the Super Admin can access personnel administration');
    return true;
  }
}

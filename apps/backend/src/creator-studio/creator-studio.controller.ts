import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CreatorStudioService } from './creator-studio.service';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';

@Controller('creator-studio')
@UseGuards(JwtAuthGuard)
export class CreatorStudioController {
  constructor(private service: CreatorStudioService) {}
  private userId(req:any) { return req.user.sub || req.user.id || req.user.userId; }

  @Get('notifications') creatorNotifications(@Req() req:any) { return this.service.creatorNotificationList(this.userId(req)); }
  @Get('notifications/unread-count') creatorUnreadCount(@Req() req:any) { return this.service.creatorUnreadCount(this.userId(req)); }
  @Patch('notifications/:id/read') markCreatorNotificationRead(@Req() req:any,@Param('id') id:string) { return this.service.markCreatorNotificationRead(this.userId(req),id); }
  @Get('settings') creatorSettings(@Req() req:any) { return this.service.getCreatorSettings(this.userId(req)); }
  @Patch('settings') updateCreatorSettings(@Req() req:any,@Body() body:any) { return this.service.updateCreatorSettings(this.userId(req),body); }

  @Post(':type') create(@Req() req:any,@Param('type') type:string,@Body() body:any) { return this.service.create(this.userId(req),type,body); }
  @UseGuards(RolesGuard)
  @Roles('admin')
  @Get('admin/entities')
  adminEntities(@Query('type') type?: string) { return this.service.listAllForAdmin(type); }
  @UseGuards(RolesGuard)
  @Roles('admin')
  @Get('admin/users/lookup/:femoId')
  adminResolveUserByFemoId(@Param('femoId') femoId: string) { return this.service.adminResolveUserByFemoId(femoId); }

  @UseGuards(RolesGuard)
  @Roles('admin')
  @Get('admin/users/:userId/entities')
  adminUserEntities(@Param('userId') userId: string) { return this.service.adminEntitiesForUser(userId); }

  @UseGuards(RolesGuard)
  @Roles('admin')
  @Get('admin/entities/:id')
  adminEntityDetails(@Param('id') id: string) { return this.service.adminEntityDetails(id); }

  @UseGuards(RolesGuard)
  @Roles('admin')
  @Patch('admin/entities/:id')
  adminUpdateEntity(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.service.adminUpdateEntity(id, body, req.user);
  }

  @UseGuards(RolesGuard)
  @Roles('admin')
  @Patch('admin/entities/:id/status')
  adminSetEntityStatus(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.service.adminSetEntityStatus(id, String(body?.action || ''), String(body?.reason || ''), req.user, Number(body?.durationDays) || undefined, Number(body?.durationMonths) || undefined);
  }

  @Get('author-invites') authorInvites(@Req() req:any) { return this.service.myAuthorInvites(this.userId(req)); }
  @Post('entity/:id/author-invite-response') authorInviteResponse(@Req() req:any,@Param('id') id:string,@Body('decision') decision:string) { return this.service.respondToAuthorInvite(this.userId(req),id,decision); }
  @Get('mine') mine(@Req() req:any,@Query('type') type?:string) { return this.service.listMine(this.userId(req),type); }
  @Get(':type/discover') discover(@Param('type') type:string,@Query('page') page?:string,@Query('limit') limit?:string,@Query('search') search?:string) { return this.service.listPublic(type,Number(page)||1,Number(limit)||20,search||''); }
  @Get('entity/:id') getOne(@Req() req:any,@Param('id') id:string) { return this.service.getOne(this.userId(req),id); }
  @Patch('entity/:id') update(@Req() req:any,@Param('id') id:string,@Body() body:any) { return this.service.update(this.userId(req),id,body); }
  @Delete('entity/:id') remove(@Req() req:any,@Param('id') id:string) { return this.service.remove(this.userId(req),id); }
  @Post('entity/:id/join') join(@Req() req:any,@Param('id') id:string) { return this.service.join(this.userId(req),id); }
  @Delete('entity/:id/membership') leave(@Req() req:any,@Param('id') id:string) { return this.service.leave(this.userId(req),id); }
  @Get('entity/:id/members') members(@Req() req:any,@Param('id') id:string) { return this.service.members(this.userId(req),id); }
  @Patch('entity/:id/members/:memberId') setMember(@Req() req:any,@Param('id') id:string,@Param('memberId') memberId:string,@Body('status') status:string) { return this.service.setMemberStatus(this.userId(req),id,memberId,status); }
}

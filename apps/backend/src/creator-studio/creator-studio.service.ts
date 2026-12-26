import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { CreatorEntity, CreatorEntityDocument } from './schemas/creator-entity.schema';
import { CreatorStudioNotification, CreatorStudioNotificationDocument, CreatorStudioSettings, CreatorStudioSettingsDocument } from './schemas/creator-studio-preferences.schema';
import { NotificationsService } from '../notifications/notifications.service';

@Injectable()
export class CreatorStudioService {
  constructor(@InjectModel(CreatorEntity.name) private entities: Model<CreatorEntityDocument>, @InjectModel(CreatorStudioNotification.name) private creatorNotifications: Model<CreatorStudioNotificationDocument>, @InjectModel(CreatorStudioSettings.name) private settings: Model<CreatorStudioSettingsDocument>, private notificationsService: NotificationsService) {}

  private normalizeType(type: string) {
    if (!['page', 'group', 'channel'].includes(type)) throw new BadRequestException('Unsupported creator entity type');
    return type;
  }
  private async expireCreatorSpaceRestrictions() {
    await this.entities.updateMany(
      {status:'restricted',restrictionExpiresAt:{$ne:null,$lte:new Date()}},
      {$set:{status:'active',restrictionType:null,restrictionReason:'',restrictionStartedAt:null,restrictionExpiresAt:null}},
    ).exec();
  }
  private async owned(userId: string, id: string) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Creator space not found');
    const entity = await this.entities.findById(id).exec();
    if (!entity || entity.status !== 'active') throw new NotFoundException('Creator space not found');
    const owner = String(entity.ownerId) === userId;
    const admin = entity.members.some(m => String(m.userId) === userId && ['owner','admin'].includes(m.role) && m.status === 'active');
    if (!owner && !admin) throw new ForbiddenException('You do not have permission to manage this space');
    return entity;
  }
  async create(userId: string, type: string, body: any) {
    this.normalizeType(type);
    const name = String(body?.name || '').trim();
    if (name.length < 2 || name.length > 80) throw new BadRequestException('Name must be 2–80 characters');
    const slug = String(body?.slug || name).toLowerCase().trim().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
    if (slug.length < 3) throw new BadRequestException('Choose a longer unique name');
    if (await this.entities.exists({ slug })) throw new ConflictException('This page, group or channel address is already taken');
    const creatorSettings = await this.settings.findOne({userId:new Types.ObjectId(userId)}).lean().exec();
    const configuredVisibility = type === 'page' ? creatorSettings?.defaultPageVisibility : type === 'group' ? creatorSettings?.defaultGroupVisibility : creatorSettings?.defaultChannelVisibility;
    const visibility = ['public','private','hidden'].includes(body.visibility) ? body.visibility : (configuredVisibility || (type === 'group' ? 'private' : 'public'));
    const description=String(body.description||'').trim();
    const bio=String(body.bio||'').trim();
    if(description.split(/\s+/).filter(Boolean).length>750) throw new BadRequestException('Description must be 750 words or fewer');
    if(bio.split(/\s+/).filter(Boolean).length>100) throw new BadRequestException('Bio must be 100 words or fewer');
    const targetCountries: string[] = Array.isArray(body.targetCountries) ? Array.from(new Set<string>((body.targetCountries as any[]).map((v:any)=>String(v).trim().toUpperCase()).filter((v:string)=>Boolean(v)))).slice(0,30) : [];
    const authorIds: string[] = Array.isArray(body.authorIds) ? Array.from(new Set<string>((body.authorIds as any[]).map((v:any)=>String(v)).filter((v:string)=>Types.ObjectId.isValid(v)&&v!==userId))).slice(0,5) : [];
    const entity: any = await this.entities.create({
      type, name, slug, description, bio, ownerId: new Types.ObjectId(userId), visibility,
      categories: Array.isArray(body.categories) ? body.categories.slice(0,10).map((v:any)=>String(v).slice(0,40)) : [],
      avatarUrl: String(body.avatarUrl || ''), coverUrl: String(body.coverUrl || ''),
      targetCountries,
      authorInvites:authorIds.map((id:string)=>({userId:new Types.ObjectId(id),status:'pending'})),
      members: [{ userId: new Types.ObjectId(userId), role: 'owner', status: 'active' }],
    });
    for(const id of authorIds) {
      const message='You have been invited to publish posts, videos and reels for '+name+'.';
      await this.creatorNotifications.create({recipientId:new Types.ObjectId(id),creatorEntityId:entity._id,type:'member_request',title:'Creator author invitation',message,targetUrl:'/creator'});
      await this.notificationsService.createNotification({
        userId:id,type:'creator_author_invite',category:'community',title:'Creator author invitation',
        message,senderId:userId,entityType:type,entityId:String(entity._id),priority:'high'
      });
    }
    return entity;
  }
  async listMine(userId: string, type?: string) {
    await this.expireCreatorSpaceRestrictions();
    const filter: any = { status: 'active', $or: [{ ownerId: new Types.ObjectId(userId) }, { members: { $elemMatch: { userId: new Types.ObjectId(userId), role: { $in: ['owner', 'admin'] }, status: 'active' } } }] };
    if (type) filter.type = this.normalizeType(type);
    return this.entities.find(filter).sort({ updatedAt: -1 }).lean().exec();
  }
  async listAllForAdmin(type?: string) {
    const filter: any = { status: { $ne: 'deleted' } };
    if (type) filter.type = this.normalizeType(type);
    const records: any[] = await this.entities.find(filter)
      .populate('ownerId', 'username email femoMail femoId profile isCreatorCertified')
      .populate('members.userId', 'username email femoMail femoId profile')
      .sort({ createdAt: -1 }).lean().exec();
    return records.map((entity: any) => {
      const active = (entity.members || []).filter((member: any) => member.status === 'active');
      return {
        ...entity,
        stats: {
          membersCount: active.length,
          subscribersCount: active.filter((member: any) => member.role === 'subscriber').length,
          followersCount: entity.type === 'channel'
            ? active.filter((member: any) => member.role === 'subscriber').length
            : active.filter((member: any) => !['owner', 'admin'].includes(member.role)).length,
        },
      };
    });
  }

  async listPublic(type: string, page = 1, limit = 20, search = '') {
    await this.expireCreatorSpaceRestrictions();
    this.normalizeType(type);
    const safePage = Math.max(1, Number(page) || 1), safeLimit = Math.min(50, Math.max(1, Number(limit) || 20));
    const filter: any = { type, status: 'active', visibility: 'public' };
    if (search.trim()) filter.$or = [{ name: { $regex: search.trim().slice(0,60), $options: 'i' } }, { description: { $regex: search.trim().slice(0,100), $options: 'i' } }];
    const [data,total] = await Promise.all([this.entities.find(filter).sort({createdAt:-1}).skip((safePage-1)*safeLimit).limit(safeLimit).lean().exec(),this.entities.countDocuments(filter)]);
    return { data, meta: { page:safePage, limit:safeLimit, total, hasMore:safePage*safeLimit<total } };
  }
  async getOne(userId: string, id: string) {
    await this.expireCreatorSpaceRestrictions();
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Creator space not found');
    const entity = await this.entities.findById(id).lean().exec();
    if (!entity || entity.status !== 'active') throw new NotFoundException('Creator space not found');
    const member = (entity.members || []).some((m:any)=>String(m.userId)===userId && m.status==='active');
    if (entity.visibility !== 'public' && String(entity.ownerId)!==userId && !member) throw new NotFoundException('Creator space not found');
    const activeMembers = (entity.members || []).filter((m:any)=>m.status==='active');
    const followersCount = entity.type === 'channel'
      ? activeMembers.filter((m:any)=>m.role==='subscriber').length
      : activeMembers.filter((m:any)=>m.role!=='owner' && m.role!=='admin').length;
    return { ...entity, stats: { followersCount, followingCount: followersCount, membersCount: activeMembers.length, subscribersCount: activeMembers.filter((m:any)=>m.role==='subscriber').length } };
  }
  async update(userId: string, id: string, body: any) {
    const entity = await this.owned(userId,id);
    if (String(entity.ownerId) !== userId) throw new ForbiddenException('Only the primary owner can edit this creator space');
    const updates: any = {};
    for (const key of ['name','description','bio','visibility','avatarUrl','coverUrl','categories','targetCountries','location','socialLinks']) if (body[key] !== undefined) updates[key] = body[key];
    if (typeof updates.name === 'string') {
      updates.name=updates.name.trim().slice(0,80);
      if(updates.name.length<2) throw new BadRequestException('Name is too short');
      if (updates.name === entity.name) delete updates.name;
      else {
        // Only the primary owner may rename a space, once every 120 days.
        if (String(entity.ownerId) !== userId) throw new ForbiddenException('Only the primary admin can change this name');
        const lastChanged = entity.nameChangedAt ? new Date(entity.nameChangedAt).getTime() : 0;
        const remaining = lastChanged + 120 * 24 * 60 * 60 * 1000 - Date.now();
        if (remaining > 0) throw new BadRequestException('The name can be changed again after the 120-day waiting period');
        updates.nameChangedAt = new Date();
      }
    }
    if (typeof updates.description === 'string') { updates.description=updates.description.trim(); if(updates.description.split(/\s+/).filter(Boolean).length>750) throw new BadRequestException('Description must be 750 words or fewer'); }
    if (typeof updates.bio === 'string') { updates.bio=updates.bio.trim(); if(updates.bio.split(/\s+/).filter(Boolean).length>100) throw new BadRequestException('Bio must be 100 words or fewer'); }
    if (updates.targetCountries !== undefined && !Array.isArray(updates.targetCountries)) throw new BadRequestException('Invalid target countries');
    if (updates.location !== undefined) updates.location = String(updates.location || '').trim().slice(0,160);
    if (updates.socialLinks !== undefined) {
      if (!updates.socialLinks || typeof updates.socialLinks !== 'object' || Array.isArray(updates.socialLinks)) throw new BadRequestException('Invalid social links');
      const clean: Record<string,string> = {};
      for (const key of ['website','facebook','youtube','instagram','tiktok','x']) {
        const value = String(updates.socialLinks[key] || '').trim();
        if (value) {
          let parsed: URL;
          try { parsed = new URL(value); } catch { throw new BadRequestException('Social links must be valid URLs'); }
          if (!['http:','https:'].includes(parsed.protocol)) throw new BadRequestException('Social links must use HTTPS or HTTP');
          clean[key] = parsed.toString();
        }
      }
      updates.socialLinks = clean;
    }
    if (updates.visibility && !['public','private','hidden'].includes(updates.visibility)) throw new BadRequestException('Invalid visibility');
    return this.entities.findByIdAndUpdate(entity._id, {$set:updates},{new:true,runValidators:true}).exec();
  }
  async remove(userId: string, id: string) {
    const entity = await this.owned(userId,id);
    await this.entities.findByIdAndUpdate(entity._id,{$set:{status:'deleted'}}).exec();
    return {success:true};
  }
  async join(userId: string, id: string) {
    const entity = await this.entities.findById(id).exec();
    if(!entity || entity.status!=='active') throw new NotFoundException('Creator space not found');
    const existing = entity.members.find(m=>String(m.userId)===userId);
    if(existing && existing.status==='active') return {success:true, joined:true};
    if(existing) { existing.status = entity.type==='group' && entity.visibility==='private' ? 'pending' : 'active'; await entity.save(); }
    else entity.members.push({userId:new Types.ObjectId(userId),role:entity.type==='channel'?'subscriber':'member',status:entity.type==='group'&&entity.visibility==='private'?'pending':'active',joinedAt:new Date()} as any), await entity.save();
    if(String(entity.ownerId)!==userId) { const pending=entity.members.some(m=>String(m.userId)===userId&&m.status==='pending'); const prefs:any=await this.settings.findOne({userId:entity.ownerId}).lean().exec(); const enabled=prefs?.inAppNotifications!==false && (pending?prefs?.memberRequests!==false:prefs?.newMembers!==false); if(enabled) await this.creatorNotifications.create({recipientId:entity.ownerId,creatorEntityId:entity._id,type:pending?'member_request':entity.type==='channel'?'subscriber_joined':'member_joined',title:pending?'New member request':entity.type==='channel'?'New subscriber':'New member',message:'A user joined or requested to join '+entity.name+'.',targetUrl:'/creator'}); }
    return {success:true,joined:true,pending:entity.members.some(m=>String(m.userId)===userId&&m.status==='pending')};
  }
  async leave(userId: string, id: string) {
    const entity = await this.entities.findById(id).exec();
    if(!entity) throw new NotFoundException('Creator space not found');
    if(String(entity.ownerId)===userId) throw new ForbiddenException('Transfer ownership before leaving your own space');
    await this.entities.updateOne({_id:entity._id},{$pull:{members:{userId:new Types.ObjectId(userId)}}}).exec();
    return {success:true,joined:false};
  }
  async members(userId: string, id: string) {
    const entity = await this.owned(userId,id);
    return entity.members;
  }
  async creatorNotificationList(userId: string) {
    return this.creatorNotifications.find({recipientId:new Types.ObjectId(userId)}).sort({createdAt:-1}).limit(50).lean().exec();
  }
  async creatorUnreadCount(userId: string) {
    const count=await this.creatorNotifications.countDocuments({recipientId:new Types.ObjectId(userId),read:false});
    return {count};
  }
  async markCreatorNotificationRead(userId: string,id: string) {
    if(!Types.ObjectId.isValid(id)) throw new NotFoundException('Notification not found');
    const result=await this.creatorNotifications.updateOne({_id:new Types.ObjectId(id),recipientId:new Types.ObjectId(userId)},{$set:{read:true}});
    if(!result.matchedCount) throw new NotFoundException('Notification not found');
    return {success:true};
  }
  async getCreatorSettings(userId: string) {
    const defaults={userId:new Types.ObjectId(userId)};
    return this.settings.findOneAndUpdate(defaults,{$setOnInsert:defaults},{upsert:true,new:true,setDefaultsOnInsert:true}).lean().exec();
  }
  async updateCreatorSettings(userId: string,body: any) {
    const allowed=['emailNotifications','inAppNotifications','memberRequests','newMembers','comments','reactions','contentPerformance','defaultPageVisibility','defaultGroupVisibility','defaultChannelVisibility','allowMemberPosts','requireApprovalForMemberPosts'];
    const updates:any={};
    for(const key of allowed) if(body?.[key]!==undefined) updates[key]=body[key];
    for(const key of ['emailNotifications','inAppNotifications','memberRequests','newMembers','comments','reactions','contentPerformance','allowMemberPosts','requireApprovalForMemberPosts']) if(updates[key]!==undefined && typeof updates[key]!=='boolean') throw new BadRequestException('Invalid setting: '+key);
    for(const key of ['defaultPageVisibility','defaultGroupVisibility','defaultChannelVisibility']) if(updates[key]!==undefined && !['public','private','hidden'].includes(updates[key])) throw new BadRequestException('Invalid visibility setting');
    return this.settings.findOneAndUpdate({userId:new Types.ObjectId(userId)},{$set:updates,$setOnInsert:{userId:new Types.ObjectId(userId)}},{upsert:true,new:true,runValidators:true,setDefaultsOnInsert:true}).lean().exec();
  }


  async respondToAuthorInvite(userId:string,id:string,decision:string) {
    if(!Types.ObjectId.isValid(id)||!['accept','decline'].includes(decision)) throw new BadRequestException('Invalid invitation response');
    const entity=await this.entities.findOne({_id:new Types.ObjectId(id),'authorInvites.userId':new Types.ObjectId(userId)}).exec();
    if(!entity) throw new NotFoundException('Author invitation not found');
    const invite:any=entity.authorInvites.find((item:any)=>String(item.userId)===userId);
    if(!invite||invite.status!=='pending') throw new BadRequestException('This invitation is no longer pending');
    invite.status=decision==='accept'?'active':'declined';
    if(decision==='accept') {
      const member=entity.members.find(m=>String(m.userId)===userId);
      if(member){member.role='author';member.status='active';}
      else entity.members.push({userId:new Types.ObjectId(userId),role:'author',status:'active',joinedAt:new Date()} as any);
    }
    await entity.save();
    await this.creatorNotifications.create({recipientId:entity.ownerId,creatorEntityId:entity._id,type:'system',title:decision==='accept'?'Author invitation accepted':'Author invitation declined',message:'An invited author '+(decision==='accept'?'accepted':'declined')+' for '+entity.name+'.',targetUrl:'/creator'});
    return {success:true,status:invite.status,entityId:String(entity._id)};
  }
  async myAuthorInvites(userId:string) {
    const entities:any[] = await this.entities.find({'authorInvites.userId':new Types.ObjectId(userId),'authorInvites.status':'pending'}).select('type name slug avatarUrl coverUrl ownerId authorInvites').lean().exec();
    return entities.flatMap((entity:any) => (entity.authorInvites || [])
      .filter((invite:any) => String(invite.userId) === userId && invite.status === 'pending')
      .map((invite:any) => ({ _id:String(entity._id), name:entity.name, type:entity.type, slug:entity.slug, avatarUrl:entity.avatarUrl || '', coverUrl:entity.coverUrl || '', ownerId:String(entity.ownerId), invitedAt:invite.createdAt || entity.createdAt })));
  }

  async setMemberStatus(userId: string,id:string,memberId:string,status:string) {
    const entity=await this.owned(userId,id);
    if(!Types.ObjectId.isValid(memberId)||!['active','pending','banned'].includes(status)) throw new BadRequestException('Invalid member update');
    const member=entity.members.find(m=>String(m.userId)===memberId);
    if(!member||member.role==='owner') throw new NotFoundException('Member not found');
    member.status=status; await entity.save(); return {success:true};
  }
  // Super-admin user-management view: include spaces owned, administered or authored by this user.
  async adminEntitiesForUser(userId: string) {
    await this.expireCreatorSpaceRestrictions();
    if (!Types.ObjectId.isValid(userId)) throw new NotFoundException('User not found');
    const uid = new Types.ObjectId(userId);
    const records: any[] = await this.entities.find({
      $or: [{ ownerId: uid }, { members: { $elemMatch: { userId: uid, role: { $in: ['owner','admin','moderator','author'] } } } }, { 'authorInvites.userId': uid }],
    })
      .populate('ownerId', 'username email femoMail femoId profile roles')
      .populate('members.userId', 'username email femoMail femoId profile roles')
      .populate('authorInvites.userId', 'username email femoMail femoId profile roles')
      .sort({ createdAt: -1 }).lean().exec();
    return records.map((entity: any) => ({
      ...entity,
      primaryAdmin: entity.ownerId || null,
      admins: (entity.members || []).filter((m: any) => ['owner','admin','moderator'].includes(m.role)),
      authors: (entity.members || []).filter((m: any) => m.role === 'author'),
      userRelationship: String(entity.ownerId?._id || entity.ownerId) === userId ? 'owner'
        : (entity.members || []).some((m: any) => String(m.userId?._id || m.userId) === userId && ['admin','moderator'].includes(m.role)) ? 'admin'
        : (entity.members || []).some((m: any) => String(m.userId?._id || m.userId) === userId && m.role === 'author') ? 'author'
        : 'invited author',
    }));
  }

  async adminResolveUserByFemoId(value: string) {
    const femoId = Number(String(value || '').trim());
    if (!Number.isSafeInteger(femoId) || femoId <= 0) throw new BadRequestException('Enter a valid Femo ID');
    const user = await this.entities.db.collection('users').findOne(
      {$or: [{ femoId }, { femoId: String(femoId) }]},
      { projection: { _id: 1, femoId: 1, username: 1, email: 1, femoMail: 1, profile: 1, roles: 1 } },
    );
    if (!user) throw new NotFoundException('No user found for this Femo ID');
    return { _id: String(user._id), femoId: user.femoId, username: user.username, email: user.email, femoMail: user.femoMail, profile: user.profile || {}, roles: user.roles || [] };
  }

  async adminEntityDetails(id: string) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Creator space not found');
    const entity: any = await this.entities.findById(id)
      .populate('ownerId', 'username email femoMail femoId profile roles createdAt')
      .populate('members.userId', 'username email femoMail femoId profile roles createdAt')
      .populate('authorInvites.userId', 'username email femoMail femoId profile roles createdAt')
      .lean().exec();
    if (!entity) throw new NotFoundException('Creator space not found');
    return {
      ...entity,
      primaryAdmin: entity.ownerId || null,
      admins: (entity.members || []).filter((m: any) => ['owner','admin','moderator'].includes(m.role)),
      authors: (entity.members || []).filter((m: any) => m.role === 'author'),
      activeMembers: (entity.members || []).filter((m: any) => m.status === 'active').length,
      pendingMembers: (entity.members || []).filter((m: any) => m.status === 'pending').length,
    };
  }

  private async notifyCreatorSpaceAdmins(entity: any, admin: any, title: string, message: string, extraRecipients: string[] = []) {
    const ids = new Set<string>(extraRecipients);
    if (entity.ownerId) ids.add(String(entity.ownerId));
    for (const member of entity.members || []) {
      if (['owner','admin','moderator','author'].includes(member.role)) ids.add(String(member.userId));
    }
    const actorId = String(admin?.sub || admin?.id || admin?.userId || admin?.adminId || '');
    for (const recipientId of ids) {
      if (!Types.ObjectId.isValid(recipientId) || recipientId === actorId) continue;
      await this.creatorNotifications.create({
        recipientId: new Types.ObjectId(recipientId), creatorEntityId: entity._id,
        type: 'system', title, message, targetUrl: '/creator',
      });
      await this.notificationsService.createNotification({
        userId: recipientId, type: 'creator_space_admin_update', category: 'community',
        title, message, senderId: actorId || undefined, entityType: entity.type,
        entityId: String(entity._id), priority: 'high',
      });
    }
  }

  async adminUpdateEntity(id: string, body: any, admin: any) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Creator space not found');
    const entity: any = await this.entities.findById(id).exec();
    if (!entity) throw new NotFoundException('Creator space not found');
    const previousRecipients = [String(entity.ownerId), ...(entity.members||[]).filter((m:any)=>['owner','admin','moderator','author'].includes(m.role)).map((m:any)=>String(m.userId))];
    const allowed = ['name','bio','location','avatarUrl','coverUrl','visibility','description','categories','targetCountries'];
    const changed: string[] = [];
    for (const key of allowed) {
      if (body?.[key] === undefined) continue;
      let value = body[key];
      if (key === 'name') {
        value = String(value || '').trim().slice(0,80);
        if (value.length < 2) throw new BadRequestException('Name must be 2–80 characters');
      } else if (key === 'bio' || key === 'description') {
        value = String(value || '').trim();
        const max = key === 'bio' ? 100 : 750;
        if (value.split(/\\s+/).filter(Boolean).length > max) throw new BadRequestException(key + ' exceeds the allowed word limit');
      } else if (key === 'location') value = String(value || '').trim().slice(0,160);
      else if (key === 'avatarUrl' || key === 'coverUrl') {
        value = String(value || '').trim();
        if (value) { let parsed: URL; try { parsed = new URL(value); } catch { throw new BadRequestException(key + ' must be a valid HTTP or HTTPS image URL'); } if (!['http:','https:'].includes(parsed.protocol)) throw new BadRequestException(key + ' must be an HTTP or HTTPS image URL'); }
      } else if (key === 'visibility') {
        value = String(value);
        if (!['public','private','hidden'].includes(value)) throw new BadRequestException('Invalid visibility');
      } else if (key === 'categories' || key === 'targetCountries') {
        if (!Array.isArray(value)) throw new BadRequestException('Invalid ' + key);
        value = [...new Set(value.map((v:any)=>String(v).trim()).filter(Boolean))].slice(0,key==='categories'?20:300);
      }
      const before = JSON.stringify((entity as any)[key] ?? null);
      if (before !== JSON.stringify(value)) changed.push(key);
      (entity as any)[key] = value;
    }
    if (body?.ownerId !== undefined || body?.primaryAdminId !== undefined || body?.admins !== undefined || body?.authors !== undefined) {
      const ownerId = String(body.primaryAdminId || body.ownerId || entity.ownerId || '');
      if (!Types.ObjectId.isValid(ownerId)) throw new BadRequestException('A valid primary owner is required');
      const adminIds = Array.isArray(body.admins) ? body.admins.map((v:any)=>String(v.userId || v)).filter((v:string)=>Types.ObjectId.isValid(v)) : (entity.members||[]).filter((m:any)=>['admin','moderator'].includes(m.role)).map((m:any)=>String(m.userId));
      const authorIds = Array.isArray(body.authors) ? body.authors.map((v:any)=>String(v.userId || v)).filter((v:string)=>Types.ObjectId.isValid(v)) : (entity.members||[]).filter((m:any)=>m.role==='author').map((m:any)=>String(m.userId));
      const ids = [...new Set([ownerId,...adminIds,...authorIds])];
      const users = await this.entities.db.collection('users').find({_id:{$in:ids.map(v=>new Types.ObjectId(v))}}).project({_id:1}).toArray();
      const found = new Set(users.map((u:any)=>String(u._id)));
      if (ids.some(v=>!found.has(v))) throw new BadRequestException('One or more selected admins/authors do not exist');
      const previousOwner = String(entity.ownerId);
      const oldMembers = entity.members || [];
      const nextMembers: any[] = oldMembers.filter((m:any)=>!['owner','admin','moderator','author'].includes(m.role) && !ids.includes(String(m.userId))).map((m:any)=>({userId:m.userId,role:m.role,status:m.status,joinedAt:m.joinedAt}));
      if (previousOwner !== ownerId && !ids.includes(previousOwner)) nextMembers.push({userId:new Types.ObjectId(previousOwner),role:'member',status:'active',joinedAt:new Date()});
      for (const uid of ids) {
        const old = oldMembers.find((m:any)=>String(m.userId)===uid);
        const role = uid===ownerId ? 'owner' : adminIds.includes(uid) ? 'admin' : 'author';
        nextMembers.push({userId:new Types.ObjectId(uid),role,status:'active',joinedAt:old?.joinedAt || new Date()});
      }
      entity.ownerId = new Types.ObjectId(ownerId);
      entity.members = nextMembers;
      if (previousOwner !== ownerId) changed.push('primary owner');
      if (adminIds.length || authorIds.length) changed.push('admins/authors');
    }
    const requestCreatorBadge = body?.requestCreatorBadge === true;
    const oldCreatorBadge = !!entity.isCreatorCertified;
    const oldVipBadge = !!entity.isVip;
    if (body?.isCreatorCertified !== undefined) {
      entity.isCreatorCertified = !!body.isCreatorCertified;
      // Badge state is notified separately below.
    }
    if (body?.isVip !== undefined) {
      entity.isVip = !!body.isVip;
      // Every VIP grant, including an Admin grant, is valid for one calendar month.
      // Removing the badge clears its expiry; re-granting starts a fresh month.
      if (entity.isVip) {
        const expiresAt = new Date();
        expiresAt.setMonth(expiresAt.getMonth() + 1);
        entity.vipExpiresAt = expiresAt;
      } else {
        entity.vipExpiresAt = null;
      }
      // Badge state is notified separately below.
    }
    if (requestCreatorBadge) {
      entity.creatorBadgeRequested = true;
      // Request notification is sent separately below.
    }
    await entity.save();
    if (changed.length) {
      const actor = [admin?.firstName,admin?.lastName].filter(Boolean).join(' ') || 'FemoSpace Admin';
      const title = 'Creator space updated by Admin';
      const message = actor + ' updated ' + entity.type + ' "' + entity.name + '". Changed: ' + [...new Set(changed)].join(', ') + '.';
      await this.notifyCreatorSpaceAdmins(entity, admin, title, message, previousRecipients);
    }
    if (requestCreatorBadge) {
      const badgeMessage = 'FemoSpace Admin has invited the eligible owner, admins and authors to request Creator Certification for the ' + entity.type + ' "' + entity.name + '". Open Creator Studio and submit a Creator Badge request with the required details.';
      await this.notifyCreatorSpaceAdmins(entity, admin, 'Creator badge request is available', badgeMessage, previousRecipients);
    }
    if (oldCreatorBadge !== !!entity.isCreatorCertified) {
      await this.notifyCreatorSpaceAdmins(entity, admin, entity.isCreatorCertified ? 'Creator badge granted' : 'Creator badge removed', 'The Creator badge for the ' + entity.type + ' "' + entity.name + '" was ' + (entity.isCreatorCertified ? 'granted' : 'removed') + ' by FemoSpace Admin.', previousRecipients);
    }
    if (oldVipBadge !== !!entity.isVip) {
      await this.notifyCreatorSpaceAdmins(entity, admin, entity.isVip ? 'VIP badge granted' : 'VIP badge removed', 'The VIP badge for the ' + entity.type + ' "' + entity.name + '" was ' + (entity.isVip ? 'granted' : 'removed') + ' by FemoSpace Admin.', previousRecipients);
    }
    return {success:true, changed:[...new Set(changed)], entity:await this.adminEntityDetails(id)};
  }

  async adminSetEntityStatus(id: string, action: string, reason: string, admin: any, durationDays?: number, durationMonths?: number) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Creator space not found');
    if (!['block','suspend','restore','delete'].includes(action)) throw new BadRequestException('Unsupported creator-space action');
    const entity: any = await this.entities.findById(id).exec();
    if (!entity) throw new NotFoundException('Creator space not found');
    const now = new Date();
    if (action === 'delete') {
      const snapshot = entity.toObject();
      await this.notifyCreatorSpaceAdmins(snapshot, admin, 'Creator space permanently deleted', 'A FemoSpace Admin permanently deleted the ' + entity.type + ' "' + entity.name + '".');
      await this.entities.deleteOne({_id:entity._id}).exec();
      return { success:true, deleted:true };
    }
    if (action === 'restore') {
      entity.status = 'active';
      entity.restrictionType = null;
      entity.restrictionReason = '';
      entity.restrictionStartedAt = null;
      entity.restrictionExpiresAt = null;
    } else {
      entity.status = 'restricted';
      entity.restrictionType = action;
      entity.restrictionReason = String(reason || '').trim().slice(0, 1000);
      entity.restrictionStartedAt = now;
      if (action === 'block') {
        const days = Math.min(60, Math.max(1, Math.floor(Number(durationDays) || 1)));
        entity.restrictionExpiresAt = new Date(now.getTime() + days * 86400000);
      } else {
        const months = Math.min(60, Math.max(1, Math.floor(Number(durationMonths) || 1)));
        entity.restrictionExpiresAt = new Date(new Date(now).setMonth(now.getMonth() + months));
      }
    }
    entity.adminModerationHistory = [...(entity.adminModerationHistory || []), {
      action, reason: String(reason || '').trim().slice(0, 1000),
      adminId: String(admin?.sub || admin?.id || admin?.userId || admin?.adminId || ''),
      adminName: [admin?.firstName, admin?.lastName].filter(Boolean).join(' ') || 'FemoSpace Admin',
      createdAt: now,
    }];
    await entity.save();
    const durationText = action === 'block' ? ' for ' + Math.min(60,Math.max(1,Math.floor(Number(durationDays)||1))) + ' days' : action === 'suspend' ? ' for ' + Math.min(60,Math.max(1,Math.floor(Number(durationMonths)||1))) + ' months' : '';
    await this.notifyCreatorSpaceAdmins(entity, admin, 'Creator space ' + action, 'A FemoSpace Admin ' + action + 'ed the ' + entity.type + ' "' + entity.name + '"' + durationText + '. Reason: ' + (reason || 'Not provided'));
    return { success: true, entity: await this.adminEntityDetails(id) };
  }

}

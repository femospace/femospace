import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { NotificationsService } from '../notifications/notifications.service';
import { WalletService } from '../wallet/wallet.service';

const COLLECTION = 'ad_campaigns';
const STATUSES = ['pending_review','approved','rejected','paused','completed'];

@Injectable()
export class AdsService {
  constructor(@InjectConnection() private readonly connection: Connection, private readonly notifications: NotificationsService, private readonly wallet: WalletService) {}
  private get ads() { return this.connection.collection(COLLECTION); }
  private cleanText(value:any,max=160) { return String(value ?? '').trim().slice(0,max); }

  async submit(userId:string, body:any) {
    if (!Types.ObjectId.isValid(userId)) throw new ForbiddenException('A valid user session is required');
    const title=this.cleanText(body?.title,100), description=this.cleanText(body?.description,1000);
    const creativeUrl=this.cleanText(body?.creativeUrl,1000), destinationUrl=this.cleanText(body?.destinationUrl,1000);
    const objective=this.cleanText(body?.objective,30), currency=this.cleanText(body?.currency||'USD',3).toUpperCase();
    const dailyBudget=Number(body?.dailyBudget), totalBudget=Number(body?.totalBudget);
    if(title.length<3) throw new BadRequestException('Campaign title must be at least 3 characters');
    if(!['awareness','traffic','engagement','sales'].includes(objective)) throw new BadRequestException('Choose a valid campaign objective');
    for(const [label,value] of [['Creative URL',creativeUrl],['Destination URL',destinationUrl]] as const) {
      let parsed:URL; try { parsed=new URL(value); } catch { throw new BadRequestException(label+' must be a valid URL'); }
      if(!['https:','http:'].includes(parsed.protocol)) throw new BadRequestException(label+' must use HTTP or HTTPS');
    }
    if(!Number.isFinite(dailyBudget)||!Number.isFinite(totalBudget)||dailyBudget<1||totalBudget<dailyBudget||totalBudget>1000000) throw new BadRequestException('Set a valid daily and total budget (total must be at least the daily budget)');
    if(currency !== 'USD') throw new BadRequestException('Wallet-funded advertising currently supports USD only. Other currencies will be enabled with the payment gateway integration.');
    const now=new Date();
    const doc={ownerId:new Types.ObjectId(userId),title,description,creativeUrl,destinationUrl,objective,dailyBudget,totalBudget,currency,status:'pending_review',reviewReason:'',reviewedAt:null,reviewedBy:null,createdAt:now,updatedAt:now,submittedAt:now,spend:0,impressions:0,clicks:0};
    const result=await this.ads.insertOne(doc);
    let walletCharged = false;
    try {
      await this.wallet.chargeAdvertisingBudget(userId,totalBudget,String(result.insertedId));
      walletCharged = true;
      const updated = await this.ads.updateOne({_id:result.insertedId},{$set:{paymentStatus:'paid',paidAmount:totalBudget,paidAt:new Date(),updatedAt:new Date()}});
      if (!updated.matchedCount) throw new BadRequestException('Campaign was created but its payment state could not be saved');
      return {...doc,_id:result.insertedId,paymentStatus:'paid',paidAmount:totalBudget};
    } catch (error) {
      if (walletCharged) {
        try { await this.wallet.refundAdvertisingBudget(userId,String(result.insertedId),totalBudget); }
        catch (refundError) { console.error('Critical: advertising payment rollback failed', refundError); }
      }
      await this.ads.deleteOne({_id:result.insertedId});
      throw error;
    }
  }

  async mine(userId:string) {
    if(!Types.ObjectId.isValid(userId)) throw new ForbiddenException();
    return this.ads.find({ownerId:new Types.ObjectId(userId)}).sort({createdAt:-1}).limit(100).toArray();
  }

  async listAdmin(status?:string) {
    const filter:any={}; if(status && status!=='all') { if(!STATUSES.includes(status)) throw new BadRequestException('Invalid ad status'); filter.status=status; }
    const rows:any[]=await this.ads.find(filter).sort({createdAt:-1}).limit(300).toArray();
    const ids=rows.map(x=>x.ownerId).filter((x:any)=>x && Types.ObjectId.isValid(String(x)));
    const users=ids.length?await this.connection.collection('users').find({_id:{$in:ids}}).project({username:1,email:1,femoMail:1,femoId:1,profile:1}).toArray():[];
    const map=new Map(users.map((u:any)=>[String(u._id),u]));
    return rows.map(row=>({...row,owner:map.get(String(row.ownerId))||null}));
  }

  async review(id:string, action:string, reason:string, admin:any) {
    if(!Types.ObjectId.isValid(id)) throw new NotFoundException('Ad campaign not found');
    if(!['approve','reject','pause','resume'].includes(action)) throw new BadRequestException('Invalid moderation action');
    if(action==='reject'&&!reason.trim()) throw new BadRequestException('A reason is required when rejecting an ad');
    const current:any=await this.ads.findOne({_id:new Types.ObjectId(id)});
    if(!current) throw new NotFoundException('Ad campaign not found');
    const next=action==='approve'?'approved':action==='reject'?'rejected':action==='pause'?'paused':'approved';
    if(action==='approve' && !['pending_review','rejected'].includes(current.status)) throw new BadRequestException('Only pending or rejected campaigns can be approved');
    if(action==='reject' && !['pending_review','approved'].includes(current.status)) throw new BadRequestException('This campaign cannot be rejected in its current state');
    if(action==='pause' && current.status!=='approved') throw new BadRequestException('Only approved campaigns can be paused');
    if(action==='resume' && current.status!=='paused') throw new BadRequestException('Only paused campaigns can be resumed');
    const now=new Date();
    const staffId=admin?.sub||admin?.id||admin?.userId||null;
    const ownerId=String(current.ownerId);
    const result:any=await this.ads.findOneAndUpdate({_id:current._id},{$set:{status:next,reviewReason:action==='reject'?reason.trim().slice(0,1000):'',reviewedAt:now,reviewedBy:staffId,updatedAt:now}},{returnDocument:'after'});
    if (action === 'reject' && current.paymentStatus === 'paid' && Number(current.paidAmount) > 0) {
      await this.wallet.refundAdvertisingBudget(ownerId, String(current._id), Number(current.paidAmount));
      await this.ads.updateOne({_id:current._id},{$set:{paymentStatus:'refunded',refundedAt:new Date(),updatedAt:new Date()}});
    }
    await this.notifications.createNotification({userId:ownerId,type:'ad_campaign_'+next,category:'business',title:action==='approve'?'Ad campaign approved':action==='reject'?'Ad campaign rejected':action==='pause'?'Ad campaign paused':'Ad campaign resumed',message:action==='approve'?'Your campaign has been approved. It is eligible for delivery once ad placements are enabled.':action==='reject'?'Your campaign was not approved. Reason: '+reason.trim():action==='pause'?'Your campaign has been paused by FemoSpace moderation.':'Your campaign has been resumed.',entityType:'ad_campaign',entityId:id,priority:'high'});
    return result?.value||result;
  }
}

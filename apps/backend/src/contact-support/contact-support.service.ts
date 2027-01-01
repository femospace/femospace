import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Model, Types } from 'mongoose';
import { randomBytes } from 'crypto';
import { ContactSupportRequest, ContactSupportRequestDocument } from './contact-support.schema';
import { User, UserDocument } from '../users/schemas/user.schema';
import { CONTACT_SUPPORT_CATEGORIES, isValidContactSupportCategory, countContactSupportWords } from './contact-support.categories';

@Injectable()
export class ContactSupportService {
  constructor(
    @InjectModel(ContactSupportRequest.name) private readonly requests: Model<ContactSupportRequestDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    private readonly config: ConfigService,
  ) {}

  private async sendBrandedEmail(to: string, subject: string, inner: string): Promise<boolean> {
    const apiKey = this.config.get<string>('RESEND_API_KEY');
    const from = this.config.get<string>('RESEND_FROM_EMAIL') || 'FemoSpace <support@femospace.space>';
    if (!apiKey) { console.error('[ContactSupport] RESEND_API_KEY is not configured; email was not sent.'); return false; }
    const html = `<!doctype html><html><body style="margin:0;background:#f3f6fb;font-family:Arial,sans-serif;color:#172033"><div style="max-width:620px;margin:32px auto;background:#fff;border-radius:18px;overflow:hidden;border:1px solid #e5eaf2"><div style="padding:28px 32px;background:linear-gradient(120deg,#102b62,#1768d5);color:#fff"><div style="font-size:25px;font-weight:800;letter-spacing:.3px">FemoSpace</div><div style="opacity:.85;margin-top:6px">A platform by SS Corporate Inc.</div></div><div style="padding:32px">${inner}<p style="color:#64748b;font-size:13px;line-height:1.7;margin-top:30px">Thank you,<br><strong>FemoSpace Team</strong><br><a href="https://femospace.space" style="color:#1768d5">femospace.space</a></p></div></div></body></html>`;
    try {
      const response = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to: [to], subject, html }) });
      if (!response.ok) console.error('[ContactSupport] Resend rejected email:', response.status, await response.text());
      return response.ok;
    } catch (error) { console.error('[ContactSupport] Email delivery failed:', error); return false; }
  }

  private emailContent(title: string, referenceId: string, category: string, body: string) {
    return `<h1 style="font-size:23px;margin:0 0 14px">${title}</h1><p style="line-height:1.7;color:#475569">${body}</p><div style="background:#f5f8ff;border:1px solid #e3ebfb;border-radius:12px;padding:18px;margin:22px 0"><div style="font-size:12px;color:#64748b;text-transform:uppercase;letter-spacing:1px">Request reference</div><div style="font-size:20px;font-weight:800;color:#1457b8;margin:6px 0 14px">${referenceId}</div><div style="font-size:13px;color:#64748b">Request category</div><strong>${category}</strong></div>`;
  }

  async submit(input: any, user?: any) {
    const name = String(user ? (user.profile?.firstName ? [user.profile.firstName, user.profile.lastName].filter(Boolean).join(' ') : user.username) : input?.name || '').trim().slice(0,120);
    const email = String(user?.email || input?.email || '').trim().toLowerCase();
    const message = String(input?.message || '').trim();
    const category = String(input?.category || '');
    const subcategory = String(input?.subcategory || '');
    if (!name) throw new BadRequestException('Name is required');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('A valid email address is required');
    if (!isValidContactSupportCategory(category, subcategory)) throw new BadRequestException('Select a valid request category and subcategory');
    const words = countContactSupportWords(message);
    if (!words || words > 1500) throw new BadRequestException('Message must contain 1 to 1500 words');
    const referenceId = `FS-${Date.now().toString(36).toUpperCase()}-${randomBytes(3).toString('hex').toUpperCase()}`;
    const row = await this.requests.create({
      referenceId, name, email, femoId: user?.femoId ? String(user.femoId) : String(input?.femoId || '').trim().slice(0,60),
      femoMail: user?.femoMail || String(input?.femoMail || '').trim().slice(0,120),
      category, subcategory, message, userId: user?._id && Types.ObjectId.isValid(String(user._id)) ? user._id : null,
      status: 'new', replies: [], acknowledgementEmailSent: false, lastReplyEmailSent: false,
    });
    const sent = await this.sendBrandedEmail(email, `We received your FemoSpace support request · ${referenceId}`,
      this.emailContent('We’ve received your request', referenceId, `${category} / ${subcategory}`,
      `Hello ${name.replace(/[<>]/g, '')}, thank you for contacting FemoSpace. Your request has been safely received. Our team aims to review it within 5 working days. We’ll email you when our team responds. Please keep your reference ID for future correspondence.`));
    if (sent) await this.requests.updateOne({ _id: row._id }, { $set: { acknowledgementEmailSent: true } });
    return { success: true, referenceId, status: row.status, acknowledgementEmailSent: sent, message: 'Your support request has been received.' };
  }

  async list(status?: string) {
    const filter: any = {};
    if (status && ['new','accepted','in_progress','answered','resolved'].includes(status)) filter.status = status;
    return this.requests.find(filter).populate({ path: 'userId', select: 'username email femoMail femoId profile.firstName profile.lastName profile.avatarUrl' }).sort({ createdAt: -1 }).limit(500).lean().exec();
  }

  async get(id: string) {
    const row = await this.requests.findOne({ $or: [{ _id: Types.ObjectId.isValid(id) ? new Types.ObjectId(id) : null }, { referenceId: id }] }).populate({ path: 'userId', select: 'username email femoMail femoId profile.firstName profile.lastName profile.avatarUrl' }).lean().exec();
    if (!row) throw new NotFoundException('Support request not found');
    return row;
  }

  async accept(id: string, admin: any) {
    const adminId = String(admin?.adminId || admin?.userId || admin?.sub || admin?.id || '');
    const adminName = String(admin?.name || [admin?.firstName, admin?.lastName].filter(Boolean).join(' ') || admin?.username || admin?.email || 'FemoSpace Support').slice(0,120);
    const row = await this.requests.findOneAndUpdate(
      { _id: id, status: { $in: ['new','accepted','in_progress'] } },
      { $set: { status: 'accepted', assignedAdminId: Types.ObjectId.isValid(adminId) ? new Types.ObjectId(adminId) : null, assignedAdminName: adminName, acceptedAt: new Date() } },
      { new: true },
    ).lean().exec();
    if (!row) throw new NotFoundException('Support request not found or already resolved');
    return row;
  }

  async reply(id: string, message: string, admin: any) {
    const content = String(message || '').trim();
    if (!content || content.length > 12000) throw new BadRequestException('Reply must contain 1 to 12000 characters');
    const row = await this.requests.findById(id).exec();
    if (!row) throw new NotFoundException('Support request not found');
    const adminId = String(admin?.userId || admin?.sub || admin?.id || '');
    const adminName = String(admin?.name || admin?.username || admin?.email || 'FemoSpace Support').slice(0,120);
    row.replies.push({ senderType: 'admin', senderName: adminName, senderId: adminId, message: content, createdAt: new Date() } as any);
    row.status = 'answered'; row.lastRepliedAt = new Date();
    await row.save();
    const sent = await this.sendBrandedEmail(row.email, `FemoSpace Support has replied · ${row.referenceId}`,
      this.emailContent('An update from FemoSpace Support', row.referenceId, `${row.category} / ${row.subcategory}`,
      `Hello ${row.name.replace(/[<>]/g, '')}, our Support Team has reviewed your request and sent you this response:`)+`<div style="white-space:pre-wrap;line-height:1.8;background:#f8fafc;border-left:4px solid #1768d5;padding:18px;border-radius:8px">${content.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}</div><p style="color:#64748b;font-size:13px">Reply to this email is not monitored. Please use Contact Us in FemoSpace for further assistance.</p>`);
    row.lastReplyEmailSent = sent; await row.save();
    return { success: true, request: row.toObject(), emailSent: sent };
  }

  async setStatus(id: string, status: string) {
    if (!['in_progress','resolved'].includes(status)) throw new BadRequestException('Unsupported status');
    const row = await this.requests.findByIdAndUpdate(id, { $set: { status } }, { new: true }).lean().exec();
    if (!row) throw new NotFoundException('Support request not found');
    return row;
  }
}

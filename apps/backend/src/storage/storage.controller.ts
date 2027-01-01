import { BadRequestException, Controller, Post, UseInterceptors, UploadedFile, UseGuards, Get, Param, Res, Req, Body, NotFoundException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage, memoryStorage } from 'multer';
import { randomBytes } from 'crypto';
import { extname } from 'path';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Response } from 'express';
import { PaymentProof, PaymentProofDocument } from './schemas/payment-proof.schema';

const MIME_EXTENSIONS: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'audio/mpeg': '.mp3',
    'audio/mp4': '.m4a',
    'application/pdf': '.pdf',
};

@Controller('upload')
export class StorageController {
    constructor(
        @InjectModel(PaymentProof.name) private readonly paymentProofModel: Model<PaymentProofDocument>,
    ) {}

    @Post('payment-proof')
    @UseGuards(JwtAuthGuard)
    @UseInterceptors(FileInterceptor('file', {
        storage: memoryStorage(),
        limits: { fileSize: 5 * 1024 * 1024, files: 1 },
        fileFilter: (_req: any, file: any, cb: any) => {
            const allowed = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
            const extensions: Record<string, string> = {
                'image/jpeg': '.jpg',
                'image/png': '.png',
                'image/webp': '.webp',
                'application/pdf': '.pdf',
            };
            if (!extensions[file.mimetype] || extname(file.originalname).toLowerCase() !== extensions[file.mimetype]) {
                return cb(new BadRequestException('Payment proof must be a valid JPG, PNG, WebP or PDF file.'), false);
            }
            cb(null, true);
        },
    }))
    async uploadPaymentProof(@UploadedFile() file: any, @Req() req: any, @Body('purpose') purpose = 'wallet') {
        if (!file?.buffer) throw new BadRequestException('A payment proof file is required.');
        if (!['vip', 'wallet'].includes(purpose)) throw new BadRequestException('Invalid payment proof purpose.');
        const accessToken = randomBytes(32).toString('hex');
        const proof = await this.paymentProofModel.create({
            userId: req.user.userId,
            accessToken,
            purpose,
            originalName: file.originalname,
            mimeType: file.mimetype,
            size: file.size,
            data: file.buffer,
        });
        let apiUrl = process.env.BACKEND_URL || 'https://femospace.onrender.com';
        while (apiUrl.endsWith('/')) apiUrl = apiUrl.slice(0, -1);
        const proofUrl = `${apiUrl}/upload/payment-proof/${accessToken}`;
        return {
            // Return the token separately as a stable fallback for clients that
            // receive the response through an envelope or proxy that drops URL fields.
            url: proofUrl,
            proofUrl,
            fileUrl: proofUrl,
            path: `/upload/payment-proof/${accessToken}`,
            accessToken,
            proofId: String(proof._id),
            originalName: proof.originalName,
            mimetype: proof.mimeType,
            size: proof.size,
        };
    }

    // The 256-bit access token makes this URL an unguessable, shareable receipt link.
    // Receipt bytes live in MongoDB rather than Render's ephemeral filesystem.
    @Get('payment-proof/:token')
    async getPaymentProof(@Param('token') token: string, @Res() res: Response) {
        if (!/^[a-f0-9]{64}$/.test(token)) throw new NotFoundException('Payment proof not found.');
        const proof = await this.paymentProofModel.findOne({ accessToken: token }).select('+data').lean().exec();
        if (!proof) throw new NotFoundException('Payment proof not found.');
        // Lean Mongoose queries can expose BSON Binary rather than a Node Buffer.
        // Convert explicitly so Express always streams the original PDF/image bytes,
        // never a JSON/BSON representation or an HTML fallback.
        const stored: any = proof.data;
        let fileBuffer: Buffer;
        if (Buffer.isBuffer(stored)) {
            fileBuffer = stored;
        } else if (stored && typeof stored.value === 'function') {
            fileBuffer = Buffer.from(stored.value(true));
        } else if (stored && stored.buffer) {
            const raw = stored.buffer as Uint8Array;
            const length = Number.isFinite(stored.position) ? stored.position : raw.byteLength;
            fileBuffer = Buffer.from(raw.buffer, raw.byteOffset, Math.min(length, raw.byteLength));
        } else {
            fileBuffer = Buffer.from(stored);
        }
        if (!fileBuffer.length || fileBuffer.length !== proof.size) {
            throw new NotFoundException('Payment proof data is unavailable.');
        }
        const mimeType = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(proof.mimeType)
            ? proof.mimeType
            : 'application/octet-stream';
        const safeName = String(proof.originalName).replace(/["\\\\\\r\\n]/g, '');
        res.status(200);
        res.setHeader('Content-Type', mimeType);
        res.setHeader('Content-Length', String(fileBuffer.length));
        res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
        res.setHeader('Cache-Control', 'private, no-store, max-age=0');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        return res.end(fileBuffer);
    }

    @Post('file')
    @UseGuards(JwtAuthGuard)
    @UseInterceptors(FileInterceptor('file', {
        limits: { fileSize: 25 * 1024 * 1024, files: 1 },
        fileFilter: (_req: any, file: any, cb: any) => {
            const expectedExtension = MIME_EXTENSIONS[file.mimetype];
            const suppliedExtension = extname(file.originalname).toLowerCase();
            if (!expectedExtension || suppliedExtension !== expectedExtension) {
                return cb(new BadRequestException('Unsupported file type or extension mismatch'), false);
            }
            cb(null, true);
        },
        storage: diskStorage({
            destination: './uploads',
            filename: (_req: any, file: any, cb: any) => {
                const extension = MIME_EXTENSIONS[file.mimetype];
                cb(null, `${randomBytes(16).toString('hex')}${extension}`);
            },
        }),
    }))
    uploadFile(@UploadedFile() file: any) {
        if (!file) throw new BadRequestException('A valid file is required');
        const apiUrl = process.env.BACKEND_URL || 'https://femospace.onrender.com';
        return {
            url: `${apiUrl}/uploads/${file.filename}`,
            originalName: file.originalname,
            mimetype: file.mimetype,
            size: file.size,
        };
    }

    @Get(':filename')
    seeUploadedFile(@Param('filename') filename: string, @Res() res: Response) {
        if (!/^[a-f0-9]{32}\\.(jpg|png|webp|gif|mp4|webm|mp3|m4a|pdf)$/.test(filename)) {
            throw new BadRequestException('Invalid file name');
        }
        return res.sendFile(filename, { root: './uploads' });
    }
}

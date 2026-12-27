import { BadRequestException, Controller, Post, UseInterceptors, UploadedFile, UseGuards, Get, Param, Res } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import { extname } from 'path';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Response } from 'express';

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

    @Post('payment-proof')
    @UseGuards(JwtAuthGuard)
    @UseInterceptors(FileInterceptor('file', {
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
        storage: diskStorage({
            destination: (_req: any, _file: any, cb: any) => {
                const destination = './uploads/payment-proofs';
                fs.mkdirSync(destination, { recursive: true });
                cb(null, destination);
            },
            filename: (_req: any, file: any, cb: any) => {
                const extension = MIME_EXTENSIONS[file.mimetype];
                cb(null, `${randomBytes(16).toString('hex')}${extension}`);
            },
        }),
    }))
    uploadPaymentProof(@UploadedFile() file: any) {
        if (!file) throw new BadRequestException('A payment proof file is required.');
        const apiUrl = (process.env.BACKEND_URL || 'https://femospace.onrender.com').replace(/\\/$/, '');
        return {
            url: `${apiUrl}/uploads/payment-proofs/${file.filename}`,
            originalName: file.originalname,
            mimetype: file.mimetype,
            size: file.size,
        };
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
        if (!/^[a-f0-9]{32}\.(jpg|png|webp|gif|mp4|webm|mp3|m4a|pdf)$/.test(filename)) {
            throw new BadRequestException('Invalid file name');
        }
        return res.sendFile(filename, { root: './uploads' });
    }
}

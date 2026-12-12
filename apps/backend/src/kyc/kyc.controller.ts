import { Controller, Get, Post, Body, UseGuards, Request, Param, Put, UploadedFile, UseInterceptors, Res } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { Response } from 'express';
import { KycService } from './kyc.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { SubmitLevel1Dto } from './dto/kyc.dto';
import { KYCDocumentType } from './schemas/kyc-document.schema';
import { KYCStatus } from './schemas/kyc-profile.schema';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';

@Controller('kyc')
@UseGuards(JwtAuthGuard)
export class KycController {
    constructor(private readonly kycService: KycService) { }

    @Get('profile')
    getProfile(@Request() req: any) {
        return this.kycService.getProfile(req.user.userId);
    }

    @Post('level1')
    submitLevel1(@Request() req: any, @Body() dto: SubmitLevel1Dto) {
        return this.kycService.submitLevel1(req.user.userId, dto);
    }

    @Post('document/:type')
    @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } }))
    uploadDocument(@Request() req: any, @Param('type') type: KYCDocumentType, @UploadedFile() file: Express.Multer.File) {
        return this.kycService.uploadDocument(req.user.userId, type, file);
    }

    @Get('admin/document/:id')
    @UseGuards(RolesGuard)
    @Roles('admin')
    async getAdminDocument(@Param('id') id: string, @Res() res: Response) {
        const file = await this.kycService.getAdminDocument(id);
        res.setHeader('Content-Type', file.mimeType);
        res.setHeader('Content-Disposition', 'inline; filename="' + file.fileName.replace(/[\\"\\r\\n]/g, '_') + '"');
        res.setHeader('Cache-Control', 'private, no-store');
        return res.send(file.buffer);
    }

    // Admin Endpoints
    @Get('admin/pending')
    @UseGuards(RolesGuard)
    @Roles('admin')
    getPendingReviews(@Request() req: any) {
        return this.kycService.getPendingReviews();
    }

    @Put('admin/review/:userId')
    @UseGuards(RolesGuard)
    @Roles('admin')
    reviewProfile(
        @Request() req: any,
        @Param('userId') userId: string,
        @Body() body: { status: KYCStatus, reason?: string }
    ) {
        return this.kycService.adminReview(userId, req.user.userId, body.status, body.reason);
    }
}

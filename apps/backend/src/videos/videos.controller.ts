import { Controller, Get, Post, Patch, Delete, Body, Param, Query, UseGuards, Request, UploadedFile, UseInterceptors, Res, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { VideosService } from './videos.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CreateVideoDto, UpdateVideoDto, VideoQueryDto } from './dto/video.dto';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { createHmac, timingSafeEqual } from 'crypto';
import { Video, VideoDocument } from './schemas/video.schema';
import { CreatorEntity, CreatorEntityDocument } from '../creator-studio/schemas/creator-entity.schema';
import { Post as FeedPost, PostDocument } from '../posts/schemas/post.schema';
import { Connection } from 'mongoose';
import { GridFSBucket, ObjectId } from 'mongodb';
import { Response } from 'express';
import { Readable } from 'stream';

@ApiTags('Videos Hub')
@ApiBearerAuth()
@Controller('videos')
export class VideosController {
    constructor(
        private readonly videosService: VideosService,
        @InjectConnection() private readonly connection: Connection,
        @InjectModel(Video.name) private readonly videoModel: Model<VideoDocument>,
        @InjectModel(FeedPost.name) private readonly postModel: Model<PostDocument>,
        @InjectModel(CreatorEntity.name) private readonly creatorEntityModel: Model<CreatorEntityDocument>,
    ) { }

    private userId(req: any): string {
        return req.user?.userId || req.user?.id || req.user?.sub;
    }

    private async assertMediaFileOwner(url: string | undefined, userId: string) {
        if (!url || typeof url !== 'string') return;
        const match = url.match(/\/videos\/files\/([a-f0-9]{24})/i);
        if (!match?.[1]) return;
        const [file] = await this.bucket.find({ _id: new ObjectId(match[1]) }).toArray();
        if (!file || String(file.metadata?.ownerId) !== userId) throw new ForbiddenException('You can only attach media files that you uploaded.');
    }
    private verifyMediaAccess(fileId: string, access?: string) {
        const secret = process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET;
        if (!secret || !access) return false;
        const [expiresText, supplied] = access.split('.');
        const expires = Number(expiresText);
        if (!Number.isSafeInteger(expires) || expires < Math.floor(Date.now() / 1000) || !/^[a-f0-9]{64}$/i.test(supplied || '')) return false;
        const expected = createHmac('sha256', secret).update(fileId + '.' + expires).digest('hex');
        const a = Buffer.from(expected); const b = Buffer.from(supplied);
        return a.length === b.length && timingSafeEqual(a, b);
    }
    private get bucket() {
        if (!this.connection.db) throw new Error('Database connection is not ready');
        return new GridFSBucket(this.connection.db, { bucketName: 'videoFiles' });
    }

    @UseGuards(JwtAuthGuard)
    @Post('upload')
    @UseInterceptors(FileInterceptor('file', {
        storage: memoryStorage(),
        limits: { fileSize: 100 * 1024 * 1024, files: 1 },
        fileFilter: (_req, file, cb) => {
            const mimeType = String(file.mimetype || '').split(';')[0].trim().toLowerCase();
            const originalName = String(file.originalname || '').trim().toLowerCase();
            const extension = originalName.includes('.') ? originalName.split('.').pop() || '' : '';
            const videoExtensions = new Set(['mp4', 'webm', 'mov', 'm4v', 'mkv', 'ogv', '3gp']);
            const imageExtensions = new Set(['jpg', 'jpeg', 'png', 'webp']);
            const imageMimeTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
            // MediaRecorder implementations differ: some Android browsers label WebM/MKV
            // blobs as application/octet-stream or vendor MIME types. Trust a known media
            // extension OR an explicit video MIME type, not an exact MIME/extension pair.
            const isVideo = videoExtensions.has(extension) || mimeType.startsWith('video/');
            const isImage = imageMimeTypes.has(mimeType) || imageExtensions.has(extension);
            if (!isVideo && !isImage) {
                console.warn('[videos/upload] Rejected media file', { mimeType, originalName, extension });
                return cb(new BadRequestException('Unsupported video or thumbnail format. Detected: ' + (mimeType || 'unknown MIME type') + ', .' + (extension || 'no extension') + '. Use MP4, WebM, MOV, JPEG, PNG or WebP.'), false);
            }
            cb(null, true);
        },
    }))
    async uploadVideoFile(@Request() req: any, @UploadedFile() file: Express.Multer.File) {
        if (!file) throw new BadRequestException('Select a valid video or thumbnail file');
        const ownerId = this.userId(req);
        const stream = this.bucket.openUploadStream(file.originalname, {
            metadata: {
                ownerId,
                contentType: (() => {
                    const mime = String(file.mimetype || '').split(';')[0].trim().toLowerCase();
                    const ext = String(file.originalname || '').split('.').pop()?.toLowerCase();
                    if (mime.startsWith('image/')) return mime;
                    if (mime.startsWith('video/') && mime !== 'video/x-matroska') return mime;
                    if (ext === 'webm' || ext === 'mkv') return 'video/webm';
                    if (ext === 'mov') return 'video/quicktime';
                    if (ext === 'mp4' || ext === 'm4v' || ext === '3gp') return 'video/mp4';
                    if (ext === 'ogv') return 'video/ogg';
                    return mime;
                })(),
            },
        });
        await new Promise<void>((resolve, reject) => {
            Readable.from(file.buffer).pipe(stream).on('finish', resolve).on('error', reject);
        });
        const baseUrl = (process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_BACKEND_URL || 'https://femospace.onrender.com').replace(/\/$/, '');
        // Keep creator profile/cover uploads readable when the file is referenced by an entity.
        // A long-lived signed URL also lets owners preview images on private/hidden spaces.
        const fileId = stream.id.toString();
        const expires = Math.floor(Date.now() / 1000) + 10 * 365 * 24 * 60 * 60;
        const secret = process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET;
        const access = secret ? `${expires}.${createHmac('sha256', secret).update(fileId + '.' + expires).digest('hex')}` : '';
        return { url: `${baseUrl}/videos/files/${fileId}${access ? '?access=' + access : ''}`, fileName: file.originalname, size: file.size, mimetype: file.mimetype };
    }

    @Get('files/:id')
    async streamVideoFile(@Param('id') id: string, @Request() req: any, @Res() res: Response) {
        if (!ObjectId.isValid(id)) throw new NotFoundException('Media not found');
        const objectId = new ObjectId(id);
        const [file] = await this.bucket.find({ _id: objectId }).toArray();
        if (!file) throw new NotFoundException('Media not found');
        const relatedVideos = await this.videoModel.find({ $or: [{ url: { $regex: id } }, { thumbnailUrl: { $regex: id } }] }).select('visibility').lean().exec();
        const relatedPosts = await this.postModel.find({ 'media.url': { $regex: id }, status: 'published' }).select('visibility').lean().exec();
        const relatedCreatorEntities = await this.creatorEntityModel.find({ $or: [{ avatarUrl: { $regex: id } }, { coverUrl: { $regex: id } }] }).select('visibility status').lean().exec();
        if (!relatedVideos.length && !relatedPosts.length && !relatedCreatorEntities.length) throw new NotFoundException('Media not found');
        const isPublic = relatedVideos.some((item: any) => item.visibility !== 'private') || relatedPosts.some((item: any) => item.visibility === 'public') || relatedCreatorEntities.some((item: any) => item.visibility === 'public' && item.status === 'active');
        if (!isPublic && !this.verifyMediaAccess(id, req.query?.access)) throw new NotFoundException('Media not found');
        const range = req.headers.range as string | undefined;
        const contentType = file.metadata?.contentType || 'application/octet-stream';
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', isPublic ? 'public, max-age=86400' : 'private, max-age=1800');
        res.setHeader('Content-Disposition', 'inline');
        if (range) {
            const match = /^bytes=(\d*)-(\d*)$/.exec(range);
            if (!match) { res.status(416).end(); return; }
            const start = match[1] ? Number(match[1]) : 0;
            const end = match[2] ? Math.min(Number(match[2]), file.length - 1) : file.length - 1;
            if (start > end || start >= file.length) { res.status(416).setHeader('Content-Range', `bytes */${file.length}`).end(); return; }
            res.status(206);
            res.setHeader('Content-Range', `bytes ${start}-${end}/${file.length}`);
            res.setHeader('Content-Length', end - start + 1);
            this.bucket.openDownloadStream(objectId, { start, end: end + 1 }).pipe(res);
            return;
        }
        res.setHeader('Content-Length', file.length);
        this.bucket.openDownloadStream(objectId).pipe(res);
    }

    @UseGuards(JwtAuthGuard)
    @Throttle({ default: { limit: 60, ttl: 60000 } })
    @Get('saved')
    @ApiOperation({ summary: 'Get videos and reels saved by the authenticated user' })
    async getSavedVideos(@Request() req: any, @Query() query: VideoQueryDto) {
        return this.videosService.findAll(this.userId(req), { ...query, savedOnly: 'true' });
    }

    @UseGuards(JwtAuthGuard)
    @Get('reels')
    @ApiOperation({ summary: 'Get short-form Reels' })
    async getReels(@Request() req: any, @Query() query: VideoQueryDto) {
        return this.videosService.findAll(this.userId(req), { ...query, type: 'reel' });
    }

    @UseGuards(JwtAuthGuard)
    @Get('live')
    @ApiOperation({ summary: 'Get active Live Streams' })
    async getLives(@Request() req: any, @Query() query: VideoQueryDto) {
        return this.videosService.findAll(this.userId(req), { ...query, type: 'live' });
    }

    @UseGuards(JwtAuthGuard)
    @Get()
    @ApiOperation({ summary: 'Get long-form Videos' })
    async getVideos(@Request() req: any, @Query() query: VideoQueryDto) {
        return this.videosService.findAll(this.userId(req), query);
    }

    @UseGuards(JwtAuthGuard)
    @Post()
    @ApiOperation({ summary: 'Create a new video/reel record' })
    async create(@Request() req: any, @Body() data: CreateVideoDto) {
        await this.assertMediaFileOwner(data.url, this.userId(req));
        await this.assertMediaFileOwner(data.thumbnailUrl, this.userId(req));
        return this.videosService.create(this.userId(req), data);
    }

    @UseGuards(JwtAuthGuard)
    @Post('live/start')
    @ApiOperation({ summary: 'Create a LiveKit room and broadcaster token' })
    async startLive(@Request() req: any, @Body() data: any) {
        return this.videosService.startLive(this.userId(req), data);
    }

    @UseGuards(JwtAuthGuard)
    @Post('live/:id/token')
    @ApiOperation({ summary: 'Get a scoped LiveKit token for a live viewer' })
    async getLiveToken(@Param('id') id: string, @Request() req: any) {
        return this.videosService.getLiveToken(id, this.userId(req));
    }

    @UseGuards(JwtAuthGuard)
    @Get('live/:id/metrics')
    async getLiveMetrics(@Param('id') id: string, @Request() req: any) {
        return this.videosService.refreshLiveMetrics(id, this.userId(req));
    }

    @UseGuards(JwtAuthGuard)
    @Post('live/:id/recording')
    @ApiOperation({ summary: 'Save the completed live broadcast as a video' })
    async saveLiveRecording(@Param('id') id: string, @Request() req: any, @Body() data: { url: string; duration?: number }) {
        await this.assertMediaFileOwner(data?.url, this.userId(req));
        return this.videosService.saveLiveRecording(id, this.userId(req), data);
    }

    @UseGuards(JwtAuthGuard)
    @Post('live/:id/end')
    @ApiOperation({ summary: 'End an owned LiveKit broadcast' })
    async endLive(@Param('id') id: string, @Request() req: any) {
        return this.videosService.endLive(id, this.userId(req));
    }

    @UseGuards(JwtAuthGuard)
    @Get(':id/comments')
    async getComments(@Param('id') id: string, @Request() req: any) {
        return this.videosService.getVideoComments(id, this.userId(req));
    }

    @UseGuards(JwtAuthGuard)
    @Post(':id/comments')
    async addComment(@Param('id') id: string, @Request() req: any, @Body('content') content: string, @Body('parentId') parentId?: string) {
        return this.videosService.addVideoComment(id, this.userId(req), content, parentId);
    }

    @UseGuards(JwtAuthGuard)
    @Post(':id/share')
    async share(@Param('id') id: string, @Request() req: any) {
        return this.videosService.shareVideo(id, this.userId(req));
    }

    @UseGuards(JwtAuthGuard)
    @Post(':id/like')
    async like(@Param('id') id: string, @Request() req: any) {
        return this.videosService.like(id, this.userId(req));
    }

    @UseGuards(JwtAuthGuard)
    @Post(':id/save')
    async save(@Param('id') id: string, @Request() req: any) {
        return this.videosService.save(id, this.userId(req));
    }

    @UseGuards(JwtAuthGuard)
    @Post(':id/view')
    async view(@Param('id') id: string, @Request() req: any) {
        return this.videosService.view(id, this.userId(req));
    }

    @UseGuards(JwtAuthGuard)
    @Post('post/:postId/view')
    async viewByPost(@Param('postId') postId: string, @Request() req: any) {
        return this.videosService.viewByPost(postId, this.userId(req));
    }

    @UseGuards(JwtAuthGuard)
    @Patch(':id')
    async update(@Param('id') id: string, @Request() req: any, @Body() data: UpdateVideoDto) {
        await this.assertMediaFileOwner((data as any).url, this.userId(req));
        await this.assertMediaFileOwner((data as any).thumbnailUrl, this.userId(req));
        return this.videosService.updateVideo(id, this.userId(req), data);
    }

    @UseGuards(JwtAuthGuard)
    @Delete(':id')
    async delete(@Param('id') id: string, @Request() req: any) {
        const video = await this.videosService.findOne(id, this.userId(req));
        const result = await this.videosService.deleteVideo(id, this.userId(req));
        const fileIds = new Set<string>();
        for (const url of [video.url, video.thumbnailUrl]) {
            const match = typeof url === 'string' ? url.match(/\/videos\/files\/([a-f0-9]{24})/i) : null;
            if (match?.[1]) fileIds.add(match[1]);
        }
        for (const fileId of fileIds) {
            const remaining = await this.videoModel.countDocuments({ $or: [{ url: { $regex: fileId } }, { thumbnailUrl: { $regex: fileId } }] });
            if (remaining === 0) await this.bucket.delete(new ObjectId(fileId)).catch(() => undefined);
        }
        return result;
    }

    @UseGuards(JwtAuthGuard)
    @Get('studio/scenes')
    async getScenes(@Request() req: any) {
        return this.videosService.getStudioScenes(this.userId(req));
    }

    @UseGuards(JwtAuthGuard)
    @Post('studio/scenes')
    async saveScenes(@Request() req: any, @Body() scenes: any[]) {
        return this.videosService.saveStudioScenes(this.userId(req), scenes);
    }

    @UseGuards(JwtAuthGuard)
    @Post('studio/session/start')
    async startStudioSession(@Request() req: any, @Body() data: any) {
        return this.videosService.startStudioSession(this.userId(req), data);
    }

    @UseGuards(JwtAuthGuard)
    @Post('studio/session/:id/end')
    async endStudioSession(@Param('id') id: string, @Request() req: any) {
        return this.videosService.endStudioSession(id, this.userId(req));
    }
}

import { Controller, Get, Post, Body, Param, Query, UseGuards, Request, UploadedFile, UseInterceptors, Res, NotFoundException, BadRequestException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { VideosService } from './videos.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CreateVideoDto, VideoQueryDto } from './dto/video.dto';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { InjectConnection } from '@nestjs/mongoose';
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
    ) { }

    private get bucket() {
        if (!this.connection.db) throw new Error('Database connection is not ready');
        return new GridFSBucket(this.connection.db, { bucketName: 'videoFiles' });
    }

    @UseGuards(JwtAuthGuard)
    @Post('upload')
    @UseInterceptors(FileInterceptor('file', {
        storage: memoryStorage(),
        limits: { fileSize: 25 * 1024 * 1024, files: 1 },
        fileFilter: (_req, file, cb) => {
            const allowed = new Set(['video/mp4', 'video/webm', 'video/quicktime', 'image/jpeg', 'image/png', 'image/webp']);
            if (!allowed.has(file.mimetype)) return cb(new BadRequestException('Unsupported video or thumbnail format'), false);
            cb(null, true);
        },
    }))
    async uploadVideoFile(@Request() req: any, @UploadedFile() file: Express.Multer.File) {
        if (!file) throw new BadRequestException('Select a valid video or thumbnail file');
        const stream = this.bucket.openUploadStream(file.originalname, {
            contentType: file.mimetype,
            metadata: { ownerId: req.user.userId || req.user.id || req.user.sub, contentType: file.mimetype },
        });
        await new Promise<void>((resolve, reject) => {
            Readable.from(file.buffer).pipe(stream).on('finish', resolve).on('error', reject);
        });
        const baseUrl = (process.env.BACKEND_URL || 'https://femospace.onrender.com').replace(/\\/$/, '');
        return { url: `${baseUrl}/videos/files/${stream.id.toString()}`, fileName: file.originalname, size: file.size, mimetype: file.mimetype };
    }

    @Get('files/:id')
    async streamVideoFile(@Param('id') id: string, @Request() req: any, @Res() res: Response) {
        if (!ObjectId.isValid(id)) throw new NotFoundException('Media not found');
        const objectId = new ObjectId(id);
        const [file] = await this.bucket.find({ _id: objectId }).toArray();
        if (!file) throw new NotFoundException('Media not found');
        const range = req.headers.range as string | undefined;
        const contentType = file.metadata?.contentType || file.contentType || 'application/octet-stream';
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.setHeader('Content-Disposition', 'inline');
        if (range) {
            const match = /^bytes=(\\d*)-(\\d*)$/.exec(range);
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
    @Get('reels')
    @ApiOperation({ summary: 'Get short-form Reels' })
    async getReels(@Request() req: any, @Query() query: VideoQueryDto) {
        return this.videosService.findAll(req.user.userId || req.user.id || req.user.sub, { ...query, type: 'reel' });
    }

    @UseGuards(JwtAuthGuard)
    @Get('live')
    @ApiOperation({ summary: 'Get active Live Streams' })
    async getLives(@Request() req: any, @Query() query: VideoQueryDto) {
        return this.videosService.findAll(req.user.userId || req.user.id || req.user.sub, { ...query, type: 'live' });
    }

    @UseGuards(JwtAuthGuard)
    @Get()
    @ApiOperation({ summary: 'Get long-form Videos' })
    async getVideos(@Request() req: any, @Query() query: VideoQueryDto) {
        return this.videosService.findAll(req.user.userId || req.user.id || req.user.sub, query);
    }

    @UseGuards(JwtAuthGuard)
    @Post()
    @ApiOperation({ summary: 'Create a new video/reel record' })
    async create(@Request() req: any, @Body() data: CreateVideoDto) {
        return this.videosService.create(req.user.userId || req.user.id || req.user.sub, data);
    }

    @UseGuards(JwtAuthGuard)
    @Post('live/start')
    @ApiOperation({ summary: 'Generate stream key and start live' })
    async startLive(@Request() req: any, @Body() data: any) {
        return this.videosService.startLive(req.user.userId, data);
    }

    @UseGuards(JwtAuthGuard)
    @Post('live/:id/end')
    @ApiOperation({ summary: 'End a live stream' })
    async endLive(@Param('id') id: string) {
        return this.videosService.endLive(id);
    }

    @UseGuards(JwtAuthGuard)
    @Post(':id/like')
    @ApiOperation({ summary: 'Like a video' })
    async like(@Param('id') id: string) {
        return this.videosService.like(id);
    }

    @UseGuards(JwtAuthGuard)
    @Post(':id/view')
    @ApiOperation({ summary: 'Increment view count' })
    async view(@Param('id') id: string) {
        return this.videosService.view(id);
    }

    // --- LIVE STUDIO ---

    @UseGuards(JwtAuthGuard)
    @Get('studio/scenes')
    @ApiOperation({ summary: 'Get creator studio scenes' })
    async getScenes(@Request() req: any) {
        return this.videosService.getStudioScenes(req.user.userId);
    }

    @UseGuards(JwtAuthGuard)
    @Post('studio/scenes')
    @ApiOperation({ summary: 'Save studio scenes changes' })
    async saveScenes(@Request() req: any, @Body() scenes: any[]) {
        return this.videosService.saveStudioScenes(req.user.userId, scenes);
    }

    @UseGuards(JwtAuthGuard)
    @Post('studio/session/start')
    @ApiOperation({ summary: 'Start a new studio session' })
    async startStudioSession(@Request() req: any, @Body() data: any) {
        return this.videosService.startStudioSession(req.user.userId, data);
    }

    @UseGuards(JwtAuthGuard)
    @Post('studio/session/:id/end')
    @ApiOperation({ summary: 'End an active studio session' })
    async endStudioSession(@Param('id') id: string) {
        return this.videosService.endStudioSession(id);
    }
}

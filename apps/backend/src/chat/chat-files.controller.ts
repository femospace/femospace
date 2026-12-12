import { BadRequestException, Controller, Get, NotFoundException, Param, Res } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { GridFSBucket, ObjectId } from 'mongodb';
import { Response } from 'express';

@Controller('chat-files')
export class ChatFilesController {
    constructor(@InjectConnection() private readonly connection: Connection) {}

    // File IDs are random MongoDB ObjectIds; this read route is public so browser
    // media elements can load attachments without needing an Authorization header.
    @Get(':id')
    async readFile(@Param('id') id: string, @Res() response: Response) {
        if (!ObjectId.isValid(id)) throw new BadRequestException('Invalid attachment identifier');
        const objectId = new ObjectId(id);
        const bucket = new GridFSBucket(this.connection.db!, { bucketName: 'chatFiles' });
        const files = await bucket.find({ _id: objectId }).toArray();
        const file = files[0];
        if (!file) throw new NotFoundException('Attachment not found');

        response.setHeader('Content-Type', file.contentType || file.metadata?.contentType || 'application/octet-stream');
        response.setHeader('Content-Length', String(file.length));
        response.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.filename || 'attachment')}`);
        response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        response.setHeader('X-Content-Type-Options', 'nosniff');

        const download = bucket.openDownloadStream(objectId);
        download.on('error', () => {
            if (!response.headersSent) response.status(404);
            response.end();
        });
        download.pipe(response);
    }
}

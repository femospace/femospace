import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import * as cookieParser from 'cookie-parser';
import helmet from 'helmet';
import * as fs from 'fs';
import * as express from 'express';
import { join } from 'path';
import { AppModule } from './app.module';

async function bootstrap() {
  // Use one absolute upload directory for both Multer writes and Express static reads.
  const uploadRoot = join(process.cwd(), 'uploads');
  const uploadDirs = [uploadRoot, join(uploadRoot, 'chat'), join(uploadRoot, 'avatars'), join(uploadRoot, 'posts'), join(uploadRoot, 'payment-proofs')];
  uploadDirs.forEach(dir => {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  });

  const app = await NestFactory.create(AppModule, { rawBody: true, bodyParser: false });

  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  }));

  const expressInstance = app.getHttpAdapter().getInstance();
  expressInstance.use(express.json({ limit: '2mb', verify: (req: any, _res: any, buffer: Buffer) => { req.rawBody = Buffer.from(buffer); } }));
  expressInstance.use(express.urlencoded({ extended: true, limit: '2mb' }));
  expressInstance.use(cookieParser());
  expressInstance.use(helmet({ crossOriginResourcePolicy: false }));
  expressInstance.use('/uploads', express.static(uploadRoot));

  const allowedOrigins = [
    'https://femospace.space',
    'https://www.femospace.space',
    'https://femospace-admin.pages.dev',
    'http://localhost:5173',
    'http://localhost:5174',
    'http://localhost:3001',
  ];
  if (process.env.FRONTEND_URL) {
    process.env.FRONTEND_URL.split(',').forEach(origin => {
      const trimmed = origin.trim();
      if (trimmed && !allowedOrigins.includes(trimmed)) allowedOrigins.push(trimmed);
    });
  }
  app.enableCors({ origin: allowedOrigins, credentials: true });

  const port = process.env.PORT || 3000;
  await app.listen(port);
}
bootstrap();

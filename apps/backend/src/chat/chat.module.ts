import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { ChatController } from './chat.controller';
import { SupportAdminController } from './support-admin.controller';
import { ChatFilesController } from './chat-files.controller';
import { ChatService } from './chat.service';
import { Chat, ChatSchema, Message, MessageSchema } from './schemas/chat.schema';
import { AISession, AISessionSchema } from './schemas/ai-session.schema';
import { ChatGateway } from './chat.gateway';
import { Call, CallSchema } from './schemas/call.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { AdminStaff, AdminStaffSchema } from '../admin/schemas/admin-staff.schema';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
    imports: [
        ConfigModule,
        NotificationsModule,
        JwtModule.registerAsync({
            imports: [ConfigModule],
            useFactory: async (config: ConfigService) => ({ secret: config.get<string>('JWT_ACCESS_SECRET') }),
            inject: [ConfigService],
        }),
        MongooseModule.forFeature([
            { name: Chat.name, schema: ChatSchema },
            { name: Message.name, schema: MessageSchema },
            { name: AISession.name, schema: AISessionSchema },
            { name: Call.name, schema: CallSchema },
            { name: User.name, schema: UserSchema },
            { name: AdminStaff.name, schema: AdminStaffSchema },
        ]),
    ],
    controllers: [ChatController, ChatFilesController, SupportAdminController],
    providers: [ChatService, ChatGateway],
    exports: [ChatService],
})
export class ChatModule { }

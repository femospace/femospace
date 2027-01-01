import { Module } from '@nestjs/common';
import { AdsController, AdminAdsController } from './ads.controller';
import { AdsService } from './ads.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { WalletModule } from '../wallet/wallet.module';

@Module({ imports:[NotificationsModule,WalletModule], controllers:[AdsController,AdminAdsController], providers:[AdsService] })
export class AdsModule {}

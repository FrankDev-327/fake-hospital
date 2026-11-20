import { Injectable, Logger } from '@nestjs/common';
import type {
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  ALLERGIES_TOPIC,
  ALLERGY_FEED_HEARTBEAT,
  ALLERGY_FEED_HEARTBEAT_KEY,
} from '@hospital/contracts';
import { OutboxService } from '@hospital/events';

const EVERY_MS = 30_000;

/**
 * Every 30 s, a heartbeat into the allergies topic THROUGH THE OUTBOX, so it is published in
 * order after every allergy change committed before it. The medication service treats "heartbeat
 * received recently" as "my allergy copy is complete up to then" and blocks prescribing when
 * heartbeats stop (see ALLERGY_FEED_HEARTBEAT in contracts).
 *
 * Every copy of clinical sends one: duplicates are harmless (the receiver keeps the newest time),
 * and with one copy down the other keeps the feed alive. Failures only log: if clinical's DB is
 * down, heartbeats stop, and that is exactly the signal medication needs.
 */
@Injectable()
export class AllergyFeedHeartbeat
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(AllergyFeedHeartbeat.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly dataSource: DataSource,
    private readonly outbox: OutboxService,
  ) {}

  onApplicationBootstrap() {
    void this.beat();
    this.timer = setInterval(() => void this.beat(), EVERY_MS);
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  private async beat() {
    try {
      await this.dataSource.transaction((m) =>
        this.outbox.add(m, {
          topic: ALLERGIES_TOPIC,
          key: ALLERGY_FEED_HEARTBEAT_KEY,
          type: ALLERGY_FEED_HEARTBEAT,
          payload: {},
        }),
      );
    } catch (error) {
      this.logger.warn(
        `allergy feed heartbeat not written: ${(error as Error).message}`,
      );
    }
  }
}

/**
 * Every documents-service entity, listed explicitly. orm.ts uses this list for the app and the
 * TypeORM CLI. A new entity must be added here. (Documents, uploads and OCR come in slices 7-8.)
 */
import { ACCESS_ENTITIES } from '@hospital/access';
import { OutboxEvent, ProcessedEvent } from '@hospital/events';
import { ALERT_ENTITIES } from './alerts.entities.js';
import { Document } from './document.entity.js';
import { INTAKE_ENTITIES } from './intake.entities.js';
import { Notification, StaffContact } from './notification.entities.js';

export const ENTITIES = [
  StaffContact,
  Notification,
  OutboxEvent,
  ProcessedEvent,
  Document,
  ...INTAKE_ENTITIES,
  ...ALERT_ENTITIES,
  ...ACCESS_ENTITIES,
];

export { Document, Notification, StaffContact };

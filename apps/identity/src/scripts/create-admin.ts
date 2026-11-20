import 'reflect-metadata';
import dataSource from '../../orm.js';
import { Staff } from '../database/entities/staff.entity.js';
import { hashPassword } from '../auth/password.js';

/**
 * The first admin (every other account is created by an admin through the API).
 *   ADMIN_EMAIL=admin@hospital.local ADMIN_PASSWORD='...' node dist/src/scripts/create-admin.js
 * Does nothing if the email already exists.
 */
const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.ADMIN_PASSWORD;
if (!email || !password || password.length < 12) {
  console.error('Set ADMIN_EMAIL and ADMIN_PASSWORD (at least 12 characters).');
  process.exit(1);
}

await dataSource.initialize();
try {
  const repo = dataSource.getRepository(Staff);
  if (await repo.existsBy({ email })) {
    console.log('admin already exists, nothing to do');
  } else {
    await repo.insert({
      role: 'admin',
      firstName: 'System',
      lastName: 'Admin',
      email,
      passwordHash: await hashPassword(password),
    });
    console.log('admin created');
  }
} finally {
  await dataSource.destroy();
}

import { Injectable } from '@nestjs/common';
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';

/**
 * Sends plain-text emails through SES (Floci locally: sent mails are listed at
 * http://localhost:4566/_aws/ses). The sender must be a verified identity: Floci's init hook
 * verifies NOTIFY_FROM.
 */
@Injectable()
export class Mailer {
  private readonly ses = new SESv2Client({
    region: process.env.AWS_REGION ?? 'eu-central-1',
    endpoint: process.env.SES_ENDPOINT || undefined,
  });
  private readonly from =
    process.env.NOTIFY_FROM ?? 'notifications@fake-hospital.local';

  async send(
    to: string,
    subject: string,
    text: string,
  ): Promise<string | undefined> {
    const out = await this.ses.send(
      new SendEmailCommand({
        FromEmailAddress: this.from,
        Destination: { ToAddresses: [to] },
        Content: {
          Simple: {
            Subject: { Data: subject },
            Body: { Text: { Data: text } },
          },
        },
      }),
    );
    return out.MessageId;
  }
}
